import type { Metadata } from 'next';
import localFont from 'next/font/local';
import type { ReactNode } from 'react';
import './globals.css';
import { Splash } from './components/splash';
import { splashSkipScript } from './lib/splash';
import { Providers } from './providers';

// Archivo (SIL OFL 1.1, app/fonts/ARCHIVO-OFL.txt), self-hosted: weight 100–900, width 62–125%.
const archivo = localFont({
  src: './fonts/archivo-latin-wdth-normal.woff2',
  weight: '100 900',
  style: 'normal',
  display: 'swap',
  variable: '--font-archivo',
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
});

export const metadata: Metadata = {
  title: { default: 'TB Putra SR Operations', template: '%s | TB Putra SR' },
  description: 'Secure operational system for TB Putra SR.',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // The skip script and the theme set attributes on <html> before React takes over.
  return (
    <html lang="id" className={archivo.variable} suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: splashSkipScript }} />
        <Providers>
          <Splash />
          {children}
        </Providers>
      </body>
    </html>
  );
}
