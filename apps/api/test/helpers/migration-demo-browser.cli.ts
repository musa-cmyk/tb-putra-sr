import type { DemoBrowserFixture } from './migration-demo-browser-prepare.js';

if (!process.send || process.env.TBPSR_DEMO_BROWSER !== 'true')
  throw new Error('Runner demo melalui IPC diperlukan');

try {
  if (process.argv[2] === 'prepare') {
    const { prepareMigrationDemoBrowser } = await import('./migration-demo-browser-prepare.js');
    const fixture = await prepareMigrationDemoBrowser();
    await new Promise<void>((done, reject) =>
      process.send!({ type: 'fixture', fixture }, (error) => (error ? reject(error) : done())),
    );
    process.disconnect();
  } else if (process.argv[2] === 'browser') {
    const fixture = await new Promise<DemoBrowserFixture>((done, reject) => {
      const timer = setTimeout(() => reject(new Error('Fixture IPC belum diterima')), 15000);
      process.once('message', (message) => {
        clearTimeout(timer);
        const payload = message as { type: string; fixture: DemoBrowserFixture };
        if (payload.type !== 'fixture') reject(new Error('Fixture IPC tidak sah'));
        else done(payload.fixture);
      });
    });
    const { migrationDemoBrowser } = await import('./migration-demo-browser.js');
    await migrationDemoBrowser(fixture);
    process.send({ type: 'result', result: 'PASS' });
    process.disconnect();
  } else throw new Error('Fase runner tidak dikenal');
} catch (error) {
  // Jangan sertakan nilai SQL, konfigurasi, kredensial, cookie atau URL privat.
  const value = error as { name?: string; code?: string; stack?: string };
  process.send?.({
    type: 'result',
    result: 'FAIL',
    errorName: value.name ?? 'Error',
    code: value.code ?? null,
    locations: value.stack
      ?.split('\n')
      .filter((line) => /^\s+at /.test(line))
      .slice(0, 5),
  });
  process.disconnect?.();
  process.exitCode = 1;
}
