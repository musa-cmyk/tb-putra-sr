// PRINT-02 (Owner 2026-12-23): the first print of a receipt came out without the logo, because the
// dialog opened before the picture had arrived. Printing now waits for every picture in the paper
// (at most a few seconds: a missing logo must never stop a receipt).
const IMAGE_WAIT_MS = 3000;
const PX_PER_MM = 96 / 25.4;

function imageReady(image: HTMLImageElement): Promise<void> {
  if (image.complete) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      image.removeEventListener('load', done);
      image.removeEventListener('error', done);
      resolve();
    };
    const timer = setTimeout(done, IMAGE_WAIT_MS);
    image.addEventListener('load', done);
    image.addEventListener('error', done);
  });
}

/**
 * Opens the print dialog for one paper element once it is painted and its pictures are loaded.
 * `rollWidthMm` is for roll paper: the page gets exactly the height of the paper, so the printer
 * does not feed blank paper and nothing is cut into a second page.
 */
export async function printDocument(
  find: () => HTMLElement | null,
  { rollWidthMm }: { rollWidthMm?: number } = {},
): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const paper = find();
  if (paper) await Promise.all([...paper.querySelectorAll('img')].map(imageReady));
  if (paper && rollWidthMm) {
    const heightMm = Math.ceil(paper.getBoundingClientRect().height / PX_PER_MM) + 2;
    const style = document.createElement('style');
    style.textContent = `@page{size:${rollWidthMm}mm ${Math.max(heightMm, rollWidthMm + 1)}mm;margin:0}`;
    document.head.append(style);
    window.addEventListener('afterprint', () => style.remove(), { once: true });
  }
  window.print();
}
