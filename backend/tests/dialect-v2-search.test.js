'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EvaluatorService } = require('../services/evaluator/evaluator.service');
const { buildRuntimeRegistry } = require('../services/db/schema-registry');
const { V2Dialect } = require('../services/db/dialect-v2');

async function makeDialect() {
  const queries = [];
  const db = {
    async query(sql, params = []) {
      queries.push({ sql, params });
      if (sql.includes('COUNT(*)::int AS n')) return { rows: [{ n: 2 }] };
      return { rows: [] };
    },
  };
  const registry = buildRuntimeRegistry(new EvaluatorService()).registry;
  const dialect = new V2Dialect(db, { registry });
  await dialect.ready();
  return { dialect, queries };
}

test('v2 search predicates cover persisted rows and mapped labels in both result and total SQL', async () => {
  const { dialect, queries } = await makeDialect();
  const page = await dialect.list({
    table: 'samples_mellat', from: '1405-08-01', to: '1405-09-30', type: 'all', limit: 50, search: 'needle',
  });
  const [listQuery, countQuery] = queries.slice(-2);
  assert.equal(page.total, 2);
  assert.match(listQuery.sql, /strpos\(lower\(concat_ws\(' ', to_jsonb\(s\)::text, to_jsonb\(d\)::text/);
  assert.match(listQuery.sql, /FROM value_dict v/);
  assert.match(listQuery.sql, /JOIN cat_dict cd/);
  assert.match(countQuery.sql, /strpos\(lower\(concat_ws\(' ', to_jsonb\(s\)::text, to_jsonb\(d\)::text/);
  assert.ok(listQuery.params.includes('needle'));
  assert.ok(countQuery.params.includes('needle'));
});

test('v2 can keep requestId-only search for tables with that restriction', async () => {
  const { dialect, queries } = await makeDialect();
  await dialect.list({
    table: 'samples_mellat', from: '1405-08-01', to: '1405-09-30', type: 'all', limit: 50,
    search: 'needle', searchField: 'requestId',
  });
  const [listQuery, countQuery] = queries.slice(-2);
  assert.match(listQuery.sql, /strpos\(lower\(s\.request_id::text\), lower\(\$4\)\) > 0/);
  assert.match(countQuery.sql, /strpos\(lower\(s\.request_id::text\), lower\(\$4\)\) > 0/);
});
