import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { MetricsService } from './metrics.service';

const monitoring = join(__dirname, '../../../../monitoring');

/** Every series name the API exports, including histogram suffixes. */
async function exportedNames(): Promise<Set<string>> {
  const names = new Set<string>();
  for (const m of await new MetricsService().getRegistry().getMetricsAsJSON()) {
    names.add(m.name);
    if (String(m.type) === 'histogram') ['_bucket', '_sum', '_count'].forEach((s) => names.add(m.name + s));
  }
  return names;
}

// An alert on a metric that does not exist never fires and gives no error, so check the names.
test('alerts and the ITSM dashboard only use metrics the API exports', { skip: !existsSync(monitoring) && 'monitoring/ not present' }, async () => {
  const names = await exportedNames();
  const alerts = readFileSync(join(monitoring, 'prometheus-alerts.yml'), 'utf8');
  const exprs = [...alerts.matchAll(/^ {4}expr:([\s\S]*?)^ {4}(?:for|labels):/gm)].map((m) => m[1]);
  assert.equal(exprs.length, [...alerts.matchAll(/- alert:/g)].length, 'could not read every alert expression');
  for (const e of exprs) assert.match(e, /\bitsm_|\bup\{job="itsm-/, `alert without an ITSM metric: ${e.trim()}`);

  const dashboards = readdirSync(join(monitoring, 'grafana/dashboards'))
    .filter((f) => f.endsWith('.json'))
    .flatMap((f) => [...readFileSync(join(monitoring, 'grafana/dashboards', f), 'utf8').matchAll(/"expr": *"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]));

  const used = new Set([...exprs, ...dashboards].flatMap((e) => e.match(/\b(?:itsm|http)_[a-z0-9_]+/g) ?? []));
  assert.deepEqual([...used].filter((n) => !names.has(n)), []);
});
