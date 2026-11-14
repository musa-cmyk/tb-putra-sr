import { createRequire } from 'node:module';
import { mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isBuiltin } from 'node:module';
import { createHash } from 'node:crypto';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
if (process.argv.length !== 2 || resolve(process.cwd()) !== root)
  throw Error('Jalankan dari root tanpa target lain.');
const require = createRequire(import.meta.url),
  esbuild = require(
    join(root, 'node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js'),
  );
const output = join(
    root,
    '.local/sales-scan-worker-build',
    new Date().toISOString().replace(/\D/g, ''),
  ),
  file = join(output, 'worker.mjs'),
  crash = join(output, 'crash.mjs');
await mkdir(output, { recursive: true });
try {
  for (const [entry, outfile] of [
    ['sales-file-scan-worker.ts', file],
    ['sales-file-crash-worker.ts', crash],
  ])
    await esbuild.build({
      entryPoints: [join(root, 'apps/api/test/helpers', entry)],
      outfile,
      bundle: true,
      packages: 'external',
      platform: 'node',
      format: 'esm',
      target: 'node24',
      tsconfig: join(root, 'tsconfig.base.json'),
      logLevel: 'silent',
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
await writeFile(
  join(output, 'manifest.json'),
  JSON.stringify(
    {
      entry: 'apps/api/test/helpers/sales-file-scan-worker.ts',
      file,
      sha256: createHash('sha256')
        .update(await readFile(file))
        .digest('hex'),
      noInstall: true,
    },
    null,
    2,
  ),
);
console.log(JSON.stringify({ file, crash }));
