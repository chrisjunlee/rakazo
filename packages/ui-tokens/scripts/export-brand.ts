import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = new URL("../../../", import.meta.url);
const path = (name: string) => fileURLToPath(new URL(name, root));
const source = path("packages/ui-tokens/assets/app-icons/hyrax.png");

const mask = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" rx="200" fill="white"/></svg>',
);
async function roundedCorners(input: Buffer) {
  return sharp(input)
    .composite([{ input: mask, blend: "dest-in" }])
    .png()
    .toBuffer();
}
const square = await sharp(source)
  .resize(1024, 1024, { kernel: sharp.kernel.lanczos3 })
  .png()
  .toBuffer();
const rounded = await roundedCorners(square);
const crispSquare = await sharp(source)
  .resize(1024, 1024, { kernel: sharp.kernel.lanczos3 })
  .sharpen({ sigma: 0.65, m1: 0.5, m2: 1.5 })
  .png()
  .toBuffer();
const crispRounded = await roundedCorners(crispSquare);

// Keep the Icon Composer source PNG in sync with the primary hyrax artwork.
await writeFile(path("packages/ui-tokens/assets/Rakazo.icon/Assets/hyrax.png"), square);

// Pre-Tahoe macOS Dock shape: rounded plate inset inside a 1024px canvas with soft drop shadow.
const MAC_SIZE = 1024;
const MAC_PLATE = 824;
const MAC_INSET = (MAC_SIZE - MAC_PLATE) / 2;
const macPlateMask = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${MAC_PLATE}" height="${MAC_PLATE}"><rect width="${MAC_PLATE}" height="${MAC_PLATE}" rx="184" fill="white"/></svg>`,
);
const macShadow = await sharp(
  Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${MAC_SIZE}" height="${MAC_SIZE}"><rect x="${MAC_INSET}" y="${MAC_INSET + 12}" width="${MAC_PLATE}" height="${MAC_PLATE}" rx="184" fill="black" fill-opacity="0.45"/></svg>`,
  ),
)
  .blur(16)
  .png()
  .toBuffer();
const macPlate = await sharp(square)
  .resize(MAC_PLATE, MAC_PLATE)
  .composite([{ input: macPlateMask, blend: "dest-in" }])
  .png()
  .toBuffer();
const macDock = await sharp(macShadow)
  .composite([{ input: macPlate, top: MAC_INSET, left: MAC_INSET }])
  .png()
  .toBuffer();

async function png(input: Buffer, name: string, size: number) {
  await sharp(input).resize(size, size).png().toFile(path(name));
}

// PNG frames in ICO are supported by modern Windows and browser favicon loaders.
async function ico(input: Buffer, name: string, sizes: number[]) {
  const frames = await Promise.all(sizes.map((size) => sharp(input).resize(size).png().toBuffer()));
  const header = Buffer.alloc(6 + frames.length * 16);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach((frame, index) => {
    const entry = 6 + index * 16;
    const size = sizes[index] ?? 0;
    header[entry] = header[entry + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, entry + 4);
    header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(frame.length, entry + 8);
    header.writeUInt32LE(offset, entry + 12);
    offset += frame.length;
  });
  await writeFile(path(name), Buffer.concat([header, ...frames]));
}

for (const app of ["web"]) {
  const publicDir = `apps/${app}/public`;
  await png(rounded, `${publicDir}/favicon-16x16.png`, 16);
  await png(rounded, `${publicDir}/favicon-32x32.png`, 32);
  await png(rounded, `${publicDir}/favicon.png`, 128);
  await png(square, `${publicDir}/apple-touch-icon.png`, 180);
  await png(square, `${publicDir}/icon-192.png`, 192);
  await png(square, `${publicDir}/icon-512.png`, 512);
  await ico(rounded, `${publicDir}/favicon.ico`, [16, 32, 48]);
}
await png(rounded, "apps/mobile/assets/favicon.png", 128);
await png(square, "apps/mobile/assets/icon.png", 1024);
await png(square, "apps/mobile/assets/adaptive-icon.png", 1024);
await png(square, "apps/mobile/assets/app-mark.png", 192);
await png(square, "apps/mobile/ios-widgets/Assets.xcassets/AppMark.imageset/app-mark.png", 180);
await png(square, "apps/desktop/assets/icon.png", 1024);
await writeFile(path("apps/desktop/assets/icon-macos.png"), macDock);
await ico(rounded, "apps/desktop/assets/icon.ico", [16, 32, 48, 64, 128, 256]);

// Centered rounded hyrax mark on a transparent 1024px splash canvas (Android 12+ safe area).
await sharp(crispRounded)
  .resize(620, 620, { kernel: sharp.kernel.lanczos3 })
  .extend({ top: 202, bottom: 202, left: 202, right: 202, background: "transparent" })
  .png()
  .toFile(path("apps/mobile/assets/splash-icon.png"));

// Full-bleed rounded hyrax mark for iOS splash so expo-splash-screen imageWidth equals visible width.
await writeFile(path("apps/mobile/assets/splash-icon-ios.png"), crispRounded);

// Android monochrome / notification silhouette: rounded rock-hyrax head with ears,
// transparent eyes, and transparent nose cutout for themed launchers.
const hyraxSilhouetteSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <mask id="cut">
      <rect width="1024" height="1024" fill="black"/>
      <circle cx="240" cy="280" r="118" fill="white"/>
      <circle cx="784" cy="280" r="118" fill="white"/>
      <ellipse cx="512" cy="548" rx="356" ry="310" fill="white"/>
      <path d="M206 640 C166 790, 178 920, 214 988 L810 988 C846 920, 858 790, 818 640 Z" fill="white"/>
      <circle cx="244" cy="284" r="56" fill="black"/>
      <circle cx="780" cy="284" r="56" fill="black"/>
      <circle cx="386" cy="492" r="58" fill="black"/>
      <circle cx="638" cy="492" r="58" fill="black"/>
      <ellipse cx="512" cy="602" rx="64" ry="42" fill="black"/>
      <path d="M440 676 Q476 706 512 674 Q548 706 584 676" fill="none" stroke="black" stroke-width="18" stroke-linecap="round"/>
    </mask>
  </defs>
  <rect width="1024" height="1024" fill="white" mask="url(#cut)"/>
</svg>`);
const monochrome = await sharp(hyraxSilhouetteSvg).png().toBuffer();
await writeFile(path("apps/mobile/assets/monochrome-icon.png"), monochrome);

// Android notification icons must be white alpha silhouettes, with transparent eyes/nose.
const silhouette = await sharp(monochrome)
  .resize(72, 72)
  .extractChannel("alpha")
  .toBuffer();
await sharp({ create: { width: 72, height: 72, channels: 3, background: "white" } })
  .joinChannel(silhouette)
  .png()
  .toFile(path("apps/mobile/assets/notification-icon.png"));

// macOS menu-bar template icons must be pure black + alpha so the OS tints them automatically.
for (const [size, name] of [
  [18, "apps/desktop/assets/app-icons/QuickAskTemplate.png"],
  [36, "apps/desktop/assets/app-icons/QuickAskTemplate@2x.png"],
] as const) {
  const alpha = await sharp(monochrome).resize(size, size).extractChannel("alpha").toBuffer();
  await sharp({ create: { width: size, height: size, channels: 3, background: "black" } })
    .joinChannel(alpha)
    .png()
    .toFile(path(name));
}
