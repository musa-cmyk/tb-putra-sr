import fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const folder = dirname(fileURLToPath(import.meta.url)),
  root = resolve(folder, '../..');
if (process.argv.length !== 2 || resolve(process.cwd()) !== root)
  throw Error('Jalankan satu kampanye dari checkout ini.');
const sha = (v) => createHash('sha256').update(v).digest('hex');
const previous = JSON.parse(
  fs.readFileSync(
    join(root, 'evidence/local-completion/LOCAL025_PART7_CHANGE_MANIFEST_2026-10-16.json'),
    'utf8',
  ),
);
for (const f of [...previous.files, ...previous.evidence])
  if (sha(fs.readFileSync(join(root, f.path))) !== f.sha256)
    throw Error('Bukti/source bagian7 berubah: ' + f.path);
const sourceFile = join(folder, 'verify-sales-draft.mjs'),
  bytes = fs.readFileSync(sourceFile, 'utf8');
const baseline = JSON.parse(
  fs.readFileSync(join(root, '.local/LOCAL025_PART7_BEFORE_2026-10-16.json'), 'utf8'),
);
if (
  sha(bytes) !==
  baseline.files.find((f) => f.path === 'tools/local-review/verify-sales-draft.mjs')?.sha256
)
  throw Error('Runner dasar berubah.');
// Build hanya worker scan existing, bukan API/web; dua bundle kecil, tanpa instalasi.
const build = spawnSync(process.execPath, [join(folder, 'prepare-sales-scan-worker.mjs')], {
  cwd: root,
  encoding: 'utf8',
  windowsHide: true,
  timeout: 30000,
});
if (build.status !== 0) throw Error('Worker scan tidak siap.');
const worker = JSON.parse(build.stdout).file;
const target = 'apps/api/test/security/sales-draft.postgres.integration.test.ts';
let source = bytes
  .replaceAll(
    target,
    'apps/api/test/security/sales-order-approval-file.postgres.integration.test.ts',
  )
  .replace(
    'const evidence = {',
    "let campaignStartFreeD;\nconst evidence = {\n local025Part8:'ONE_FILE_CAMPAIGN',",
  )
  .replace(
    "capacity('sebelum-pg-dingin', 4);",
    "const warm=raw(['info','--format','{{.ID}}']).status===0; capacity(warm?'sebelum-pg-docker-sudah-aktif':'sebelum-pg-dingin',warm?2:4);",
  )
  .replace(
    'freeD=[long](Get-PSDrive D).Free',
    'freeC=[long](Get-PSDrive C).Free;freeD=[long](Get-PSDrive D).Free',
  )
  .replace(
    'const measured = JSON.parse(result.stdout);',
    `const measured = JSON.parse(result.stdout);
 const remainingD=7*1024**3-(19466752000-measured.freeD);
 if(campaignStartFreeD===undefined)campaignStartFreeD=measured.freeD;
 evidence.diskPlan={peakMiB:224,reserveMiB:128,startFreeD:campaignStartFreeD,remainingD,growthThisCampaign:campaignStartFreeD-measured.freeD};
 if(remainingD<(phase.startsWith('sebelum-pg')?352:128)*1024**2||campaignStartFreeD-measured.freeD>224*1024**2){save();throw Error('Estimasi puncak/cadangan disk tidak lagi muat.');}`,
  )
  .replace(
    'measured.freeD < 6 * 1024 ** 3',
    '(measured.freeD < 10 * 1024 ** 3 || 19466752000-measured.freeD>7*1024**3 || measured.freeC<12*1024**3 || 23016873984+4127875072-measured.freeC>5*1024**3)',
  )
  .replace(
    'const testEnv = {',
    "const testEnv = { TBPSR_DEMO_CLAM_VOLUME:'tbpsr_demo_clamav_20261013t053710z_data',",
  );
const begin = source.indexOf('  const child = spawn('),
  end = source.indexOf("  capacity('setelah-native', 0);", begin);
if (begin < 0 || end < 0 || source === bytes) throw Error('Struktur runner berubah.');
source =
  source.slice(0, begin) +
  `
 evidence.filePhases=[];evidence.scanWorker={file:${JSON.stringify(worker)},sha256:${JSON.stringify(sha(fs.readFileSync(worker)))}};
 for(const phase of ['fixture','scan','assert']){
  capacity('sebelum-'+phase,1);
  const args=phase==='scan'?['--expose-gc',${JSON.stringify(worker)}]:[join(root,'node_modules/vitest/vitest.mjs'),'run','--no-file-parallelism','apps/api/test/security/sales-order-approval-file.postgres.integration.test.ts','--reporter=json','--reporter=default','--outputFile='+join(output,'tests-'+phase+'.json')];
  const child=spawn(process.execPath,args,{cwd:root,env:{...testEnv,LOCAL025_FILE_PHASE:phase,ATT_SALES_PHASE:phase},windowsHide:true,stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',v=>logs+=v);child.stderr.on('data',v=>logs+=v);
  const monitor=setInterval(()=>{try{capacity(phase+'-aktif',0);}catch{evidence.capacityStopped=true;child.kill();}},3000);
  const code=await new Promise((done,reject)=>{child.once('error',reject);child.once('exit',done);});clearInterval(monitor);
  writeFileSync(join(output,'test-output-'+phase+'.txt'),logs.replaceAll(password,'[REDACTED]'));
  evidence.filePhases.push({phase,exitCode:code});save();if(code!==0||evidence.capacityStopped)throw Error('Fase '+phase+' belum lulus; seluruh hasil dipertahankan.');
 }
` +
  source.slice(end);
const temporary = join(folder, '.local025-p8-file-' + randomUUID() + '.mjs');
const proof = {
  at: new Date().toISOString(),
  baseSha256: sha(bytes),
  overlaySha256: sha(source),
  workerSha256: sha(fs.readFileSync(worker)),
  scannerGuardGiB: 6,
  peakMiB: 224,
  reserveMiB: 128,
  maxGrowthDGiB: 7,
  businessSourceChanged: false,
  exitCode: null,
};
try {
  fs.writeFileSync(temporary, source, { flag: 'wx' });
  const child = spawn(process.execPath, [temporary, 'writer'], {
    cwd: root,
    windowsHide: true,
    stdio: 'inherit',
  });
  proof.exitCode = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', done);
  });
  if (proof.exitCode !== 0) process.exitCode = 1;
} finally {
  fs.unlinkSync(temporary);
  fs.writeFileSync(
    join(root, '.local/LOCAL025_PART8_FILE_OVERLAY_2026-10-16.json'),
    JSON.stringify(proof, null, 2),
  );
}
