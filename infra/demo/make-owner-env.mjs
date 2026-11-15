// Run on the Owner's computer: writes the demo JWT signing key (and, optionally, the Supabase
// session-pooler URL with a password placeholder) to a file the Owner pastes into Render. The key
// never passes through chat or the repository.
// Usage: node make-owner-env.mjs <output-file> [<postgresql URL containing GANTI_DENGAN_PASSWORD>]
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';

const [target, databaseTemplate] = process.argv.slice(2);
if (!target)
  throw new Error('Usage: node make-owner-env.mjs <output-file> [database-url-template]');
if (existsSync(target)) throw new Error('Output file already exists; refusing to overwrite');
const lines = [];
if (databaseTemplate !== undefined) {
  const url = new URL(databaseTemplate);
  if (
    !/^postgres(?:ql)?:$/.test(url.protocol) ||
    url.password !== 'GANTI_DENGAN_PASSWORD' ||
    url.searchParams.get('sslmode') !== 'require' ||
    url.searchParams.get('uselibpqcompat') !== 'true'
  )
    throw new Error('Database template must be a PostgreSQL URL with the password placeholder');
  lines.push(`DATABASE_URL=${databaseTemplate}`);
}
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).trim().replaceAll('\n', '\\n');
lines.push(`JWT_PRIVATE_KEY_PEM=${pem}`);
writeFileSync(target, `${lines.join('\n')}\n`, { mode: 0o600 });
process.stdout.write('written\n');
