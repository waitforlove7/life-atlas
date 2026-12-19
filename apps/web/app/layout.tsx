import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'Life Atlas: Your Personal World Atlas',
  description: 'Record where you have been, lived, worked, studied, and want to explore.',
  icons: {
    icon: '/atlas-icon.svg',
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
