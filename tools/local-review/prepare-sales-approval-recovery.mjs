import { createRequire, isBuiltin } from 'node:module';
import { mkdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
if (process.argv.length !== 2 || resolve(process.cwd()) !== root)
  throw Error('Jalankan dari root checkout.');
const require = createRequire(import.meta.url),
  esbuild = require(
    join(root, 'node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js'),
  );
const folder = join(
    root,
    '.local/sales-approval-recovery-build',
    new Date().toISOString().replace(/\D/g, ''),
  ),
  file = join(folder, 'worker.mjs');
await mkdir(folder, { recursive: true });
const sha = (v) => createHash('sha256').update(v).digest('hex');
let result;
try {
  result = await esbuild.build({
    entryPoints: [join(root, 'apps/api/test/helpers/sales-order-approval-recovery-worker.ts')],
    outfile: file,
    bundle: true,
    packages: 'external',
    platform: 'node',
    format: 'esm',
    target: 'node24',
    tsconfig: join(root, 'tsconfig.base.json'),
    logLevel: 'silent',
    metafile: true,
    plugins: [
      {
        name: 'dependency-installed-canonical-path',
        setup(build) {
          build.onResolve({ filter: /^[^./]/ }, async (args) => {
            if (args.kind === 'entry-point' || /^[A-Za-z]:[\\/]/.test(args.path)) return;
            if (isBuiltin(args.path)) return { path: args.path, external: true };
            const local = createRequire(args.importer || join(root, 'apps/api/package.json'));
            return {
              path: pathToFileURL(await realpath(local.resolve(args.path))).href,
              external: true,
            };
          });
        },
      },
    ],
  });
} finally {
  esbuild.stop();
}
const inputs = [];
for (const p of Object.keys(result.metafile.inputs)) {
  const absolute = resolve(root, p);
  if (!absolute.startsWith(root + '\\')) throw Error('Input bundle di luar checkout.');
  inputs.push({ path: p.replaceAll('\\', '/'), sha256: sha(await readFile(absolute)) });
}
const manifest = {
  file,
  sha256: sha(await readFile(file)),
  inputs,
  noInstall: true,
  compilerVersion: esbuild.version,
};
await writeFile(join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
await writeFile(
  join(root, '.local/sales-approval-recovery-build-current.json'),
  JSON.stringify({ folder, file, manifest: join(folder, 'manifest.json') }, null, 2),
);
console.log(JSON.stringify({ file, inputs: inputs.length, noInstall: true }));
