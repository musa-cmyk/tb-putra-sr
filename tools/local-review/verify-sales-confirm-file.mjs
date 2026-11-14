import { readFile, writeFile, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..');
if (process.argv.length !== 2 || resolve(process.cwd()) !== root)
  throw Error('Jalankan kampanye file baru dari checkout ini.');
const bytes = await readFile(join(folder, 'verify-sales-draft.mjs')),
  sha = (v) => createHash('sha256').update(v).digest('hex');
const baseline = JSON.parse(
  (await readFile(join(root, '.local/LOCAL025_PART2_BEFORE_2026-10-15.json'), 'utf8')).replace(
    /^\uFEFF/,
    '',
  ),
);
if (
  baseline.files.find((f) => f.path === 'tools/local-review/verify-sales-draft.mjs')?.sha256 !==
  sha(bytes)
)
  throw Error('Runner terlindungi berubah.');
const prepared = spawnSync(process.execPath, [join(folder, 'prepare-sales-scan-worker.mjs')], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 30000,
});
if (prepared.status !== 0) throw Error('Build worker scan belum berhasil.');
const worker = JSON.parse(prepared.stdout).file;
let source = bytes
  .toString()
  .replace(
    'const evidence = {',
    "const evidence = {\n  local025FileConfirm:'LOCAL025_MANUAL_FILE_CONFIRM_V1',",
  );
source = source.replace(
  'const testEnv = {',
  "const testEnv = {\n TBPSR_DEMO_CLAM_VOLUME:'tbpsr_demo_clamav_20261013t053710z_data',",
);
const begin = source.indexOf('  const child = spawn('),
  end = source.indexOf("  capacity('setelah-native', 0);", begin);
if (begin < 0 || end < 0) throw Error('Batas orchestration berubah.');
source =
  source.slice(0, begin) +
  `
  evidence.fileConfirmPhases=[];
  for(const phase of ['fixture','scan','assert']){
    if(phase==='scan'){
      d(['restart','--time','5',name]);
      const owned=JSON.parse(d(['inspect',name,'--format','{"labels":{{json .Config.Labels}},"ports":{{json .NetworkSettings.Ports}}}']));
      const ports=owned.ports['5432/tcp'];if(owned.labels['tbpsr.review-run']!==run||owned.labels['tbpsr.purpose']!==purpose||ports.length!==1||ports[0].HostIp!=='127.0.0.1')throw Error('Ownership PG berubah.');
      testEnv.PRICING_TEST_DATABASE_URL='postgresql://demo_test:'+password+'@127.0.0.1:'+ports[0].HostPort+'/'+database;evidence.port=ports[0].HostPort;
      for(let i=0;i<30;i++){if(raw(['exec',name,'pg_isready','-U','demo_test','-d',database]).status===0)break;if(i===29)throw Error('PG belum siap');await new Promise(done=>setTimeout(done,250));}
    }
    capacity('sebelum-'+phase,1);
    const args=phase==='scan'?['--expose-gc',${JSON.stringify(worker)}]:[join(root,'node_modules/vitest/vitest.mjs'),'run','--no-file-parallelism','apps/api/test/security/sales-confirm-file.postgres.integration.test.ts','--reporter=json','--reporter=default','--outputFile='+join(output,'tests-'+phase+'.json')];
    const child=spawn(process.execPath,args,{cwd:root,env:{...testEnv,LOCAL025_FILE_PHASE:phase,ATT_SALES_PHASE:phase},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let logs='';child.stdout.on('data',v=>logs+=v);child.stderr.on('data',v=>logs+=v);
    const monitor=setInterval(()=>{try{capacity(phase+'-aktif',0);}catch{evidence.capacityStopped=true;child.kill();}},10000);
    const code=await new Promise((done,reject)=>{child.once('error',reject);child.once('exit',done);});clearInterval(monitor);
    writeFileSync(join(output,'test-output-'+phase+'.txt'),logs.replaceAll(password,'[REDACTED]'));
    evidence.fileConfirmPhases.push({phase,exitCode:code});save();if(code!==0||evidence.capacityStopped)throw Error('Fase '+phase+' belum lulus; bukti dipertahankan.');
  }
` +
  source.slice(end);
const temporary = join(folder, '.local025-file-' + randomUUID() + '.mjs'),
  audit = {
    sourceSha256: sha(bytes),
    overlaySha256: sha(source),
    originalGuardUnchanged: true,
    scannerGuardGiB: 6,
    phasedProcesses: true,
    exitCode: null,
  };
try {
  await writeFile(temporary, source, { flag: 'wx' });
  const child = spawn(process.execPath, [temporary, 'writer'], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
  });
  audit.exitCode = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  if (audit.exitCode !== 0) process.exitCode = 1;
} finally {
  await unlink(temporary);
  await writeFile(
    join(root, '.local/LOCAL025_FILE_CONFIRM_OVERLAY_2026-10-15.json'),
    JSON.stringify(audit, null, 2),
  );
}
