import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..');
const resumeRun = /^--resume=(\d{17}_[a-f0-9]{6})$/.exec(process.argv[2] ?? '')?.[1];
let resumePhases = ['crash', 'assert'];
if (process.argv.length !== (resumeRun ? 3 : 2) || resolve(process.cwd()) !== root)
  throw Error('Hanya fixture lokal baru dari root checkout.');
if (resumeRun) {
  const output = join(root, '.local/local024-native', resumeRun);
  const crash = await readFile(join(output, 'sales-file-crash-proof.json'), 'utf8')
    .then(JSON.parse)
    .catch(() => null);
  const snapshot = await readFile(join(output, 'sales-file-crash-snapshot-proof.json'), 'utf8')
    .then(JSON.parse)
    .catch(() => null);
  if (crash?.run === resumeRun && crash.result === 'PASS') {
    if (snapshot?.result === 'PASS')
      throw Error('Crash dan assertion sudah PASS; gunakan bukti tersimpan.');
    resumePhases = ['assert'];
  }
}
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs')),
  hash = (value) => createHash('sha256').update(value).digest('hex');
const prepared = spawnSync(process.execPath, [join(folder, 'prepare-sales-scan-worker.mjs')], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 30000,
});
if (prepared.status !== 0) throw Error('Kompilasi worker lokal belum berhasil.');
const bundleInfo = JSON.parse(prepared.stdout),
  bundle = bundleInfo.file;
const manifest = JSON.parse(
  await readFile(
    join(root, 'evidence/local-completion/LOCAL024_CHANGE_MANIFEST_2026-10-15.json'),
    'utf8',
  ),
);
if (
  manifest.candidates.find((f) => f.path === 'tools/local-review/verify-sales-draft.mjs')
    ?.sha256 !== hash(bytes)
)
  throw Error('Runner terlindungi berubah; koordinasikan.');
let source = bytes
  .toString('utf8')
  .replace(
    'const evidence = {',
    "const evidence = {\n salesFileCrashOverlay:'LOCAL023_SCAN_CRASH_V1',",
  );
source = source.replace(
  'const testEnv = {',
  'const testEnv = {\n ATT_SALES_SCAN_BUNDLE:' +
    JSON.stringify(bundle) +
    ",\n TBPSR_DEMO_CLAM_VOLUME:'tbpsr_demo_clamav_20261013t053710z_data',",
);
const begin = source.indexOf('  const child = spawn('),
  end = source.indexOf("  capacity('setelah-native', 0);", begin);
if (begin < 0 || end < 0) throw Error('Batas orchestration berubah.');
source =
  source.slice(0, begin) +
  `
 evidence.crashPhases=[];
 for(const phase of ${JSON.stringify(resumeRun ? resumePhases : ['fixture', 'crash', 'assert'])}) {
   if(phase==='crash' && ${!resumeRun}) {
     // Hanya PG milik kampanye: lepaskan backend/cache fixture sebelum worker baru.
     d(['restart','--time','5',name]);
     const restarted=JSON.parse(d(['inspect',name]))[0];
     const freshPorts=restarted.NetworkSettings.Ports['5432/tcp'];
     if(restarted.Config.Labels['tbpsr.review-run']!==run||restarted.Config.Labels['tbpsr.purpose']!==purpose||freshPorts.length!==1||freshPorts[0].HostIp!=='127.0.0.1')throw Error('Ownership PG restart berubah.');
     testEnv.PRICING_TEST_DATABASE_URL='postgresql://demo_test:'+password+'@127.0.0.1:'+freshPorts[0].HostPort+'/'+database;
     evidence.port=freshPorts[0].HostPort;
     for(let i=0;i<30;i++){if(raw(['exec',name,'pg_isready','-U','demo_test','-d',database]).status===0)break;if(i===29)throw Error('PG restart belum siap');await new Promise(done=>setTimeout(done,250));}
   }
   capacity('sebelum-'+phase,1);
   const args=phase==='crash'?['--expose-gc',${JSON.stringify(bundleInfo.crash)}]:[join(root,'node_modules/vitest/vitest.mjs'),'run','--no-file-parallelism','apps/api/test/security/sales-file-crash.postgres.integration.test.ts','--reporter=json','--reporter=default','--outputFile='+join(output,'tests-'+phase+'.json')];
   const child=spawn(process.execPath,args,{cwd:root,env:{...testEnv,ATT_SALES_CRASH_PHASE:phase,TSX_TSCONFIG_PATH:join(root,'tsconfig.base.json')},windowsHide:true,stdio:['ignore','pipe','pipe']});
   let logs='';child.stdout.on('data',v=>logs+=v);child.stderr.on('data',v=>logs+=v);
   const monitor=setInterval(()=>{try{capacity(phase+'-aktif',0);}catch{evidence.capacityStopped=true;child.kill();}},10000);
   const code=await new Promise((done,reject)=>{child.once('error',reject);child.once('exit',done);});clearInterval(monitor);
   writeFileSync(join(output,'test-output-'+phase+'.txt'),logs.replaceAll(password,'[REDACTED]'));
   evidence.crashPhases.push({phase,exitCode:code});save();
   if(code!==0||evidence.capacityStopped)throw Error('Fase '+phase+' belum lulus; bukti dipertahankan.');
 }
` +
  source.slice(end);
