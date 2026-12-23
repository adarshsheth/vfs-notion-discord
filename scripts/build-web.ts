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
// Each "## " heading becomes a tab, and the "### " headings inside it become that tab's side menu.
const slug = (title: string) =>
  title.toLowerCase().replace(/<[^>]+>|&[^;]+;/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const html = (await marked.parse(await readFile("docs/howto.md", "utf8")))
  .replace(/<!--.*?-->\s*/gs, "")
  // GitHub's alert syntax, so the guide reads properly there too
  .replace(/<blockquote>\s*<p>\[!(CAUTION|NOTE)\]\s*/g, (_, kind: string) => `<blockquote class="${kind.toLowerCase()}"><p>`)
  .replaceAll("<table>", '<div class="table"><table>')
  .replaceAll("</table>", "</table></div>")
  .replaceAll('src="howto/', 'src="/howto/'); // next to the guide in docs/, and in public/
const [intro, ...parts] = html.split(/(?=<h2>)/);
const tabs: string[] = [];
const panels = parts.map((part) => {
  const title = part.match(/<h2>(.*?)<\/h2>/)![1];
  const id = slug(title);
  const menu: string[] = [];
  const body = part.replace(/<h2>.*?<\/h2>/, `<h2>${title}</h2>`).replace(/<h3>(.*?)<\/h3>/g, (_, heading: string) => {
    // "1. Open your board" is a step, and its number goes in a circle
    const step = heading.match(/^(\d+)\. (.*)/);
    const label = step ? `<span class="num">${step[1]}</span><span>${step[2]}</span>` : heading;
    const kind = step ? ' class="step"' : "";
    menu.push(`<a href="#${slug(heading)}"${kind}>${label}</a>`);
    return `<h3 id="${slug(heading)}"${kind}>${label}</h3>`;
  });
  tabs.push(`<a role="tab" id="tab-${id}" href="#${id}" aria-controls="${id}">${title}</a>`);
  return `<section role="tabpanel" id="${id}" aria-labelledby="tab-${id}"><nav aria-label="${title}">${menu.join("\n")}</nav><div>${body}</div></section>`;
});
const page = (await readFile("web/howto.html", "utf8"))
  .replace("<!--INTRO-->", () => intro)
  .replace("<!--TABS-->", () => tabs.join("\n"))
  .replace("<!--PANELS-->", () => panels.join("\n"));
await cp("docs/howto", "public/howto", { recursive: true });
await writeFile("public/howto/index.html", page);
console.log("Built Deep View and the guide into public/");
