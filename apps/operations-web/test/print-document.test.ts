// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { printDocument } from '../app/lib/print-document';

const page = () =>
  [...document.head.querySelectorAll('style')].map((s) => s.textContent ?? '').join('');
function paper(complete: boolean) {
  const root = document.createElement('div');
  const image = document.createElement('img');
  Object.defineProperty(image, 'complete', { value: complete });
  root.append(image);
  // 378 px = 100 mm of receipt.
  root.getBoundingClientRect = () => ({ height: 378 }) as DOMRect;
  document.body.append(root);
  return { root, image };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 40));

describe('PRINT-02 print one paper element', () => {
  const print = vi.fn();
  beforeEach(() => {
    print.mockReset();
    window.print = print;
  });
  afterEach(() => {
    vi.useRealTimers();
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  it('waits for the logo before the dialog opens', async () => {
    const { root, image } = paper(false);
    const done = printDocument(() => root);
    await flush();
    expect(print).not.toHaveBeenCalled();
    image.dispatchEvent(new Event('load'));
    await done;
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('a missing logo never stops the receipt', async () => {
    const { root, image } = paper(false);
    const done = printDocument(() => root);
    await flush();
    image.dispatchEvent(new Event('error'));
    await done;
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('gives up waiting after a few seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame'] });
    const { root } = paper(false);
    const done = printDocument(() => root);
    await vi.advanceTimersByTimeAsync(3100);
    await done;
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('roll paper gets the height of the receipt, removed again after printing', async () => {
    const { root } = paper(true);
    await printDocument(() => root, { rollWidthMm: 80 });
    expect(page()).toBe('@page{size:80mm 103mm;margin:0}');
    window.dispatchEvent(new Event('afterprint'));
    expect(page()).toBe('');
  });
});
