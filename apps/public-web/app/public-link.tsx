'use client';

import Link, { useLinkStatus } from 'next/link';
import type { ComponentProps } from 'react';

function LinkProgress() {
  const { pending } = useLinkStatus();
  return (
    <span className="public-link-status" role="status">
      {pending ? (
        <>
          <span aria-hidden="true">…</span>
          <span className="sr-only">Memuat halaman</span>
        </>
      ) : null}
    </span>
  );
}

export default function PublicLink({ children, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link {...props}>
      {children}
      <LinkProgress />
    </Link>
  );
}
