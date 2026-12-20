// Makes the PNG app icons from public/icon.svg (phones need PNGs to install the app):
//   icon-192.png, icon-512.png       rounded icon, for the manifest ("any")
//   maskable-512.png                 full-bleed square with the face inside the safe zone (Android adaptive icons)
//   apple-touch-icon.png (180)       square, no transparency (iPhone home screen)
//   android/play-icon-512.png        store listing icon
// Run: node scripts/icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pub = path.join(root, 'public');
const svg = fs.readFileSync(path.join(pub, 'icon.svg'), 'utf8');
// the face without the rounded tile, scaled into the middle 80% (maskable safe zone)
const face = svg.trim().replace(/<rect[^>]*\/>/, '');
const square = (scale) => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="#2fbf84"/>` +
  `<g transform="translate(${256 - 256 * scale} ${256 - 256 * scale}) scale(${scale})">${face.replace(/^<svg[^>]*>|<\/svg>$/g, '')}</g></svg>`);

const out = [
  ['icon-192.png', Buffer.from(svg), 192],
  ['icon-512.png', Buffer.from(svg), 512],
  ['maskable-512.png', square(0.78), 512],
  ['apple-touch-icon.png', square(0.92), 180],
];
for (const [name, src, size] of out) {
  await sharp(src, { density: 300 }).resize(size, size).png().toFile(path.join(pub, name));
  console.log(name, size);
}
fs.mkdirSync(path.join(root, 'android'), { recursive: true });
await sharp(square(0.92), { density: 300 }).resize(512, 512).png().toFile(path.join(root, 'android', 'play-icon-512.png'));
console.log('android/play-icon-512.png 512');
