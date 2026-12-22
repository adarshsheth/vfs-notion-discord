/**
 * Builds the Deep View page into public/, which Cloudflare serves as static files.
 * wrangler runs this before every deploy and `npm run dev` (see wrangler.jsonc).
 */

import { build } from "esbuild";
import { cp, mkdir, rm } from "node:fs/promises";

await rm("public", { recursive: true, force: true });
await mkdir("public/deep", { recursive: true });
await build({
  entryPoints: ["web/deep.ts"],
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2020",
  outfile: "public/deep/app.js",
  logLevel: "warning",
});
await cp("web/index.html", "public/deep/index.html");
// IBM Plex Sans, served from here: an Activity can't load fonts from other sites
await mkdir("public/deep/fonts");
for (const weight of [400, 500, 600]) {
  const file = `ibm-plex-sans-latin-${weight}-normal.woff2`;
  await cp(`node_modules/@fontsource/ibm-plex-sans/files/${file}`, `public/deep/fonts/${file}`);
}
// Discord asks for these links before it verifies the app
await cp("web/legal", "public", { recursive: true });
console.log("Built Deep View into public/");
