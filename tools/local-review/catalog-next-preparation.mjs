import { createHash } from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export function assertNextResourceGate(profile, run, now = Date.now(), liveMonitor) {
  // A JSON marker is not proof of a live, authorized host collector.
  if (profile?.executionEnabled !== true || typeof liveMonitor !== 'function')
    throw new Error('NEXT_HOST_GATE_UNVERIFIED');
  const expected = {
    requiredAvailableBytes: 3221225472,
    reserveBytes: 1073741824,
    minimumFreeCBytes: 12884901888,
    minimumFreeDBytes: 10737418240,
    baselineFreeDBytes: 19466752000,
    maximumGrowthDBytes: 7516192768,
    viewMaximumBytes: 4194304,
    viewMaximumFiles: 200,
    preparationSeconds: 30,
    startupSeconds: 90,
    cleanupSeconds: 60,
    maxProcesses: 3,
    jobMemoryBytes: 2147483648,
  };
  if (Object.entries(expected).some(([key, value]) => profile[key] !== value))
    throw new Error('NEXT_PROFILE_CONTRACT_CHANGED');
  const h = liveMonitor();
  if (
    !h ||
    !/^catalog-\d{14}$/.test(run) ||
    h.run !== run ||
    !Number.isSafeInteger(now) ||
    !Number.isSafeInteger(h.capturedAt) ||
    now - h.capturedAt > 5000 ||
    h.capturedAt > now ||
    !['availableBytes', 'freeCBytes', 'freeDBytes'].every(
      (key) => Number.isSafeInteger(h[key]) && h[key] >= 0,
    ) ||
    h.availableBytes < profile.requiredAvailableBytes ||
    !Number.isFinite(h.committedRatio) ||
    h.committedRatio < 0 ||
    h.committedRatio >= 0.9 ||
    h.freeCBytes < profile.minimumFreeCBytes ||
    h.freeDBytes < profile.minimumFreeDBytes ||
    Math.max(0, profile.baselineFreeDBytes - h.freeDBytes) + profile.viewMaximumBytes >
      profile.maximumGrowthDBytes
  )
    throw new Error('NEXT_HOST_RESOURCE_REJECTED');
  return Object.freeze({ ...h });
}

function within(root, path) {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

// First-party view only: no dependencies, workspace relocation or denied-source alias.
export function prepareNextView(root, runRoot, limits) {
  root = resolve(root);
  runRoot = resolve(runRoot);
  if (limits.viewMaximumBytes !== 4194304 || limits.viewMaximumFiles !== 200)
    throw new Error('VIEW_LIMIT_CONTRACT_CHANGED');
  if (!within(root, runRoot)) throw new Error('VIEW_OUTSIDE_WORKSPACE');
  if (lstatSync(root).isSymbolicLink() || realpathSync(root) !== root)
    throw new Error('VIEW_ROOT_LINK_REJECTED');
  const source = resolve(root, 'apps/public-web');
  const view = resolve(runRoot, 'apps/public-web');
  let ancestor = resolve(runRoot, '..');
  while (ancestor !== root) {
    if (
      !within(root, ancestor) ||
      lstatSync(ancestor).isSymbolicLink() ||
      realpathSync(ancestor) !== ancestor
    )
      throw new Error('VIEW_TARGET_ANCESTOR_REJECTED');
    ancestor = resolve(ancestor, '..');
  }
  const inputs = [];
  let bytes = 0;
  function walk(directory, prefix = '') {
    if (lstatSync(directory).isSymbolicLink() || realpathSync(directory) !== directory)
      throw new Error('VIEW_SOURCE_LINK_REJECTED');
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const name = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (/^\.env(?:$|\.)/i.test(entry.name) && entry.name !== '.env.example')
        throw new Error('VIEW_DOTENV_REJECTED');
      if (
        !prefix &&
        !['app', 'public', 'package.json', 'tsconfig.json', 'next-env.d.ts'].includes(entry.name)
      )
        continue;
      if (entry.isSymbolicLink()) throw new Error('VIEW_SOURCE_LINK_REJECTED');
      if (entry.isDirectory()) walk(resolve(directory, entry.name), name);
      else if (entry.isFile()) {
        const data = readFileSync(resolve(directory, entry.name));
        bytes += data.length;
        inputs.push({ name, data, sha256: createHash('sha256').update(data).digest('hex') });
        if (bytes > limits.viewMaximumBytes || inputs.length > limits.viewMaximumFiles)
          throw new Error('VIEW_CAP');
      }
    }
  }
  walk(source);
  for (const required of [
    'package.json',
    'tsconfig.json',
    'next-env.d.ts',
    'app/layout.tsx',
    'app/page.tsx',
  ]) {
    if (!inputs.some((item) => item.name === required))
      throw new Error('VIEW_REQUIRED_SOURCE_MISSING');
  }
  // mkdir without recursive rejects any prior run target. Existing partial output is retained.
  mkdirSync(runRoot);
  mkdirSync(view, { recursive: true });
  const outputs = [];
  let outputBytes = 0;
  for (const item of inputs) {
    const target = resolve(view, item.name);
    if (!within(view, target)) throw new Error('VIEW_PATH_ESCAPE');
    mkdirSync(resolve(target, '..'), { recursive: true });
    let data = item.data;
    if (item.name === 'tsconfig.json') {
      const config = JSON.parse(data);
      config.extends = resolve(root, 'tsconfig.base.json');
      data = Buffer.from(JSON.stringify(config, null, 2));
    }
    outputBytes += data.length;
    if (outputBytes > limits.viewMaximumBytes) throw new Error('VIEW_CAP');
    writeFileSync(target, data, { flag: 'wx' });
    outputs.push({ name: item.name, sha256: createHash('sha256').update(data).digest('hex') });
  }
  for (const { name, sha256 } of inputs) {
    if (
      createHash('sha256')
        .update(readFileSync(resolve(source, name)))
        .digest('hex') !== sha256
    )
      throw new Error('VIEW_SOURCE_CHANGED');
  }
  writeFileSync(
    resolve(runRoot, 'source-view-manifest.json'),
    JSON.stringify(
      {
        bytes,
        outputBytes,
        sources: inputs.map(({ name, sha256 }) => ({ name, sha256 })),
        outputs,
      },
      null,
      2,
    ),
    { flag: 'wx' },
  );
  return view;
}
