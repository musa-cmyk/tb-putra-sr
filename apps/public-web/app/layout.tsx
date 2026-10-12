import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import './catalog.css';

export const metadata: Metadata = { title: 'TB Putra SR', robots: { index: false, follow: false } };
export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}
