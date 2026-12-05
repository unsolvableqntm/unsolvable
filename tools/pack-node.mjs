// node tools/pack-node.mjs — builds web/downloads/node-<version>.tar.gz (+ SHA256SUMS) for "Run a node".
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const v = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const name = `node-${v}`, tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'pack-')), dir = path.join(tmp, name);
fs.mkdirSync(dir);
for (const f of ['server.mjs', 'genesis.json', 'genesis.mainnet.json', 'package.json', 'package-lock.json']) fs.copyFileSync(f, path.join(dir, f));
fs.copyFileSync('NODE_README.md', path.join(dir, 'README.md'));
fs.cpSync('lib', path.join(dir, 'lib'), { recursive: true });
fs.cpSync('web', path.join(dir, 'web'), { recursive: true, filter: (s) => !/web\/(downloads|src)(\/|$)/.test(s) });
fs.mkdirSync('web/downloads', { recursive: true });
const out = path.resolve(`web/downloads/${name}.tar.gz`);
execFileSync('tar', ['-czf', out, '-C', tmp, name], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
fs.rmSync(tmp, { recursive: true, force: true });
const sum = crypto.createHash('sha256').update(fs.readFileSync(out)).digest('hex');
fs.writeFileSync('web/downloads/SHA256SUMS', `${sum}  ${name}.tar.gz\n`);
console.log(out, (fs.statSync(out).size / 1024).toFixed(0) + ' KB', sum);
