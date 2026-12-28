'use client';
import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { badgeText, type AttentionEntry } from '../lib/attention';
import { useLocale } from '../lib/i18n';
import { Icon } from './icons';

// NOTIF-01 (Owner 2026-12-10): a bell in the top bar with what needs attention now. The list comes
// from lib/attention, which also numbers the side menu. No push, WhatsApp or e-mail.
// The numbers survive a page change, so the bell rings only when there is more than last time.
let rung = 0;

export function NotificationBell({
  available,
  entries,
}: {
  available: boolean;
  entries: AttentionEntry[];
}) {
  const { locale } = useLocale();
  const en = locale === 'en-US';
  const id = useId();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const total = entries.reduce((sum, entry) => sum + entry.count, 0);
  const [ring, setRing] = useState(false);
  useEffect(() => {
    if (total > rung) setRing(true);
    rung = total;
  }, [total]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  if (!available) return null;
  const badge = badgeText(total);
  const label = en
    ? total
      ? `Notifications, ${badge} new`
      : 'Notifications, nothing new'
    : total
      ? `Notifikasi, ${badge} baru`
      : 'Notifikasi, tidak ada yang baru';

  return (
    <div className="bell">
      <button
        ref={button}
        type="button"
        className="bell-button"
        data-ring={ring ? 'true' : undefined}
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="bell" size={20} />
        {total ? (
          <span className="bell-badge" aria-hidden="true">
            {badge}
          </span>
        ) : null}
      </button>
      {open ? (
        <div ref={panel} id={id} className="bell-panel" role="region" aria-label={label}>
          <p className="bell-title">{en ? 'Needs attention' : 'Perlu perhatian'}</p>
          {entries.length ? (
            <ul>
              {entries.map((entry) => (
                <li key={entry.key} data-tone={entry.tone}>
                  <Link href={entry.href} onClick={() => setOpen(false)}>
                    <Icon name={entry.icon} size={18} />
                    <span>{entry.text}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="bell-empty">
              {en
                ? 'Nothing needs your attention right now.'
                : 'Belum ada yang perlu ditindaklanjuti.'}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
