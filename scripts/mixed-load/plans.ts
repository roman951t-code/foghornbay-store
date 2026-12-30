import assert from 'node:assert/strict';
import type {Client} from 'pg';

type PlanNode = {
  'Node Type': string; 'Relation Name'?: string; 'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number; 'Actual Rows': number; 'Actual Loops': number; Plans?: PlanNode[];
};

export function scanSummary(root: PlanNode) {
  const scans = new Set<string>();
  let removed = 0;
  let translationRows = 0;
  function visit(node: PlanNode) {
    const loops = node['Actual Loops'];
    const rejected = node['Rows Removed by Filter'] ?? 0;
    if (node['Node Type'].includes('Scan') && node['Relation Name']) {
      scans.add(node['Relation Name'] + '/' + node['Node Type']);
      // EXPLAIN returns rounded per-loop counts. This estimates visits, not distinct products.
      if (node['Relation Name'] === 'ProductTranslation') {
        translationRows += loops * (node['Actual Rows'] + rejected + (node['Rows Removed by Index Recheck'] ?? 0));
      }
    }
    removed += rejected * loops;
    node.Plans?.forEach(visit);
  }
  visit(root);
  return {removed, translationRows, scans: [...scans].sort()};
}

export async function plans(sql: Client, statements: Map<string, {text: string; values: unknown[]}>, keys: string[]) {
  const result: Record<string, object> = {};
  await sql.query('BEGIN READ ONLY');
  try {
    for (const key of keys) {
      const statement = statements.get(key);
      assert.ok(statement, 'Missing query plan for ' + key);
      const explained = await sql.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + statement.text, statement.values);
      const plan = explained.rows[0]['QUERY PLAN'][0];
      result[key] = {ms: plan['Execution Time'], hits: plan.Plan['Shared Hit Blocks'], reads: plan.Plan['Shared Read Blocks'],
        temp: plan.Plan['Temp Written Blocks'], ...scanSummary(plan.Plan)};
    }
    return result;
  } finally {await sql.query('ROLLBACK');}
}
