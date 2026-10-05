"""Local rollout cost ledger; estimates are conservative, not an AWS invoice.

Reserve an allowance before each cloud operation and settle it after inspecting
its query/runtime evidence. The ledger belongs outside Git and contains no
credentials. Athena includes per-query minimums, including failed/cancelled DML
conservatively; fixed service allowances cover indirect S3/Glue/log operations.
"""
from datetime import datetime, timezone
from decimal import Decimal
import json
from pathlib import Path

LIMIT_USD = Decimal('2.00')
ATHENA_USD_PER_TB = Decimal('6.75')  # us-west-1 regional offer, 2026-09-11
MIB = 1024 * 1024


def athena_cost(executions):
    scanned = billable = 0
    ids = set()
    for query in executions:
        qid = query['QueryExecutionId']
        if qid in ids:
            continue
        ids.add(qid)
        size = query.get('Statistics', {}).get('DataScannedInBytes', 0)
        scanned += size
        if query.get('StatementType') != 'DDL':
            billable += max(10 * MIB, ((size + MIB - 1) // MIB) * MIB)
    return dict(query_count=len(ids), scanned_bytes=scanned, billable_bytes=billable,
                estimated_usd=str(Decimal(billable) / Decimal(10**12) * ATHENA_USD_PER_TB))


class Budget:
    def __init__(self, path):
        self.path = Path(path)
        self.value = json.loads(self.path.read_text()) if self.path.exists() else dict(
            limit_usd=str(LIMIT_USD), reservations={}, settled={}, started_at=datetime.now(timezone.utc).isoformat())
        if Decimal(self.value['limit_usd']) != LIMIT_USD:
            raise ValueError('Unexpected budget limit')

    def total(self):
        return sum((Decimal(v['usd']) for v in self.value['settled'].values()), Decimal(0)) + sum(
            (Decimal(v) for v in self.value['reservations'].values()), Decimal(0))

    def save(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix('.tmp')
        temporary.write_text(json.dumps(self.value, indent=2))
        temporary.chmod(0o600)
        temporary.replace(self.path)

    def reserve(self, label, usd):
        amount = Decimal(str(usd))
        if label in self.value['reservations'] or label in self.value['settled'] or amount <= 0:
            raise ValueError('Unique positive reservation required')
        if self.total() + amount > LIMIT_USD:
            raise ValueError('Stop: proposed operation exceeds $2 rollout budget')
        self.value['reservations'][label] = str(amount)
        self.save()

    def settle(self, label, usd, evidence):
        amount = Decimal(str(usd))
        if amount < 0 or label not in self.value['reservations']:
            raise ValueError('Existing reservation and nonnegative cost required')
        if amount > Decimal(self.value['reservations'][label]):
            raise ValueError('Cost exceeded reserved allowance; stop and reconcile')
        del self.value['reservations'][label]
        self.value['settled'][label] = dict(usd=str(amount), evidence=evidence)
        self.save()
