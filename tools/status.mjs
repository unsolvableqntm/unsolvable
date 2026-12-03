// node tools/status.mjs — runs the consensus test suite and writes web/status.json for the /docs page.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import crypto from 'node:crypto';
let out = '';
try { out = execFileSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', 'qa/core.test.mjs'], { encoding: 'utf8' }); }
catch (e) { out = e.stdout ?? ''; }
const tests = [];
for (const line of out.split('\n')) {
  const m = line.match(/^(ok|not ok) \d+ - (.+)$/);
  if (m) tests.push({ name: m[2].trim(), pass: m[1] === 'ok' });
}
const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 16);
const status = {
  ranAt: new Date().toISOString(), version: JSON.parse(fs.readFileSync('package.json', 'utf8')).version,
  genesis: JSON.parse(fs.readFileSync('genesis.json', 'utf8')).hash,
  consensusFiles: Object.fromEntries(['lib/config.mjs', 'lib/pq.mjs', 'lib/chain.mjs'].map((f) => [f, hash(f)])),
  tests, passed: tests.filter((t) => t.pass).length, total: tests.length,
};
fs.writeFileSync('web/status.json', JSON.stringify(status, null, 2));
console.log(`${status.passed}/${status.total} passed`);
