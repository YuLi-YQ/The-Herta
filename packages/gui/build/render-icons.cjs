/**
 * Render the app icon (R195) from its two masters:
 *   build/icon.png               1024 px, the portrait tile (48 px and up; also
 *                                electron-builder's mac/linux icon)
 *   build/icon-small-master.png   256 px, face and hat brim cut closer (16–32 px)
 * into
 *   resources/herta-icon.png      256 px (window and tray)
 *   build/icon.ico                16–256 px, PNG frames
 * The masters are a character illustration (see assets/ASSET_MANIFEST.md), not
 * the geometric mark this script drew from SVG before R195. Uses Electron's own
 * image scaler, so no extra tooling. Run from packages/gui:
 *   node_modules/electron/dist/electron.exe build/render-icons.cjs [--preview <dir>]
 * With --preview, only writes 256/48/32/24/16 PNGs into <dir>.
 */
const { app, nativeImage } = require("electron");
const { mkdirSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

process.on("uncaughtException", (error) => {
  console.error(error);
  process.exit(1);
});

const BUILD = __dirname;
const GUI = resolve(BUILD, "..");
const preview = process.argv.includes("--preview")
  ? resolve(process.argv[process.argv.indexOf("--preview") + 1])
  : null;

function load(file) {
  const image = nativeImage.createFromPath(join(BUILD, file));
  if (image.isEmpty()) throw new Error(`cannot read ${file}`);
  return image;
}

function frame(size) {
  const master = size <= 32 ? load("icon-small-master.png") : load("icon.png");
  return master.resize({ width: size, height: size, quality: "best" }).toPNG();
}

function ico(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach(({ size, png }, index) => {
    const at = 6 + 16 * index;
    header.writeUInt8(size === 256 ? 0 : size, at);
    header.writeUInt8(size === 256 ? 0 : size, at + 1);
    header.writeUInt8(0, at + 2);
    header.writeUInt8(0, at + 3);
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...frames.map((f) => f.png)]);
}

app.whenReady().then(() => {
  try {
    if (preview) {
      mkdirSync(preview, { recursive: true });
      for (const size of [256, 48, 32, 24, 16])
        writeFileSync(join(preview, `icon-${size}.png`), frame(size));
    } else {
      writeFileSync(join(GUI, "resources", "herta-icon.png"), frame(256));
      const frames = [16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: frame(size) }));
      writeFileSync(join(BUILD, "icon.ico"), ico(frames));
    }
    console.log("icons rendered");
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  } finally {
    app.quit();
  }
});
