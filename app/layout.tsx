import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: '마음을 걸어두는 밤 | 63대 KCC 본부 애뉴얼파티',
  description: '63대 KCC 본부가 함께 채우는 크리스마스 편지 트리. 2026년 12월 19일, 서로에게 남기는 따뜻한 마음.',
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ko"><body>{children}</body></html>;
}
