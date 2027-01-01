'use client';

import { usePathname } from 'next/navigation';
import Link from './public-link';

export default function SiteNav({ items }: { items: Array<{ label: string; href: string }> }) {
  const path = usePathname();
  return (
    <nav aria-label="Navigasi utama">
      {items.map(({ label, href }) => (
        <Link
          href={href as '/'}
          key={href}
          aria-current={
            path === href
              ? 'page'
              : href !== '/' && path.startsWith(`${href}/`)
                ? 'true'
                : undefined
          }
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
