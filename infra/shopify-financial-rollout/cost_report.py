"""Read final Athena statistics and Lambda reports for an external rollout audit.

Reads existing query executions only; never submits Athena SQL or invokes jobs.
The service allowance is explicitly an estimate covering unmetered indirect S3,
Glue, logging, transfer and first-month added-storage costs, not an invoice.
"""
import argparse
from decimal import Decimal
import json
from pathlib import Path
import re

from budget import athena_cost

ACCOUNT, REGION = '377790490017', 'us-west-1'
LAMBDA_USD_PER_GB_SECOND = Decimal('0.0000166667')


def query_ids(value):
    found = set()
    if isinstance(value, dict):
        for key, child in value.items():
            if key in ('queryId', 'query_id') and isinstance(child, str):
                found.add(child)
            elif key == 'query_ids' and isinstance(child, list):
                found.update(child)
            else:
                found.update(query_ids(child))
    elif isinstance(value, list):
        for child in value:
            found.update(query_ids(child))
    return {value for value in found if re.fullmatch(r'[0-9a-f-]{36}', value)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--audit-dir', required=True, type=Path)
    parser.add_argument('--profile', default='dev')
    args = parser.parse_args()
    import boto3
    session = boto3.Session(profile_name=args.profile, region_name=REGION)
    if session.client('sts').get_caller_identity()['Account'] != ACCOUNT:
        raise ValueError('Unexpected AWS account')
    ids = set()
    for path in args.audit_dir.rglob('*.json'):
        ids.update(query_ids(json.loads(path.read_text())))
    # Bronze's compact per-stage logs retain query IDs; serving query journals
    # should also be saved from the existing run log before generating this report.
    runtime_cost, reports = Decimal(0), []
    for path in args.audit_dir.glob('*-log.txt'):
        for line in path.read_text().splitlines():
            if line.startswith('{'):
                try:
                    ids.update(query_ids(json.loads(line)))
                except json.JSONDecodeError:
                    pass
            if line.startswith('REPORT '):
                billed = re.search(r'Billed Duration: ([\d.]+) ms', line)
                memory = re.search(r'Memory Size: (\d+) MB', line)
                if not billed or not memory:
                    raise ValueError('Missing billed runtime evidence')
                seconds = Decimal(billed[1]) / 1000
                gb = Decimal(memory[1]) / 1024
                usd = seconds * gb * LAMBDA_USD_PER_GB_SECOND + Decimal('0.0000002')
                runtime_cost += usd
                reports.append(dict(source=path.name, billed_ms=billed[1], memory_mb=memory[1], estimated_usd=str(usd)))
    client = session.client('athena')
    executions = [client.get_query_execution(QueryExecutionId=qid)['QueryExecution'] for qid in sorted(ids)]
    if any(q['Status']['State'] not in ('SUCCEEDED', 'FAILED', 'CANCELLED') for q in executions):
        raise ValueError('Query still active; final cost report not ready')
    athena = athena_cost(executions)
    result = dict(region=REGION, athena=athena, lambda_estimated_usd=str(runtime_cost),
                  non_athena_service_allowance_usd='0.10',
                  conservative_total_estimated_usd=str(Decimal(athena['estimated_usd']) + runtime_cost + Decimal('0.10')),
                  invoice=False, lambda_reports=reports, query_ids=sorted(ids))
    if Decimal(result['conservative_total_estimated_usd']) > 2:
        raise ValueError('Stop: estimated rollout cost exceeds approved $2')
    (args.audit_dir / 'cost-report.json').write_text(json.dumps(result, indent=2))
    (args.audit_dir / 'query-statistics.json').write_text(json.dumps(executions, default=str, indent=2))
    print(json.dumps(result))


if __name__ == '__main__':
    main()
