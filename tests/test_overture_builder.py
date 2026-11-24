from contextlib import redirect_stderr
import io
import tempfile
import unittest
from pathlib import Path

from scripts.build_overture_merchants import (
    REQUIRED_COLUMNS, arguments, extraction_query, require_space, sql_literal,
    validate_schema,
)
from scripts.build_merchant_index import (
    arguments as index_arguments, require_space as index_require_space,
)


class FakeResult:
    def __init__(self, rows):
        self.rows = rows

    def fetchall(self):
        return self.rows


class FakeConnection:
    def __init__(self, columns):
        self.columns = columns

    def execute(self, _query):
        return FakeResult([(column, 'ANY') for column in self.columns])


class OvertureBuilderTests(unittest.TestCase):
    def test_schema_validation_requires_pinned_v2_fields(self):
        self.assertEqual(
            validate_schema(FakeConnection(REQUIRED_COLUMNS | {'geometry'}), 'fixture.parquet'),
            REQUIRED_COLUMNS | {'geometry'},
        )
        with self.assertRaisesRegex(RuntimeError, 'taxonomy'):
            validate_schema(FakeConnection(REQUIRED_COLUMNS - {'taxonomy'}), 'fixture.parquet')

    def test_query_filters_ca_and_jp_and_retains_provenance(self):
        query = extraction_query("places'fixture.parquet")
        self.assertIn("lambda address: address.country IN ('CA', 'JP')", query)
        self.assertIn('sources_json', query)
        self.assertIn('brand_json', query)
        self.assertIn('id AS source_id', query)
        self.assertIn('brand.wikidata', query)
        self.assertIn("places''fixture.parquet", query)

    def test_output_and_disk_preflight_arguments(self):
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            arguments([])
        args = arguments(['--check', '--minimum-free-gb', '0'])
        self.assertTrue(args.check)
        self.assertEqual(args.memory_limit, '4GB')
        self.assertEqual(args.threads, 2)
        self.assertEqual(args.max_temp_gb, 4)
        with tempfile.TemporaryDirectory() as folder:
            self.assertGreater(require_space(Path(folder), 0), 0)
            self.assertGreater(index_require_space(Path(folder), 0), 0)

    def test_build_resource_limits_are_configurable_and_validate_threads(self):
        args = arguments([
            '--output', 'extract.parquet', '--memory-limit', '4GB',
            '--threads', '2', '--max-temp-gb', '4',
        ])
        self.assertEqual((args.memory_limit, args.threads, args.max_temp_gb), ('4GB', 2, 4))
        index_args = index_arguments([
            '--input', 'extract.parquet', '--output', 'index.sqlite',
            '--minimum-free-gb', '12', '--threads', '2',
        ])
        self.assertEqual(
            (index_args.minimum_free_gb, index_args.memory_limit, index_args.threads),
            (12, '4GB', 2),
        )
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            arguments(['--output', 'extract.parquet', '--threads', '0'])
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            arguments(['--output', 'extract.parquet', '--max-temp-gb', 'nan'])
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            arguments(['--output', 'extract.parquet', '--minimum-free-gb', 'inf'])
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            index_arguments([
                '--input', 'extract.parquet', '--output', 'index.sqlite',
                '--max-temp-gb', 'nan',
            ])

    def test_sql_literals_escape_paths(self):
        self.assertEqual(sql_literal("a'b"), "'a''b'")


if __name__ == '__main__':
    unittest.main()
