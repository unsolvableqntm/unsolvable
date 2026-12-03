// node tools/build-web.mjs — bundles the browser code (keys, signing, mining) from lib/ into web/js.
import { build } from 'esbuild';
await build({ entryPoints: { core: 'web/src/core.mjs', 'mine-worker': 'web/src/mine-worker.mjs' }, outdir: 'web/js', bundle: true, format: 'esm', minify: true, target: 'es2022', legalComments: 'none', logLevel: 'info' });
