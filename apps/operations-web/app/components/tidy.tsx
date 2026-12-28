'use client';

import { HEADER_ACTIONS_ID, HEADER_HELP_ID, Hint } from '@tbpsr/ui';
import type { Route } from 'next';
import Link, { type LinkProps } from 'next/link';
import {
  useEffect,
  useLayoutEffect,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './icons';

// UI-TIDY-01 (Owner 2026-12-28): the shared pieces that keep every page alike. Buttons that repeat
// on each page are icons with a small bubble, page tools sit in the page header, and long forms
// fold away until they are needed.

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

function useSlot(id: string) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useIsomorphicLayoutEffect(() => setSlot(document.getElementById(id)), [id]);
  return slot;
}

/** The explanation of a page, behind the "?" next to its title. */
export function PageHelp({ children }: { children: string }) {
  const slot = useSlot(HEADER_HELP_ID);
  return slot ? createPortal(<Hint>{children}</Hint>, slot) : <Hint>{children}</Hint>;
}

/** Puts buttons in the page header from anywhere inside the page; inline when there is no header. */
export function HeaderActions({ children }: { children: ReactNode }) {
  const slot = useSlot(HEADER_ACTIONS_ID);
  return slot ? (
    createPortal(children, slot)
  ) : (
    <div className="page-actions page-actions-inline">{children}</div>
  );
}

type Tone = 'plain' | 'primary' | 'danger';
const toneClass = (tone: Tone) =>
  tone === 'primary' ? 'icon-button' : `icon-button secondary${tone === 'danger' ? ' warn' : ''}`;

/** A button shown as an icon. Its name is what screen readers say and what the bubble shows. */
export function IconButton({
  icon,
  label,
  tone = 'plain',
  ...props
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'className' | 'aria-label'> & {
  icon: IconName;
  label: string;
  tone?: Tone;
}) {
  return (
    <button
      type="button"
      {...props}
      className={toneClass(tone)}
      aria-label={label}
      data-tip={label}
    >
      <Icon name={icon} size={18} />
    </button>
  );
}

export function IconLink({
  icon,
  label,
  href,
  tone = 'plain',
  prefetch,
}: {
  icon: IconName;
  label: string;
  href: LinkProps<Route>['href'];
  tone?: Tone;
  prefetch?: boolean;
}) {
  return (
    <Link
      href={href}
      className={toneClass(tone)}
      aria-label={label}
      data-tip={label}
      {...(prefetch === undefined ? {} : { prefetch })}
    >
      <Icon name={icon} size={18} />
    </Link>
  );
}

/** Search and clear, side by side at the end of a filter row. */
export function FilterButtons({
  apply,
  clear,
  onClear,
  disabled,
}: {
  apply: string;
  clear?: string;
  onClear?: () => void;
  disabled?: boolean | undefined;
}) {
  return (
    <div className="filter-actions">
      <IconButton type="submit" icon="search" tone="primary" label={apply} disabled={disabled} />
      {clear && onClear ? (
        <IconButton icon="close" label={clear} onClick={onClear} disabled={disabled} />
      ) : null}
    </div>
  );
}

/** A form that stays folded until somebody needs it. */
export function Fold({
  title,
  open = false,
  children,
}: {
  title: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="card fold" open={open}>
      <summary>
        <Icon name="plus" size={18} />
        <h2>{title}</h2>
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

const longNumber = /^([A-Z]{2,4}-)(?:\d{14}-)?([0-9A-F]{8})[0-9A-F-]*$/i;

/** A technical ID in a table: its start is enough to compare, the rest is in the bubble. */
export function ShortId({ value }: { value: string }) {
  return value.length > 12 ? (
    <span className="mono" data-tip={value}>
      {value.slice(0, 8)}…
    </span>
  ) : (
    <span className="mono">{value}</span>
  );
}

/** Stock numbers are long random codes: show the start, keep the whole number in the bubble. */
export function shortNumber(value: string) {
  const found = value.length > 20 ? longNumber.exec(value) : null;
  return found ? `${found[1]!}${found[2]!}` : value;
}
export function DocumentNumber({ value }: { value: string }) {
  const short = shortNumber(value);
  return short === value ? <>{value}</> : <span data-tip={value}>{short}</span>;
}

/**
 * What the bubble says for the thing under the pointer: its own `data-tip`, or the `.tip-text`
 * that belongs to a field or follows a heading (kept in the page for screen readers).
 */
function tipFor(node: EventTarget | null): { anchor: Element; text: string } | null {
  if (!(node instanceof Element)) return null;
  const own = node.closest('[data-tip]');
  if (own) return { anchor: own, text: own.getAttribute('data-tip') ?? '' };
  const anchor = node.closest('.field, h2, h3, h4, label, legend');
  if (!anchor) return null;
  const note = anchor.matches('.field')
    ? anchor.querySelector('.tip-text')
    : anchor.nextElementSibling?.matches('.tip-text')
      ? anchor.nextElementSibling
      : null;
  return note ? { anchor, text: note.textContent ?? '' } : null;
}

/**
 * One bubble for the whole app. Any element with `data-tip` shows it on hover, on focus and on tap;
 * Escape, scrolling or leaving hides it. It is decoration for sighted people: the same text is
 * already the accessible name of the element.
 */
export function Tips() {
  const [tip, setTip] = useState<{
    text: string;
    x: number;
    y: number;
    place: 'below' | 'above' | 'right';
  } | null>(null);
  useEffect(() => {
    let shown: Element | null = null;
    const hide = () => {
      shown = null;
      setTip(null);
    };
    const show = (event: Event) => {
      const found = tipFor(event.target);
      if (!found?.text) return hide();
      const { anchor: target, text } = found;
      if (target === shown) return;
      shown = target;
      const box = target.getBoundingClientRect();
      const half = Math.min(150, window.innerWidth / 2 - 8);
      if (target.getAttribute('data-tip-side') === 'right' && box.right + 300 < window.innerWidth)
        return setTip({ text, place: 'right', x: box.right + 10, y: box.top + box.height / 2 });
      const above = box.bottom + 110 > window.innerHeight;
      setTip({
        text,
        place: above ? 'above' : 'below',
        x: Math.min(Math.max(box.left + box.width / 2, half + 8), window.innerWidth - half - 8),
        y: above ? box.top - 8 : box.bottom + 8,
      });
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') hide();
    };
    document.addEventListener('pointerover', show);
    document.addEventListener('focusin', show);
    document.addEventListener('focusout', hide);
    document.addEventListener('keydown', key);
    document.addEventListener('input', hide);
    window.addEventListener('scroll', hide, true);
    return () => {
      document.removeEventListener('pointerover', show);
      document.removeEventListener('focusin', show);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('keydown', key);
      document.removeEventListener('input', hide);
      window.removeEventListener('scroll', hide, true);
    };
  }, []);
  return tip ? (
    <span
      className={`tip-bubble tip-${tip.place}`}
      style={{ left: tip.x, top: tip.y }}
      aria-hidden="true"
    >
      {tip.text}
    </span>
  ) : null;
}
