// The site's scripts as the browser gets them: site/app.js and everything it imports
// bundled by esbuild into site/dist/ (app.js, plus one chunk per lazily loaded part,
// such as the screens behind sign-in). The sources in site/lib stay plain modules
// (tests import them); index.html loads dist/app.js. CI checks dist is current, so run
// `npm run bundle` after changing anything under site/lib or site/app.js.
// Chunks sit in dist/ itself, one folder below site/ like lib/, so the modules'
// "../vendor/…" and "../py/…" addresses mean the same from either.
import { build } from "esbuild";
import { rmSync } from "node:fs";

rmSync(new URL("../site/dist", import.meta.url), { recursive: true, force: true });
await build({
  entryPoints: [new URL("../site/app.js", import.meta.url).pathname],
  outdir: new URL("../site/dist", import.meta.url).pathname,
  bundle: true,
  splitting: true,
  format: "esm",
  minify: true,
  target: "es2022",
  chunkNames: "[name]-[hash]",
  external: ["../vendor/*"],
  legalComments: "none",
  logLevel: "warning",
});
