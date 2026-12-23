// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MakerCredit } from '../app/components/maker-credit';
import { maker } from '../app/lib/maker';

const links = () => screen.getAllByRole('link').map((link) => link.getAttribute('href'));

describe('MAKER-01 who built the system', () => {
  afterEach(cleanup);

  it('links to the GitHub account and hides a website that is not filled in', () => {
    render(<MakerCredit en={false} details={{ ...maker, website: '' }} />);
    expect(screen.getByText(/Dibuat oleh/u)).toBeTruthy();
    expect(links()).toEqual(['https://github.com/musa-cmyk']);
  });

  it('shows the website once it is filled in', () => {
    const details = { ...maker, website: 'https://example.test' };
    render(<MakerCredit en details={details} />);
    expect(links()).toEqual(['https://github.com/musa-cmyk', 'https://example.test']);
  });

  it('both apps carry the same details', () => {
    const apps = resolve(import.meta.dirname, '../..');
    const read = (file: string) => readFileSync(resolve(apps, file), 'utf8');
    expect(read('public-web/app/maker.ts')).toBe(read('operations-web/app/lib/maker.ts'));
  });
});
