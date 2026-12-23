'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '../lib/i18n';
import { SPLASH_KEY } from '../lib/splash';
import { useSession } from '../providers';

// SPLASH-01 (Owner request 2026-12-23): the opening screen. Bricks stack into the triangle of the
// store mark, the mark takes their place, and the screen rolls up like the shop's rolling door.
// It is in the server HTML, so it covers the page from the first paint and hides the session check.
const PLAY_MS = 2400;
const CALM_MS = 400;
/** A slow or failed session check must never keep the door closed. */
const MAX_WAIT_MS = 8000;
const DOOR_MS = 700;
const ROWS = 6;

// Bottom row first, left to right: the order in which a wall is built.
const bricks = Array.from({ length: ROWS }, (_, row) =>
  Array.from({ length: ROWS - row }, (_, column) => ({ row, column })),
)
  .flat()
  .map((brick, order) => ({ ...brick, order }));

function seen(): boolean {
  try {
    return sessionStorage.getItem(SPLASH_KEY) !== null;
  } catch {
    return false;
  }
}

export function Splash() {
  const { status } = useSession();
  const { locale } = useLocale();
  const [phase, setPhase] = useState<'closed' | 'opening' | 'gone'>('closed');
  const [played, setPlayed] = useState(false);
  const [late, setLate] = useState(false);
  const open = phase === 'closed' && ((played && status !== 'loading') || late);

  useEffect(() => {
    if (seen()) {
      const timer = setTimeout(() => setPhase('gone'), 0);
      return () => clearTimeout(timer);
    }
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    // The animation started with the first paint, before this code was loaded.
    const painted = performance.getEntriesByName?.('first-contentful-paint')[0]?.startTime;
    const elapsed = painted === undefined ? 0 : performance.now() - painted;
    const play = setTimeout(
      () => setPlayed(true),
      Math.max(0, (calm ? CALM_MS : PLAY_MS) - elapsed),
    );
    const limit = setTimeout(() => setLate(true), MAX_WAIT_MS);
    // A cashier in a hurry: any key or tap opens the door at once.
    const skip = () => setLate(true);
    window.addEventListener('keydown', skip, { once: true });
    window.addEventListener('pointerdown', skip, { once: true });
    return () => {
      clearTimeout(play);
      clearTimeout(limit);
      window.removeEventListener('keydown', skip);
      window.removeEventListener('pointerdown', skip);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    try {
      sessionStorage.setItem(SPLASH_KEY, '1');
    } catch {
      /* Without storage the opening simply plays again next time. */
    }
    const start = setTimeout(() => setPhase('opening'), 0);
    return () => clearTimeout(start);
  }, [open]);

  useEffect(() => {
    if (phase !== 'opening') return;
    const end = setTimeout(() => setPhase('gone'), DOOR_MS);
    return () => clearTimeout(end);
  }, [phase]);

  if (phase === 'gone') return null;
  return (
    <div className="splash" data-phase={phase} data-testid="splash">
      <div className="splash-stage" aria-hidden="true">
        <div className="splash-mark">
          {bricks.map(({ row, column, order }) => (
            <span
              key={order}
              className="splash-brick"
              style={{
                left: `${((column + row / 2) / ROWS) * 100}%`,
                bottom: `${(row / ROWS) * 100}%`,
                // Each brick falls in turn; all leave together when the mark arrives.
                animationDelay: `${100 + order * 45}ms, 1400ms`,
              }}
            />
          ))}
          <img src="/brand/mark-putra-sr.png" alt="" width="512" height="450" />
        </div>
        <p className="splash-name">
          <span>TB Putra</span> <span>Sumber Rejeki</span>
        </p>
      </div>
      <p className="splash-wait" role="status">
        {locale === 'en-US' ? 'Opening the store…' : 'Menyiapkan toko…'}
      </p>
    </div>
  );
}
