"""Bounded Athena execution with durable query intent and fail-closed uncertainty."""

import hashlib
import json
import time
from uuid import uuid4

from schema import DATABASE

WORKGROUP = 'ETL_Workgroup'
MAX_SCAN_BYTES = 100_000_000


class AthenaQueries:
    def __init__(self, client, context, journal, sleep=time.sleep):
        self.client, self.context, self.journal, self.sleep = client, context, journal, sleep
        self.uncertain = False
        self.scanned_bytes = 0

    def run(self, label, sql, results=False):
        if self.context.get_remaining_time_in_millis() < 45_000:
            raise TimeoutError('Not enough invocation time to start another query')
        intent = dict(label=label, sql=sql, token=uuid4().hex,
                      sqlHash=hashlib.sha256(sql.encode()).hexdigest())
        self.journal(intent)  # Persist BEFORE submission; includes token for ambiguous responses.
        self.uncertain = True
        qid = self.client.start_query_execution(
            QueryString=sql, ClientRequestToken=intent['token'],
            QueryExecutionContext={'Database': DATABASE, 'Catalog': 'AwsDataCatalog'},
            WorkGroup=WORKGROUP,
            ResultReuseConfiguration={'ResultReuseByAgeConfiguration': {'Enabled': False}},
        )['QueryExecutionId']
        self.journal(dict(intent, queryId=qid))
        deadline = time.monotonic() + 150
        cancelled = False
        while True:
            execution = self.client.get_query_execution(QueryExecutionId=qid)['QueryExecution']
            state = execution['Status']['State']
            scanned = execution.get('Statistics', {}).get('DataScannedInBytes', 0)
            if state in {'SUCCEEDED', 'FAILED', 'CANCELLED'}:
                self.uncertain = False
                self.scanned_bytes += scanned
                self.journal(dict(intent, queryId=qid, state=state, scannedBytes=scanned))
                print(json.dumps(dict(stage=label, queryId=qid, state=state, scannedBytes=scanned)))
                if state != 'SUCCEEDED' or scanned > MAX_SCAN_BYTES or cancelled:
                    raise RuntimeError(f'Athena query {qid}: {state}; inspect execution status')
                break
            if not cancelled and (time.monotonic() > deadline or scanned > MAX_SCAN_BYTES
                                  or self.context.get_remaining_time_in_millis() < 30_000):
                self.client.stop_query_execution(QueryExecutionId=qid)
                cancelled = True
            if self.context.get_remaining_time_in_millis() < 10_000:
                raise TimeoutError(f'Query {qid} may still be active; writer lock retained')
            self.sleep(1)
        if not results:
            return None
        rows, token, first_page = [], None, True
        while True:
            args = dict(QueryExecutionId=qid, MaxResults=1000)
            if token:
                args['NextToken'] = token
            page = self.client.get_query_results(**args)
            data = page['ResultSet']['Rows']
            rows.extend([[v.get('VarCharValue') for v in row['Data']] for row in (data[1:] if first_page else data)])
            if len(rows) > 10_000:
                raise ValueError('Result row limit exceeded')
            token, first_page = page.get('NextToken'), False
            if not token:
                return rows
