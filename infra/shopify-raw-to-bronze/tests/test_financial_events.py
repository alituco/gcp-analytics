import copy
import unittest
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from financial_events import convert_events, AMOUNTS
from test_worker import fixture


class FinancialEventTests(unittest.TestCase):
    def input(self):
        _,key,m,pages=fixture(backfill=True)
        m.update(financialHistoryVersion=1,agreementCount=1,saleCount=1)
        sale=dict(id='sale-1',actionType='RETURN',lineType='ADJUSTMENT',quantity=None)
        for field in AMOUNTS.values():
            sale[field]={'shopMoney':{'amount':'-10.8' if field=='totalAmount' else '0','currencyCode':'USD'}}
        a=dict(id='agreement-1',happenedAt='2026-09-23T03:00:00Z',reason='REFUND',sales={'nodes':[sale]})
        pages[0][1]['response']['data']['orders']['nodes'][0]['agreements']={'edges':[{'node':a}]}
        return key,m,pages,a

    def test_signed_adjustments_and_event_dates_are_preserved(self):
        k,m,p,a=self.input();r=convert_events(m,k,p,'2026-09-24 00:00:00.000')[0]
        self.assertEqual(r['total_amount'],'-10.8000')
        self.assertEqual(r['happened_at'],'2026-09-23 03:00:00.000')
        self.assertIsNone(r['line_item_id'])

    def test_incomplete_financial_counts_fail(self):
        k,m,p,a=self.input();m['saleCount']=2
        with self.assertRaisesRegex(ValueError,'count mismatch'):convert_events(m,k,p,'2026-09-24 00:00:00.000')

    def test_duplicate_sale_rejected(self):
        k,m,p,a=self.input();a['sales']['nodes']*=2
        with self.assertRaisesRegex(ValueError,'Duplicate sale'):convert_events(m,k,p,'2026-09-24 00:00:00.000')

    def test_continuation_requires_matching_parent_version(self):
        k,m,p,a=self.input();e=copy.deepcopy(p[0][1]);o=e['response']['data']['orders']['nodes'][0]
        o['updatedAt']='2026-09-24T00:00:00Z';e['kind']='financial_sales';e['response']['data']={'order':o}
        p.append(('continuation',e))
        with self.assertRaisesRegex(ValueError,'parent version'):convert_events(m,k,p,'2026-09-24 00:00:00.000')


if __name__=='__main__':unittest.main()
