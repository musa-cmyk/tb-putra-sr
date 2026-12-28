import type { Metadata } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import './catalog.css';

// Archivo (SIL OFL 1.1, app/fonts/ARCHIVO-OFL.txt), self-hosted: the letters of the store app.
const archivo = localFont({
  src: './fonts/archivo-latin-wdth-normal.woff2',
  weight: '100 900',
  display: 'swap',
  variable: '--font-archivo',
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
});

export const metadata: Metadata = { title: 'TB Putra SR', robots: { index: false, follow: false } };
export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="id" className={archivo.variable}>
      <body>{children}</body>
    </html>
  );
}
