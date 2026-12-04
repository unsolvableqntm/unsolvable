// node tools/build-extension.mjs → extension/dist (load unpacked) + deliver/unsolvable-wallet-<version>.zip (Chrome Web Store upload)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process'; // zip
import { build } from 'esbuild';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = path.join(ROOT, 'extension/src'), DIST = path.join(ROOT, 'extension/dist');
fs.rmSync(DIST, { recursive: true, force: true }); fs.mkdirSync(path.join(DIST, 'icons'), { recursive: true }); fs.mkdirSync(path.join(DIST, 'fonts'));
const common = { bundle: true, minify: true, target: 'chrome111', legalComments: 'none', logLevel: 'warning' };
await build({ ...common, entryPoints: { bg: `${SRC}/bg.mjs`, popup: `${SRC}/popup.mjs`, approve: `${SRC}/approve.mjs` }, outdir: DIST, format: 'esm' });
await build({ ...common, entryPoints: { content: `${SRC}/content.js`, inpage: `${SRC}/inpage.js` }, outdir: DIST, format: 'iife' });
for (const s of [16, 32, 48, 128]) fs.copyFileSync(path.join(SRC, `icons/icon-${s}.png`), path.join(DIST, `icons/icon-${s}.png`));
const ip = path.join(DIST, 'inpage.js');
fs.writeFileSync(ip, fs.readFileSync(ip, 'utf8').replace('__ICON__', 'data:image/png;base64,' + fs.readFileSync(path.join(DIST, 'icons/icon-48.png')).toString('base64')));
for (const f of ['manifest.json', 'popup.html', 'approve.html', 'ui.css']) fs.copyFileSync(path.join(SRC, f), path.join(DIST, f));
fs.copyFileSync(path.join(SRC, 'fonts/Switzer-Variable.woff2'), path.join(DIST, 'fonts/Switzer-Variable.woff2'));
const { version } = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
fs.mkdirSync(path.join(ROOT, 'deliver'), { recursive: true }); const zip = path.join(ROOT, `deliver/unsolvable-wallet-${version}.zip`); fs.rmSync(zip, { force: true });
execFileSync('zip', ['-qr', zip, '.'], { cwd: DIST });
const dl = path.join(ROOT, 'web/downloads'); fs.mkdirSync(dl, { recursive: true }); fs.copyFileSync(zip, path.join(dl, path.basename(zip)));
const sha = (await import('node:crypto')).createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
fs.writeFileSync(path.join(dl, path.basename(zip) + '.sha256'), `${sha}  ${path.basename(zip)}\n`);
const shots = path.join(ROOT, 'extension/shots'), img = path.join(ROOT, 'pages/img/extension');
if (fs.existsSync(shots)) { fs.mkdirSync(img, { recursive: true }); for (const f of fs.readdirSync(shots)) if (f.endsWith('.png')) fs.copyFileSync(path.join(shots, f), path.join(img, f)); }
// Firefox: same code, background as a module script instead of a service worker, plus the Gecko id and data policy
const FFX = path.join(ROOT, 'extension/dist-firefox'); fs.rmSync(FFX, { recursive: true, force: true }); fs.cpSync(DIST, FFX, { recursive: true });
const mf = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8'));
delete mf.minimum_chrome_version; mf.background = { scripts: ['bg.js'], type: 'module' };
mf.browser_specific_settings = { gecko: { id: 'wallet@unsolvablequantum.com', strict_min_version: '128.0', data_collection_permissions: { required: ['none'] } } };
fs.writeFileSync(path.join(FFX, 'manifest.json'), JSON.stringify(mf, null, 2) + '\n');
const fzip = path.join(ROOT, `deliver/unsolvable-wallet-firefox-${version}.zip`); fs.rmSync(fzip, { force: true });
execFileSync('zip', ['-qr', fzip, '.'], { cwd: FFX });
fs.copyFileSync(fzip, path.join(dl, path.basename(fzip)));
console.log('firefox', version, '→', path.relative(ROOT, fzip), (fs.statSync(fzip).size / 1024).toFixed(0) + ' KB');
console.log('extension', version, '→', path.relative(ROOT, DIST), '+', path.relative(ROOT, zip), (fs.statSync(zip).size / 1024).toFixed(0) + ' KB');
