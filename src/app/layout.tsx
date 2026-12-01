import type { Metadata, Viewport } from 'next';
import './globals.css';
import { ThemeProvider, THEME_INIT_SCRIPT } from '@/components/ui/ThemeProvider';
import { ToastProvider } from '@/components/ui/Toast';
import { ServiceWorkerRegistrar } from '@/components/ui/ServiceWorkerRegistrar';

export const metadata: Metadata = {
  title: 'Teledentistry Clinical Mentorship Platform',
  description: 'Real-time multi-feed remote clinical teledentistry and surgical mentorship platform',
  manifest: '/manifest.webmanifest',
  applicationName: 'Teledentistry',
  appleWebApp: { capable: true, title: 'Teledentistry', statusBarStyle: 'black-translucent' },
  icons: { icon: '/icons/icon.svg', apple: '/icons/icon.svg' },
};

export const viewport: Viewport = {
  themeColor: '#020617',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark h-full" data-theme="surgical-dark" suppressHydrationWarning>
      <head>
        {/* Applies stored theme before first paint (no flash) */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="h-full overflow-hidden bg-slate-950 text-slate-100 flex flex-col">
        <a href="#main" className="skip-link">Skip to main content</a>
        <ThemeProvider>
          <ToastProvider>
            {children}
            <ServiceWorkerRegistrar />
          </ToastProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
