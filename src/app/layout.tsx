import type { Metadata, Viewport } from 'next';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/600.css';
import './globals.css';
import { ThemeProvider, THEME_INIT_SCRIPT } from '@/components/ui/ThemeProvider';
import { ToastProvider } from '@/components/ui/Toast';
import { MotionRoot } from '@/components/ui/MotionRoot';
import { ServiceWorkerRegistrar } from '@/components/ui/ServiceWorkerRegistrar';

export const metadata: Metadata = {
  title: {
    default: 'Dentavision — Clinical Teledentistry',
    template: '%s | Dentavision',
  },
  description: 'Dentavision real-time multi-feed clinical dental teleconsultation, live intraoral mentorship, and local-first case documentation',
  manifest: '/manifest.webmanifest',
  applicationName: 'Dentavision',
  appleWebApp: { capable: true, title: 'Dentavision', statusBarStyle: 'black-translucent' },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: 'any' },
      { url: '/brand/dentavision-mark.png', type: 'image/png', sizes: '512x512' },
    ],
    apple: '/brand/dentavision-mark.png',
  },
};

export const viewport: Viewport = {
  themeColor: '#0F766E',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="h-full" suppressHydrationWarning>
      <head>
        {/* Applies route-default or user-selected theme synchronously before first paint (zero FOUC) */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="h-full overflow-hidden bg-canvas text-fg font-sans flex flex-col">
        <a href="#main" className="skip-link">Skip to main content</a>
        <MotionRoot>
          <ThemeProvider>
            <ToastProvider>
              {children}
              <ServiceWorkerRegistrar />
            </ToastProvider>
          </ThemeProvider>
        </MotionRoot>
      </body>
    </html>
  );
}
