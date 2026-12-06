import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { patchNextFont } from "./patch-next-font.mjs";

const require = createRequire(import.meta.url);

describe("next font URL patch", () => {
  it("keeps a normal woff2 URL and accepts an extensionless Google font URL", () => {
    patchNextFont();
    const { findFontFilesInCss } = require("next/dist/compiled/@next/font/dist/google/find-font-files-in-css.js");
    const css = [
      "/* latin */",
      "src: url(https://fonts.gstatic.com/s/inter/v20/font.woff2) format('woff2');",
      "src: url(https://fonts.gstatic.com/l/font?kit=abc&skey=def&v=v20) format('woff2');",
    ].join("\n");
    assert.deepEqual(findFontFilesInCss(css, ["latin"]), [
      {
        googleFontFileUrl: "https://fonts.gstatic.com/s/inter/v20/font.woff2",
        preloadFontFile: true,
        ext: "woff2",
      },
      {
        googleFontFileUrl: "https://fonts.gstatic.com/l/font?kit=abc&skey=def&v=v20",
        preloadFontFile: true,
        ext: "woff2",
      },
    ]);
  });
});
