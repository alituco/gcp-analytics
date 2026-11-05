import importlib.util
import ast
import os
import pathlib
import ssl
import sys
import types
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs, unquote, urlparse

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

class RuntimeTest(unittest.TestCase):
    def setUp(self):
        self.boto = types.ModuleType('boto3')
        worker = types.ModuleType('catalog_sync')
        worker.sync_catalog = lambda *a, **kw: {'ok': True}
        config_module=types.ModuleType('botocore.config')
        config_module.Config=lambda **kwargs: kwargs
        self.modules = patch.dict(sys.modules, {'boto3': self.boto, 'catalog_sync': worker, 'botocore.config': config_module})
        self.modules.start()
        spec = importlib.util.spec_from_file_location('catalog_runtime_test', ROOT / 'catalog_runtime.py')
        self.runtime = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.runtime)
        self.context = types.SimpleNamespace(get_remaining_time_in_millis=lambda: 800000)
    def tearDown(self):
        self.modules.stop()
    def test_catalogue_only_bounds_and_brand(self):
        for event in [
            {'catalogOnly': True, 'catalogBrand': 'unknown'},
            {'catalogOnly': True, 'catalogStartDate': '2026-10-31', 'catalogEndDate': '2026-10-01'},
            {'catalogOnly': True, 'catalogChunkDays': 0},
            {'catalogBrand': 'rusty_taco'},
            {'catalogOnly': 'false'},
            {'catalogOnly': True, 'catalogResumeOnly': 'false'},
        ]:
            with self.assertRaises(ValueError):
                self.runtime.run_catalogs(event, self.context, lambda u: None, 'never-exposed')
    def test_both_brands_use_existing_connection_and_continue_on_failure(self):
        calls=[]
        def sync(factory, query, brand, *args, **kwargs):
            calls.append((brand, factory()))
            if brand == 'rusty_taco': raise RuntimeError('test')
            return {'ok':True}
        with patch.object(self.runtime, 'sync_catalog', sync):
            result=self.runtime.run_catalogs({}, self.context, lambda u: 'existing-connection', 'never-exposed')
        self.assertFalse(result['ok'])
        self.assertEqual([r[0] for r in calls], ['rusty_taco','dunn_brothers'])
        self.assertTrue(result['brands']['dunn_brothers']['ok'])
        self.assertTrue(all(r[1]=='existing-connection' for r in calls))
    def test_athena_pagination_skips_only_first_header_and_retains_nulls(self):
        class Client:
            def close(self):pass
            def start_query_execution(self, **kw):return {'QueryExecutionId':'query'}
            def get_query_execution(self, **kw):return {'QueryExecution':{'Status':{'State':'SUCCEEDED'}}}
            def get_query_results(self, **kw):
                rows = [{'Data':[{'VarCharValue':'x'}]}, {'Data':[{'VarCharValue':'first'}]}] if 'NextToken' not in kw else [{'Data':[{}]}]
                result={'ResultSet':{'ResultSetMetadata':{'ColumnInfo':[{'Name':'x'}]},'Rows':rows}}
                if 'NextToken' not in kw:result['NextToken']='next'
                return result
        self.boto.client=lambda *a,**kw:Client()
        rows=list(self.runtime.stream_athena_rows('SELECT 1','test',lambda:800000))
        self.assertEqual(rows,[{'x':'first'},{'x':None}])
    def test_catalogue_socket_allows_the_server_statement_deadline(self):
        source = ast.parse((ROOT / 'lambda_function.py').read_text())
        connector = next(node for node in source.body
                         if isinstance(node, ast.FunctionDef) and node.name == 'connect_catalog_from_url')
        driver = types.SimpleNamespace(connect=Mock(return_value='connection'))
        scope = dict(urlparse=urlparse, parse_qs=parse_qs, unquote=unquote,
                     os=os, ssl=ssl, pg8000=driver)
        exec(compile(ast.Module(body=[connector], type_ignores=[]), 'catalogue-connector', 'exec'), scope)
        self.assertEqual(scope['connect_catalog_from_url']('postgresql://user:unused@host/catalogue'), 'connection')
        options = driver.connect.call_args.kwargs
        # _DeadlineCursor permits statements for up to 20 seconds. The socket
        # must wait beyond that bound so PostgreSQL can return its own result.
        self.assertGreater(options['timeout'], 20)
        self.assertLessEqual(options['timeout'], 40)
        self.assertEqual(options['database'], 'catalogue')

if __name__ == '__main__':unittest.main()
