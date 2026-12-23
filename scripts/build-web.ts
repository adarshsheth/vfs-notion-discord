/**
 * Builds the Deep View page and the how-to guide into public/, which Cloudflare serves as static files.
 * wrangler runs this before every deploy and `npm run dev` (see wrangler.jsonc).
 */

import { build } from "esbuild";
import { marked } from "marked";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";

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
// The guide /howto links to. The repo is private, so members can't read docs/howto.md on GitHub.
const sections: string[] = [];
const guide = (await marked.parse(await readFile("docs/howto.md", "utf8")))
  .replace(/<h2>(.*?)<\/h2>/g, (_, title: string) => {
    const id = title.toLowerCase().replace(/&[^;]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    sections.push(`<a href="#${id}">${title}</a>`);
    return `<h2 id="${id}">${title}</h2>`;
  })
  .replaceAll("<table>", '<div class="table"><table>')
  .replaceAll("</table>", "</table></div>")
  .replaceAll('src="howto/', 'src="/howto/'); // next to the guide in docs/, and in public/
const page = (await readFile("web/howto.html", "utf8"))
  .replace("<!--NAV-->", () => sections.join("\n"))
  .replace("<!--GUIDE-->", () => guide);
await cp("docs/howto", "public/howto", { recursive: true });
await writeFile("public/howto/index.html", page);
console.log("Built Deep View and the guide into public/");
