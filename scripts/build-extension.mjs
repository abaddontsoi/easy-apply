import { Buffer } from "node:buffer";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import tailwindcss from "@tailwindcss/postcss";
import * as esbuild from "esbuild";
import postcss from "postcss";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(root, "dist-extension");

export async function buildExtension() {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(path.join(outDir, "icons"), { recursive: true });

  await Promise.all([
    copyFile(path.join(root, "extension/manifest.json"), path.join(outDir, "manifest.json")),
    copyFile(path.join(root, "extension/sidepanel.html"), path.join(outDir, "sidepanel.html")),
    copyFile(path.join(root, "extension/desk.html"), path.join(outDir, "desk.html")),
    compileStyles(),
    bundleUi(),
    bundleServiceWorker(),
    writeIcons(),
  ]);
}

async function compileStyles() {
  const inputPath = path.join(root, "src/extension/extension.css");
  const source = await readFile(inputPath, "utf8");
  const result = await postcss([tailwindcss()]).process(source, {
    from: inputPath,
    to: path.join(outDir, "extension.css"),
  });
  await writeFile(path.join(outDir, "extension.css"), result.css, "utf8");
}

async function bundleUi() {
  await esbuild.build({
    entryPoints: {
      sidepanel: path.join(root, "src/extension/sidepanel-app.tsx"),
      desk: path.join(root, "src/extension/desk-app.tsx"),
    },
    outdir: outDir,
    entryNames: "[name]",
    chunkNames: "chunks/[name]-[hash]",
    bundle: true,
    splitting: true,
    minify: true,
    format: "esm",
    platform: "browser",
    target: ["chrome120"],
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    loader: {
      ".css": "empty",
    },
    alias: {
      "@": path.join(root, "src"),
      "next/link": path.join(root, "src/extension/navigation-shim.tsx"),
      "next/navigation": path.join(root, "src/extension/navigation-shim.tsx"),
    },
  });
}

async function bundleServiceWorker() {
  await esbuild.build({
    entryPoints: {
      background: path.join(root, "src/extension/background.ts"),
    },
    outdir: outDir,
    entryNames: "[name]",
    bundle: true,
    minify: true,
    format: "esm",
    platform: "browser",
    target: ["chrome120"],
    alias: {
      "@": path.join(root, "src"),
    },
  });
}

async function writeIcons() {
  for (const size of [16, 32, 48, 128]) {
    const png = renderSealPng(size);
    await writeFile(path.join(outDir, `icons/icon-${size}.png`), png);
  }
}

function renderSealPng(size) {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const radius = Math.max(2, Math.round(size * 0.2));
  const pad = Math.max(1, Math.round(size * 0.22));
  const stroke = Math.max(1, Math.round(size * 0.08));

  for (let y = 0; y < size; y += 1) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0;
    for (let x = 0; x < size; x += 1) {
      const idx = rowOffset + 1 + x * 4;
      if (!insideRoundedRect(x, y, size, radius)) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }
      const inBox = x >= pad && x < size - pad && y >= pad && y < size - pad;
      const onFrame =
        inBox &&
        (x < pad + stroke || x >= size - pad - stroke || y < pad + stroke || y >= size - pad - stroke);
      const midY = Math.floor(size * 0.5);
      const flapY = pad + Math.round((x < size / 2 ? x - pad : size - 1 - pad - x) * 0.65);
      const onFlap = inBox && Math.abs(y - flapY) < stroke && y <= midY + stroke;
      const onSealBar =
        inBox && y >= midY + stroke && y < midY + stroke * 2 && x >= pad + stroke * 2 && x < size - pad - stroke * 2;

      if (onFrame || onFlap || onSealBar) {
        raw[idx] = 249;
        raw[idx + 1] = 245;
        raw[idx + 2] = 235;
        raw[idx + 3] = 255;
      } else {
        raw[idx] = 31;
        raw[idx + 1] = 71;
        raw[idx + 2] = 54;
        raw[idx + 3] = 255;
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function insideRoundedRect(x, y, size, radius) {
  const cx = x < radius ? radius - 0.5 : x >= size - radius ? size - radius - 0.5 : x;
  const cy = y < radius ? radius - 0.5 : y >= size - radius ? size - radius - 0.5 : y;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crc]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (entry === fileURLToPath(import.meta.url)) {
  buildExtension().then(
    () => console.error("Built Chrome extension in dist-extension/."),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    },
  );
}
