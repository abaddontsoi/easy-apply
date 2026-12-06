import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fontDir = path.join(root, "node_modules", "next", "dist", "compiled", "@next", "font", "dist", "google");
const finderPath = path.join(fontDir, "find-font-files-in-css.js");
const loaderPath = path.join(fontDir, "loader.js");

const finderSource = `"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.findFontFilesInCss = findFontFilesInCss;
// Patched by scripts/patch-next-font.mjs. Next 15.5.29 crashes when Google
// Fonts returns an extensionless /l/font?kit= URL. Next 16.4.3 resolves the
// type from the CSS format() hint instead.
const formatToExtension = new Map([
    ["woff", "woff"],
    ["woff2", "woff2"],
    ["truetype", "ttf"],
    ["opentype", "otf"],
    ["embedded-opentype", "eot"],
]);
function findFontFilesInCss(css, subsetsToPreload) {
    const fontFiles = [];
    let currentSubset = "";
    for (const line of css.split("\\n")) {
        const newSubset = /\\/\\* (.+?) \\*\\//.exec(line)?.[1];
        if (newSubset) {
            currentSubset = newSubset;
        }
        else {
            const googleFontFileUrl = /src: url\\((.+?)\\)/.exec(line)?.[1];
            if (googleFontFileUrl &&
                !fontFiles.some((foundFile) => foundFile.googleFontFileUrl === googleFontFileUrl)) {
                const pathname = googleFontFileUrl.split(/[?#]/, 1)[0];
                const format = /format\\(['"](.+?)['"]\\)/.exec(line)?.[1];
                const ext = /\\.(woff|woff2|eot|ttf|otf)$/.exec(pathname)?.[1] ??
                    formatToExtension.get(format ?? "") ??
                    "woff2";
                fontFiles.push({
                    googleFontFileUrl,
                    preloadFontFile: !!subsetsToPreload?.includes(currentSubset),
                    ext,
                });
            }
        }
    }
    return fontFiles;
}
`;

const originalDestructure = "async ({ googleFontFileUrl, preloadFontFile }) => {";
const patchedDestructure = "async ({ googleFontFileUrl, preloadFontFile, ext }) => {";
const originalExt = "            const ext = /\\.(woff|woff2|eot|ttf|otf)$/.exec(googleFontFileUrl)[1];\n";
const debugExt = `            const extMatch = /\\.(woff|woff2|eot|ttf|otf)$/.exec(googleFontFileUrl);
            if (!extMatch) {
                console.error("BAD_FONT_URL", JSON.stringify(googleFontFileUrl));
            }
            const ext = extMatch[1];
`;

export function patchNextFont() {
  const finder = fs.readFileSync(finderPath, "utf8");
  if (!finder.includes("formatToExtension")) {
    if (!finder.includes("exports.findFontFilesInCss = findFontFilesInCss")) {
      throw new Error("Next.js font CSS parser moved; the Google font URL patch no longer applies.");
    }
    fs.writeFileSync(finderPath, finderSource);
  }

  let loader = fs.readFileSync(loaderPath, "utf8");
  if (loader.includes(originalDestructure)) {
    loader = loader.replace(originalDestructure, patchedDestructure);
  }
  if (!loader.includes(patchedDestructure)) {
    throw new Error("Next.js font loader moved; the Google font URL patch no longer applies.");
  }
  loader = loader.replace(originalExt, "").replace(debugExt, "");
  if (loader.includes(".exec(googleFontFileUrl)")) {
    throw new Error("Next.js font loader still reads the file extension from the URL.");
  }
  fs.writeFileSync(loaderPath, loader);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchNextFont();
}
