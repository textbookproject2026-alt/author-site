// The site as deployed: index.html loads the esbuild bundle (site/dist, npm run bundle).
// Signed out, the sign-in check starts from the first script and only the signed-out
// part loads; signed in, the screens arrive in their own chunk and work as the sources do.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";
import { createStub } from "./stub.mjs";

let server, browser;
before(async () => {
  server = await startServer({ bundle: true });
  browser = await chromium.launch({ headless: true, ...(process.env.PW_CHROMIUM_CHANNEL ? { channel: process.env.PW_CHROMIUM_CHANNEL } : {}) });
});
after(async () => {
  await browser?.close();
  server?.close();
});

test("the bundle: sign-in from app.js and its shared chunks, then the books screen from the screens chunk, no errors", async () => {
  const context = await browser.newContext();
  const stub = createStub({ siteOrigin: server.origin });
  await stub.install(context);
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && problems.push(m.text()));
  const scripts = [];
  page.on("request", (r) => r.resourceType() === "script" && new URL(r.url()).origin === server.origin && scripts.push(new URL(r.url()).pathname));
  await page.goto(`${server.origin}/`);
  await page.locator("#signin-email").waitFor();
  const own = scripts.filter((p) => p.startsWith("/dist/"));
  assert.ok(own.length <= 3, own.join(", ")); // app.js and the chunks it shares with the screens, fetched side by side
  assert.ok(!scripts.some((p) => p.startsWith("/lib/")), "no source modules");
  assert.ok(!own.some((p) => /screens-/.test(p)), "the screens wait for sign-in");
  await page.goto(`${server.origin}/#/link/${"L".repeat(43)}`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Your books" }).waitFor();
  assert.ok(scripts.some((p) => /^\/dist\/screens-/.test(p)));
  assert.deepEqual(problems, []);
  await context.close();
});
