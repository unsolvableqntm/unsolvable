// node tools/build-bridge.mjs : copies the compiled bridge contracts (forge build in contracts/) into lib/bridge-artifacts.json,
// so the node, the tests and the deploy page use the exact bytecode that was compiled and reviewed.
import fs from 'node:fs';
const out = (n) => JSON.parse(fs.readFileSync(`contracts/out/${n}.sol/${n}.json`, 'utf8'));
const a = {};
for (const n of ['UnsolvableVault', 'UnsolvableBridgeRH', 'TestToken']) { const j = out(n); a[n] = { bytecode: j.bytecode.object, runtime: j.deployedBytecode.object }; }
fs.writeFileSync('lib/bridge-artifacts.json', JSON.stringify(a, null, 1) + '\n');
fs.writeFileSync('web/js/bridge-rh.json', JSON.stringify({ bytecode: a.UnsolvableBridgeRH.bytecode }) + '\n'); // for /deploy-bridge.html
console.log('bridge artifacts:', Object.keys(a).map((k) => `${k} ${(a[k].runtime.length - 2) / 2} B`).join(', '));
