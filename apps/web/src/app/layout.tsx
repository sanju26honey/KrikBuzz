import type { Metadata, Viewport } from 'next';
import { ThemeProvider } from 'next-themes';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'KrikBuzz Live', template: '%s | KrikBuzz Live' },
  description: 'Live ball-by-ball cricket from the KrikBuzz league.',
  icons: { icon: '/icons/icon-192.png', apple: '/icons/apple-touch-icon.png' },
  // iOS allows alerts only from the Home Screen app.
  appleWebApp: { capable: true, title: 'KrikBuzz' },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // The keyboard shrinks the page on Android, so the chat box stays above it.
  interactiveWidget: 'resizes-content',
  themeColor: '#12406b',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>
        <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
