"""Read-only Athena runner with recorded query IDs and bounded result/scan sizes."""
import time
from uuid import uuid4


class Queries:
    def __init__(self, client, context, journal, max_scan=100_000_000, sleep=time.sleep):
        self.client, self.context, self.journal = client, context, journal
        self.max_scan, self.sleep = max_scan, sleep
        self.scanned = 0
        self.executions = []

    def run(self, sql, max_rows=100_000):
        if self.context.get_remaining_time_in_millis() < 60_000:
            raise TimeoutError('Not enough invocation time for a query')
        token = uuid4().hex
        self.journal({'token': token, 'stage': 'intent'})
        qid = self.client.start_query_execution(
            QueryString=sql, ClientRequestToken=token, WorkGroup='ETL_Workgroup',
            QueryExecutionContext={'Database': 'gcp_silver', 'Catalog': 'AwsDataCatalog'},
            ResultReuseConfiguration={'ResultReuseByAgeConfiguration': {'Enabled': False}}
        )['QueryExecutionId']
        self.executions.append(qid)
        self.journal({'query_id': qid, 'stage': 'started'})
        deadline = time.monotonic() + 240
        try:
            while True:
                execution = self.client.get_query_execution(QueryExecutionId=qid)['QueryExecution']
                status = execution['Status']['State']
                size = execution.get('Statistics', {}).get('DataScannedInBytes', 0)
                if self.scanned + size > self.max_scan:
                    raise RuntimeError('Athena scan budget exceeded')
                if status in ('FAILED', 'CANCELLED'):
                    raise RuntimeError(f'Athena {status}: {qid}')
                if status == 'SUCCEEDED':
                    self.scanned += size
                    self.journal({'query_id': qid, 'stage': status, 'scanned_bytes': size})
                    break
                if time.monotonic() > deadline or self.context.get_remaining_time_in_millis() < 35_000:
                    raise TimeoutError('Athena query deadline')
                self.sleep(1)
            result, token, first, result_bytes = [], None, True, 0
            while True:
                if self.context.get_remaining_time_in_millis() < 30_000:
                    raise TimeoutError('Athena result deadline')
                args = {'QueryExecutionId': qid, 'MaxResults': 1000}
                if token:
                    args['NextToken'] = token
                page = self.client.get_query_results(**args)
                names = [c['Name'] for c in page['ResultSet']['ResultSetMetadata']['ColumnInfo']]
                rows = page['ResultSet']['Rows'][1 if first else 0:]
                for row in rows:
                    values = [c.get('VarCharValue') for c in row['Data']]
                    result_bytes += sum(len(v.encode()) for v in values if v is not None)
                    result.append(dict(zip(names, values)))
                if len(result) > max_rows or result_bytes > 100_000_000:
                    raise ValueError('Athena result limit exceeded')
                token, first = page.get('NextToken'), False
                if not token:
                    return result
        except Exception:
            # SELECT-only queries cannot partially mutate the lake.
            # If cancellation fails, retain the recorded query ID for inspection.
            try:
                self.client.stop_query_execution(QueryExecutionId=qid)
            except Exception:
                self.journal({'query_id': qid, 'stage': 'cancellation_unconfirmed'})
            raise
