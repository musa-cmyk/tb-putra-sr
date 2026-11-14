// @vitest-environment jsdom
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PublicError from '../app/error';

afterEach(cleanup);

describe('PUB-AC-004/015 keadaan error publik', () => {
  it('menampilkan pesan berlabel tanpa pesan/digest/stack internal', () => {
    const error = Object.assign(new Error('PRIVATE_CREDENTIAL_CANARY'), {
      digest: 'PRIVATE_DIGEST_CANARY',
    });
    render(createElement(PublicError, { error, retry: vi.fn() }));
    const alert = screen.getByRole('alert', { name: 'Informasi toko belum dapat dimuat' });
    expect(alert.textContent).not.toMatch(/PRIVATE_|credential|digest|stack/i);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Informasi toko belum dapat dimuat',
    );
  });

  it('tidak mencoba ulang saat mount/rerender; satu klik meminta pemuatan ulang sekali', () => {
    const retry = vi.fn();
    const props = { error: new Error('PUBLIC_CATALOG_UNAVAILABLE'), retry };
    const view = render(createElement(PublicError, props));
    view.rerender(createElement(PublicError, props));
    expect(retry).not.toHaveBeenCalled();
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Coba lagi' });
    expect(button.type).toBe('button');
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(retry).toHaveBeenCalledOnce();
  });
});