if (resumeRun) {
  const output = join(root, '.local/local024-native', resumeRun),
    prior = JSON.parse(await readFile(join(output, 'runner.json'), 'utf8'));
  if (
    prior.run !== resumeRun ||
    prior.stopped !== true ||
    prior.salesFileCrashOverlay !== 'LOCAL023_SCAN_CRASH_V1'
  )
    throw Error('Checkpoint crash bukan milik tahap ini.');
  const stamp = new Date().toISOString().replace(/\D/g, '');
  for (const file of ['sales-file-crash-proof.json', 'sales-file-crash-child.log']) {
    try {
      await writeFile(join(output, file + '.before-' + stamp), await readFile(join(output, file)), {
        flag: 'wx',
      });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  source = source.replace(
    /const run = new Date\(\)\.toISOString\(\)\.replace\([^\n]+\n/,
    'const run = ' + JSON.stringify(resumeRun) + ';\n',
  );
  source = source.replace(
    "join(output, 'runner.json')",
    "join(output, 'runner-resume-" + stamp + ".json')",
  );
  source = source.replace("'tests-'+phase+'.json'", "'tests-'+phase+'-resume-" + stamp + ".json'");
  source = source.replace(
    "'test-output-'+phase+'.txt'",
    "'test-output-'+phase+'-resume-" + stamp + ".txt'",
  );
  const beginStart = source.indexOf("  d([\n    'volume',"),
    endStart = source.indexOf("  const info = JSON.parse(d(['inspect', name]))[0];", beginStart);
  if (beginStart < 0 || endStart < 0) throw Error('Batas start berubah.');
  source =
    source.slice(0, beginStart) +
    `
 const owned=JSON.parse(d(['inspect',name]))[0],binding=owned.HostConfig.PortBindings['5432/tcp'];
 if(owned.State.Running||owned.Config.Labels['tbpsr.review-run']!==run||owned.Config.Labels['tbpsr.purpose']!==purpose||owned.Image!==image.Id||owned.Mounts.length!==1||owned.Mounts[0].Name!==volume||owned.Mounts[0].Type!=='volume'||binding.length!==1||binding[0].HostIp!=='127.0.0.1')throw Error('Ownership resume tidak cocok atau target aktif.');
 const volumeInfo=JSON.parse(d(['volume','inspect',volume]))[0];if(volumeInfo.Labels['tbpsr.review-run']!==run||volumeInfo.Labels['tbpsr.purpose']!==purpose)throw Error('Volume resume tidak cocok.');
 const password=randomBytes(24).toString('hex');d(['start',name]);created=true;
 ` +
    source.slice(endStart);
  const markerStart = source.indexOf("  d(['exec', '-i', name, 'psql'"),
    markerEnd = source.indexOf("  capacity('pg-siap-sebelum-native', 1);", markerStart);
  if (markerStart < 0 || markerEnd < 0) throw Error('Batas marker berubah.');
  source =
    source.slice(0, markerStart) +
    `
 const marker=JSON.parse(d(['exec',name,'psql','-U','demo_test','-d',database,'-tA','-v','ON_ERROR_STOP=1','-c',"SELECT shobj_description(oid,'pg_database') FROM pg_database WHERE datname=current_database()"]));
 if(marker?.purpose!==purpose||marker?.run!==run)throw Error('DB resume tidak cocok.');
 d(['exec','-i',name,'psql','-U','demo_test','-d',database,'-v','ON_ERROR_STOP=1'],{input:"ALTER ROLE demo_test PASSWORD '"+password+"';"});
 ` +
    source.slice(markerEnd);
}
const temporary = join(folder, '.sales-file-crash-' + randomUUID() + '.mjs');
await writeFile(temporary, source, { flag: 'wx' });
try {
  const child = spawn(process.execPath, [temporary, 'writer'], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
  });
  const code = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  if (code !== 0) process.exitCode = 1;
} finally {
  await unlink(temporary);
  await writeFile(
    join(root, '.local/sales-file-crash-overlay-' + randomUUID() + '.json'),
    JSON.stringify(
      { canonicalSha256: hash(bytes), overlaySha256: hash(source), guardUnchanged: true },
      null,
      2,
    ),
  );
}
