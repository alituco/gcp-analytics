import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import patch


path = Path(__file__).resolve().parents[1] / "migrate-context-schema.py"
spec = importlib.util.spec_from_file_location("context_schema_migration", path)
migration = importlib.util.module_from_spec(spec)
spec.loader.exec_module(migration)


class ContextMigrationTests(unittest.TestCase):
    def table(self, columns):
        return {"Parameters":{"table_type":"ICEBERG"}, "StorageDescriptor":{"Columns":columns}}

    def test_old_table_only_needs_new_nullable_columns(self):
        self.assertEqual(migration.missing_columns(self.table([])), migration.ITEM_SCHEMA_COLUMNS)

    def test_completed_and_partial_migrations_are_idempotent(self):
        columns = [{"Name":name, "Type":"string"} for name in migration.ITEM_SCHEMA_COLUMNS]
        self.assertEqual(migration.missing_columns(self.table(columns)), ())
        self.assertEqual(migration.missing_columns(self.table(columns[:1])), ("parent_item_id", "parent_item_name", "item_context_snapshot_id"))

    def test_wrong_type_or_non_iceberg_table_is_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "incompatible types"):
            migration.missing_columns(self.table([{"Name":"parent_item_id", "Type":"bigint"}]))
        with self.assertRaisesRegex(RuntimeError, "Iceberg"):
            migration.missing_columns({"StorageDescriptor":{"Columns":[]}})

    def test_three_column_deployed_schema_needs_only_snapshot_provenance(self):
        columns = [{"Name": name, "Type": "string"}
                   for name in migration.ITEM_SCHEMA_COLUMNS[:3]]
        self.assertEqual(migration.missing_columns(self.table(columns)),
                         ("item_context_snapshot_id",))

    def test_deployment_readiness_gate_fails_without_writing(self):
        responses = [
            {"Account": migration.ACCOUNT},
            {"Table": self.table([])},
        ]
        def command(args, **_kwargs):
            return SimpleNamespace(stdout=json.dumps(responses.pop(0)))
        with (
            patch.object(migration.sys, "argv", ["migration", "--require-ready", "--profile", "test", "--region", migration.REGION]),
            patch.object(migration.subprocess, "run", side_effect=command) as run,
        ):
            with self.assertRaisesRegex(SystemExit, "schema is not ready"):
                migration.main()
        self.assertEqual(len(run.call_args_list), 2)
        self.assertTrue(all("start-query-execution" not in call.args[0] for call in run.call_args_list))
