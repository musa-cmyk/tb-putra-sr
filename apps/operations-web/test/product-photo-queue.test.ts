import { describe, expect, it } from 'vitest';
import { inPhotoQueue } from '../app/components/product-photo-queue';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
function setup() {
  const started: number[] = [];
  const finish: Record<number, (fail?: boolean) => void> = {};
  const add = (id: number, signal = new AbortController().signal) =>
    inPhotoQueue(
      () =>
        new Promise<number>((resolve, reject) => {
          started.push(id);
          finish[id] = (fail) => (fail ? reject(new Error('failed')) : resolve(id));
        }),
      signal,
    ).catch(() => -id);
  return { started, finish, add };
}

describe('PHOTO-LAZY-01 photo queue', () => {
  it('downloads three at a time, in order, also after a failure', async () => {
    const { started, finish, add } = setup();
    const all = [1, 2, 3, 4, 5].map((id) => add(id));
    await tick();
    expect(started).toEqual([1, 2, 3]);
    finish[2]!(true);
    await tick();
    expect(started).toEqual([1, 2, 3, 4]);
    [1, 3, 4].forEach((id) => finish[id]!());
    await tick();
    finish[5]!();
    expect(await Promise.all(all)).toEqual([1, -2, 3, 4, 5]);
  });

  it('skips a photo that left the page while waiting and frees every slot', async () => {
    const { started, finish, add } = setup();
    const gone = new AbortController();
    const all = [add(1), add(2), add(3), add(4, gone.signal), add(5)];
    await tick();
    gone.abort();
    finish[1]!();
    await tick();
    expect(started).toEqual([1, 2, 3, 5]);
    [2, 3, 5].forEach((id) => finish[id]!());
    expect(await Promise.all(all)).toEqual([1, 2, 3, -4, 5]);
    const again = [6, 7, 8, 9].map((id) => add(id));
    await tick();
    expect(started.slice(4)).toEqual([6, 7, 8]);
    [6, 7, 8].forEach((id) => finish[id]!());
    await tick();
    finish[9]!();
    await Promise.all(again);
  });
});
