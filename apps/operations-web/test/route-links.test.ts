import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

// LINK-01: the App Router does not fill in "[id]" in a link, so such a link opens a broken page.
it('no link points at a route template', () => {
  const app = resolve(import.meta.dirname, '../app');
  const broken = readdirSync(app, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/u.test(file))
    .filter((file) =>
      /(?:pathname:|href=|push\(|replace\()\s*\{?\s*['"`]\/[^'"`]*\[/u.test(
        readFileSync(join(app, file), 'utf8'),
      ),
    );
  expect(broken).toEqual([]);
});
