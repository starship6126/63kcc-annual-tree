import type { Metadata } from 'next';
import './globals.css';

const shareTitle = '63대 KCC 본부 애뉴얼파티';
const shareDescription = '한 해의 고마움을 트리에 남겨주세요.';
const shareImage = {
  url: '/annual-tree-share-v4.jpg',
  width: 1200,
  height: 630,
  type: 'image/jpeg',
  alt: '서울 야경과 금빛 트리, 63대 KCC 본부 애뉴얼파티',
};

export const metadata: Metadata = {
  metadataBase: new URL('https://kcc-annual-tree.vercel.app'),
  title: shareTitle,
  description: shareDescription,
  openGraph: {
    type: 'website',
    locale: 'ko_KR',
    url: '/',
    siteName: shareTitle,
    title: shareTitle,
    description: shareDescription,
    images: [shareImage],
  },
  twitter: {
    card: 'summary_large_image',
    title: shareTitle,
    description: shareDescription,
    images: [shareImage],
  },
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ko"><body>{children}</body></html>;
}
