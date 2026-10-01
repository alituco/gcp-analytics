import base64
import copy
import json
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from channel_migration import digest, upgraded_view, statements, OLD_HASH, NEW_HASH
from schema import ORDERS, SCHEMAS, LOCATIONS

OLD = (Path(__file__).parent/'fixtures/orders_before_channels.sql').read_text()


def view(sql):
    encoded=base64.b64encode(json.dumps({'originalSql':sql}).encode()).decode()
    return {'TableType':'VIRTUAL_VIEW','ViewOriginalText':'/* Presto View: '+encoded+' */'}


class ChannelMigrationTests(unittest.TestCase):
    def test_exact_additive_contract(self):
        self.assertEqual(digest(OLD),OLD_HASH)
        updated=upgraded_view(OLD)
        self.assertEqual(digest(updated),NEW_HASH)
        self.assertEqual(upgraded_view(updated),updated)
        self.assertEqual(digest(updated.replace(', source_name , sales_channel ','')),OLD_HASH)

    def test_changed_ranking_rejected(self):
        with self.assertRaises(ValueError):
            upgraded_view(OLD.replace('o.updated_at DESC','o.updated_at ASC'))

    def test_schema_plan_and_resumption(self):
        from unittest.mock import patch
        item_sql='SELECT reviewed_items'
        table={'Parameters':{'table_type':'ICEBERG'},'StorageDescriptor':{
            'Location':LOCATIONS[ORDERS],
            'Columns':[{'Name':n,'Type':t} for n,t in SCHEMAS[ORDERS][:-2]]}}
        with patch('channel_migration.ITEMS_HASH',digest(item_sql)):
            plan=statements(table,view(OLD),view(item_sql))
            self.assertEqual(len(plan),3)
            self.assertTrue(plan[0][1].startswith('ALTER TABLE'))
            self.assertFalse(any('DROP ' in sql or 'DELETE ' in sql for _,sql in plan))
            table['StorageDescriptor']['Columns'] += [
                {'Name':n,'Type':t} for n,t in SCHEMAS[ORDERS][-2:]]
            self.assertEqual(len(statements(table,view(OLD),view(item_sql))),2)
            self.assertEqual(len(statements(table,view(upgraded_view(OLD)),view(item_sql))),1)
            bad=copy.deepcopy(table)
            bad['StorageDescriptor']['Columns'][-1]['Type']='int'
            with self.assertRaises(ValueError): statements(bad,view(OLD),view(item_sql))


if __name__ == '__main__': unittest.main()
