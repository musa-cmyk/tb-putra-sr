// PHOTO-LAZY-01: a product list asks for many photos and each one takes a database connection.
// Only a few are downloaded at a time, so photos never crowd out sales and other requests.
const LIMIT = 3;
let active = 0;
const waiting: Array<() => void> = [];

/** Runs the task when a slot is free. A photo that left the page while waiting is not fetched. */
export async function inPhotoQueue<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  if (active < LIMIT) active += 1;
  else
    await new Promise<void>((resolve, reject) => {
      const leave = () => {
        waiting.splice(waiting.indexOf(start), 1);
        reject(signal.reason as Error);
      };
      // The finished download hands its slot over, so the number in use does not change here.
      const start = () => {
        signal.removeEventListener('abort', leave);
        resolve();
      };
      waiting.push(start);
      signal.addEventListener('abort', leave, { once: true });
    });
  try {
    return await task();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active -= 1;
  }
}
