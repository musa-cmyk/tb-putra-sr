// DEMO-ONLINE-2: the Vercel (embedded) demo and the laptop/Render demo share one database, so the
// key identifiers they default to must be the same. Compares without printing the values.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../../../', import.meta.url);
const names = ['TOKEN_HMAC_KEY_ID', 'ENCRYPTION_KEY_ID', 'PASSWORD_PEPPER_ID'];

test('embedded demo key identifiers equal render-start.sh defaults', () => {
  const shell = execFileSync(
    'bash',
    [
      '-c',
      `eval "$(grep -E '^export (${names.join('|')})=' infra/demo/render-start.sh)"; ` +
        names.map((name) => `printf '%s\\n' "$${name}"`).join('; '),
    ],
    { cwd: root, env: { PATH: process.env.PATH } },
  )
    .toString()
    .trim()
    .split('\n');
  const source = readFileSync(new URL('apps/api/src/embedded-defaults.ts', root), 'utf8');
  const embedded = names.map((name) => new RegExp(`${name}: '([^']+)'`).exec(source)?.[1]);
  assert.equal(shell.length, names.length);
  assert.ok(embedded.every(Boolean));
  assert.ok(
    shell.every((value, index) => value === embedded[index]),
    'defaults differ',
  );
});
