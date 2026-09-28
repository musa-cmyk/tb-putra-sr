import type { DatabaseReleaseLogger } from './release.js';

interface TextWriter {
  write(value: string): unknown;
}

export interface DatabaseReleaseRuntime {
  run(logger: DatabaseReleaseLogger): Promise<unknown>;
  close(): Promise<void>;
}

export interface DatabaseReleaseCliOptions {
  connectionString: string | undefined;
  createRuntime(connectionString: string): DatabaseReleaseRuntime;
  stdout: TextWriter;
  stderr: TextWriter;
}

export async function executeDatabaseReleaseCli(
  options: DatabaseReleaseCliOptions,
): Promise<number> {
  let runtime: DatabaseReleaseRuntime | undefined;
  let failed = false;
  try {
    if (!options.connectionString) throw new Error('Database configuration unavailable');
    runtime = options.createRuntime(options.connectionString);
    await runtime.run((entry) => {
      options.stdout.write(`${JSON.stringify(entry)}\n`);
    });
  } catch {
    failed = true;
  }

  if (runtime) {
    try {
      await runtime.close();
    } catch {
      failed = true;
    }
  }

  if (failed) {
    options.stderr.write('{"stage":"database_release","status":"failed"}\n');
    return 1;
  }
  return 0;
}
