import QRCode from 'qrcode';
import { writeFile } from 'node:fs/promises';

const url = 'https://kcc-annual-tree.vercel.app';
const svg = await QRCode.toString(url, {
  type: 'svg',
  errorCorrectionLevel: 'Q',
  margin: 4,
  width: 512,
  // Inverted QR for the dark stage: SVG keeps its four-module transparent quiet zone.
  color: { dark: '#f4ecdeff', light: '#00000000' },
});
const accessible = svg.replace('>', ' role="img" aria-labelledby="qr-title qr-description"><title id="qr-title">편지 쓰기 사이트 QR 코드</title><desc id="qr-description">' + url + '</desc>');
await writeFile(new URL('../public/join-qr.svg', import.meta.url), accessible);
console.log('Generated the public participation URL QR code');
