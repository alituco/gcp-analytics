"""Publish complete order-page groups within the existing Bronze batch bounds."""
import json
from uuid import uuid4

from ingestion import require_time
from shopify_api import SafeTestError


class BatchWriter:
    def __init__(self, config, storage, api, metadata, now, context, financial, fulfillment, split, completed_at):
        self.config, self.storage, self.api = config, storage, api
        self.metadata, self.now, self.context = dict(metadata), now, context
        self.financial, self.fulfillment, self.split = financial, fulfillment, split
        self.completed_at = completed_at
        self.pending, self.completed = [], []
        self.reset()

    def reset(self):
        self.objects = {name: [] for name in ('objects', 'financialObjects', 'fulfillmentObjects')}
        self.counts, self.size = {}, 0

    def buffer(self, collection, payload):
        # Bound memory while nested pages are being collected. A page group
        # stays together, so a manifest never contains half an order's history.
        size = len(json.dumps(payload, separators=(',', ':'), allow_nan=False).encode()) + 64
        if size > 20_000_000 or sum(entry[2] for entry in self.pending) + size > 50_000_000:
            raise SafeTestError('ingestion', 'ORDER_PAGE_EXCEEDS_BRONZE_LIMITS')
        self.pending.append((collection, payload, size))

    def fits(self, counts, size, lengths):
        return (counts.get('orderCount', 0) <= 1000 and counts.get('lineItemCount', 0) <= 5000
                and lengths['objects'] <= 100 and lengths['financialObjects'] <= 1000
                and lengths['fulfillmentObjects'] <= 1000 and size <= 50_000_000
                and all(value <= 100000 for value in counts.values()))

    def write_page(self, counts):
        size = sum(entry[2] for entry in self.pending)
        lengths = {name: sum(entry[0] == name for entry in self.pending) for name in self.objects}
        if not self.fits(counts, size, lengths):
            raise SafeTestError('ingestion', 'ORDER_PAGE_EXCEEDS_BRONZE_LIMITS')
        combined = {name: self.counts.get(name, 0) + value for name, value in counts.items()}
        if not self.fits(combined, self.size + size,
                         {name: len(objects) + lengths[name] for name, objects in self.objects.items()}):
            if not self.split:
                raise SafeTestError('ingestion', 'BATCH_EXCEEDS_BRONZE_LIMITS_USE_SMALLER_CHUNK')
            self.publish()
            self.metadata = {**self.metadata, 'runId': uuid4().hex}
            self.reset()
            combined = counts
        for collection, payload, _ in self.pending:
            require_time(self.context)
            suffix = {'objects': '', 'financialObjects': '-financial', 'fulfillmentObjects': '-fulfillment'}[collection]
            objects = self.objects[collection]
            key = (f'{self.config["prefix"]}received_date={self.now.date().isoformat()}/'
                   f'{self.metadata["runId"]}{suffix}-page-{len(objects) + 1:04d}.json.gz')
            entry = self.storage.put(key, {**payload, **self.metadata}, compressed=True)
            if entry['bytes'] > 10_000_000:
                raise SafeTestError('ingestion', 'RAW_OBJECT_EXCEEDS_BRONZE_LIMITS')
            objects.append({**entry, 'kind': payload['kind']})
        self.counts, self.size = combined, self.size + size
        self.pending = []

    def publish(self):
        require_time(self.context)
        key = self.config['completionPrefix'] + self.metadata['runId'] + '.json'
        manifest = {**self.metadata, 'status': 'complete', 'completedAt': self.completed_at(),
                    **self.counts, 'apiRequests': self.api.calls, 'queryCost': self.api.cost,
                    'objects': self.objects['objects']}
        if self.financial:
            manifest.update(financialHistoryVersion=1, financialObjects=self.objects['financialObjects'])
        if self.fulfillment:
            manifest.update(fulfillmentHistoryVersion=1, fulfillmentObjects=self.objects['fulfillmentObjects'])
        self.storage.put(key, manifest)
        result = {**self.counts, 'ok': True, 'status': 'complete', 'runId': self.metadata['runId'],
                  'windowStart': self.metadata['windowStart'], 'windowEnd': self.metadata['windowEnd'],
                  'apiRequests': self.api.calls, 'queryCost': self.api.cost,
                  'completionUri': f's3://{self.config["bucket"]}/{key}', 'checkpointAdvanced': False}
        for collection, prefix in (('objects', 'raw'), ('financialObjects', 'financial'),
                                   ('fulfillmentObjects', 'fulfillment')):
            if collection == 'objects' or (self.financial if prefix == 'financial' else self.fulfillment):
                result[prefix + 'Files'] = len(self.objects[collection])
                result[prefix + 'Bytes'] = sum(obj['bytes'] for obj in self.objects[collection])
                if collection != 'objects':
                    result[prefix + 'HistoryVersion'] = 1
        self.completed.append((result, dict(self.metadata), manifest))

    def finish(self):
        self.publish()
        result, metadata, manifest = self.completed[-1]
        if len(self.completed) > 1:
            totals = {name: sum(entry[0][name] for entry in self.completed)
                      for name in result if name.endswith(('Count', 'Files', 'Bytes', 'Pages'))}
            result = {**result, **totals, 'batchCount': len(self.completed),
                      'completionUris': [entry[0]['completionUri'] for entry in self.completed]}
        return result, metadata, manifest
