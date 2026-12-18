// The author site in headless Chromium, against stubbed endpoints (test/stub.mjs):
// the page as served by Cloudflare (site/, with site/_headers' Content-Security-Policy
// applied by a local server), clicked through the way an author would.
//
//   npm test                                  Chromium from `npx playwright-core install chromium`
//   PW_CHROMIUM_CHANNEL=chrome npm test       the installed Chrome instead
//
// Any console error, uncaught exception or CSP violation fails the test it happens in.

import { test, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { startServer } from "./server.mjs";
import { createStub, importDone, BOOK, CHOICES, API, HEAD, MOVED, SENT, LIVE, CH1_DRAFTS, ROCKS, INDEX_LIVE, REGISTRY, REVIEW } from "./stub.mjs";

let server, origin, browser;
before(async () => {
  server = await startServer();
  origin = server.origin;
  browser = await chromium.launch({ headless: true, ...(process.env.PW_CHROMIUM_CHANNEL ? { channel: process.env.PW_CHROMIUM_CHANNEL } : {}) });
});
after(async () => {
  await browser?.close();
  server?.close();
});

let context, page, stub, problems;
beforeEach(async () => {
  context = await browser.newContext({ viewport: { width: 1100, height: 900 } });
  stub = createStub({ siteOrigin: origin });
  await stub.install(context);
  problems = [];
  context.on("page", (p) => {
    p.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
    p.on("console", (m) => {
      if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`);
    });
  });
  page = await context.newPage();
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => console.error(`CSP violation: ${e.violatedDirective} ${e.blockedURI}`));
    // The first-visit privacy note sits over the window's corner: seen once, as a
    // returning author has, except in its own test.
    try {
      if (!sessionStorage.getItem("show-privacy")) localStorage.setItem("tb-privacy-ok", "1");
    } catch {
      /* no storage */
    }
  });
});
afterEach(async () => {
  await context.close();
  assert.deepEqual(problems, [], problems.join("\n"));
});

/** Signed in: the way an emailed link does it (#/link/<token>, then its button). */
async function signIn() {
  await page.goto(`${origin}/#/link/${"L".repeat(43)}`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Your books" }).waitFor();
}
const lastCall = (endpoint, pred = () => true) => stub.s.requests.filter((r) => r.endpoint === endpoint && pred(r)).at(-1);

// --- signing in, books, theme ------------------------------------------------------------------

test("signed out: email me a link (the same answer for any address); the link signs in; every call goes through this site with the session", async () => {
  await page.goto(`${origin}/`);
  await page.getByRole("heading", { name: "Work on your textbook" }).waitFor();
  await page.getByLabel("Your email address").fill("someone@example.org");
  await page.getByRole("button", { name: "Email me a sign-in link" }).click();
  await page.getByText("If that address has access, we've sent a link.").waitFor();
  assert.deepEqual(stub.s.own.find((c) => c.path === "/api/auth/request").body, { email: "someone@example.org" });
  // The link: one press, then in.
  await page.goto(`${origin}/#/link/${"L".repeat(43)}`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Your books" }).waitFor();
  await page.getByRole("link", { name: "A Book of Things" }).waitFor();
  // Every author call went to this site's /fn/, marked as the site's own; no token anywhere.
  assert.ok(stub.s.requests.length > 0);
  assert.ok(stub.s.requests.every((r) => r.auth === undefined));
  assert.ok(stub.s.own.filter((c) => c.method === "POST").every((c) => c.header === "1"));
  // Used once: the same link again says so.
  await page.goto(`${origin}/#/link/${"L".repeat(43)}`);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByText("That link has been used or has expired.").waitFor();
  // Nothing about the sign-in is kept in the page's storage (the session is an HttpOnly cookie).
  assert.deepEqual(await page.evaluate(() => Object.keys(localStorage).filter((k) => k !== "tb-privacy-ok" && k !== "theme")), []);
});

test("sign out, and a 401 from the endpoints, both return to the sign-in screen", async () => {
  await signIn();
  await page.getByRole("button", { name: /^Account: Author One$/ }).click();
  await page.getByRole("menuitem", { name: "Sign out", exact: true }).click();
  await page.getByRole("heading", { name: "Work on your textbook" }).waitFor();
  assert.equal(stub.s.session, false);
  stub.s.links["L".repeat(43)] = "signin";
  await signIn();
  stub.s.status401 = true;
  await page.getByRole("link", { name: "A Book of Things" }).click();
  await page.getByRole("heading", { name: "Work on your textbook" }).waitFor();
});

test("an invitation: confirm the name the book credits you by, Continue, and you're in the book", async () => {
  await page.goto(`${origin}/#/invite/${"I".repeat(43)}`);
  await page.getByRole("heading", { name: "Join A Book of Things" }).waitFor();
  await page.getByText("Author One invited you to work on it.").waitFor();
  const name = page.getByLabel("Your name as it appears in the book's credits");
  assert.equal(await name.inputValue(), "New Person");
  await name.fill("New Person-Smith");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.waitForURL(/#\/a-book$/);
  assert.deepEqual(stub.s.own.find((c) => c.path === "/api/invite" && c.body.action === "accept").body, { kind: "invite", token: "I".repeat(43), action: "accept", name: "New Person-Smith" });
  // Used: the link says so.
  await page.goto(`${origin}/#/invite/${"I".repeat(43)}`);
  await page.getByRole("heading", { name: "This invitation has expired" }).waitFor();
});

test("a copied invitation: nothing happens here but the invitation going to the address", async () => {
  stub.s.session = false;
  await page.goto(`${origin}/#/invite/${"J".repeat(43)}`);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByText("One more step: we've emailed this invitation to new@example.org. Open it there to join A Book of Things.").waitFor();
  assert.equal(stub.s.session, false);
});

test("a claim link: confirm the address you'll sign in with", async () => {
  await page.goto(`${origin}/#/claim/${"C".repeat(43)}`);
  await page.getByText("Brandon, you'll sign in to the author site with brandon@example.org from now on.").waitFor();
  await page.getByRole("button", { name: "Use this address" }).click();
  await page.getByRole("heading", { name: "Your books" }).waitFor();
});

test("an account on no book is told so (an empty list)", async () => {
  stub.s.books = [];
  await signIn();
  await page.getByText("You aren't on any book at the moment.").waitFor();
  assert.equal(await page.getByRole("link", { name: "New test book" }).count(), 0);
});

test("test books: only the maintainer sees New test book; made with a file (removable before sending), building, then in the list badged Test", async () => {
  await signIn();
  assert.equal(await page.getByRole("link", { name: "New test book" }).count(), 0, "not for an author");
  stub.s.isMaintainer = true;
  stub.s.testBookAfter = 2;
  await page.goto(`${origin}/`);
  await page.reload();
  await page.getByRole("link", { name: "New test book" }).click();
  await page.getByRole("heading", { name: "New test book" }).waitFor();
  await page.evaluate(async () => {
    (await import("/lib/screens-test-book.js")).timing.pollMs = 50;
  });
  await page.getByLabel("Title").fill("Alec check");
  await page.getByLabel("This is a…").selectOption("paper");
  const docx = { mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.concat([Buffer.from("PK\x03\x04", "binary"), Buffer.alloc(300)]) };
  // A styled button, not the browser's input (and no "No file chosen").
  assert.equal(await page.locator("#tb-files").isVisible(), false);
  await page.getByRole("button", { name: /^Files \(optional\)/ }).waitFor();
  assert.equal(await page.getByRole("button", { name: /^Files \(optional\)/ }).textContent(), "Choose files");
  const odt = { mimeType: "application/vnd.oasis.opendocument.text", buffer: docx.buffer };
  await page.locator("#tb-files").setInputFiles([{ name: "Chapter 1.docx", ...docx }, { name: "Chapter 2.odt", ...odt }, { name: "notes.pdf", ...docx }]);
  await page.getByText("notes.pdf is not a Word (.docx, .doc), OpenDocument (.odt) or Markdown (.md) file.").waitFor();
  await page.getByRole("button", { name: "Remove notes.pdf" }).click();
  assert.equal(await page.getByText("is not a Word").count(), 0);
  await page.getByRole("button", { name: "Create the test book" }).click();
  await page.getByText("Building — usually ready in a few minutes.").waitFor();
  await page.getByText("Test book test-alec-check requested, with 2 files.").waitFor();
  await page.getByRole("link", { name: "open it" }).waitFor();
  const made = lastCall("maintainer/test-books", (r) => r.body?.title);
  assert.deepEqual({ title: made.body.title, type: made.body.content_type, files: made.body.files.map((f) => [f.name, f.parts.length]) }, { title: "Alec check", type: "paper", files: [["Chapter 1.docx", 1], ["Chapter 2.odt", 1]] });
  await page.goto(`${origin}/#/`);
  const row = page.locator("li", { has: page.getByRole("link", { name: "Alec check" }) });
  await row.getByText("Test", { exact: true }).waitFor();
});

test("test books: Remove test book in the book's Settings, the maintainer's only, confirmed by typing the address", async () => {
  stub.s.books = [...stub.s.books, { ...BOOK, slug: "test-smoke", title: "Smoke", sandbox: true }];
  await signIn();
  await page.goto(`${origin}/#/test-smoke/settings`);
  await page.getByRole("heading", { name: "Type" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Remove test book" }).count(), 0, "not for an author");
  stub.s.isMaintainer = true;
  await page.reload();
  await page.getByRole("heading", { name: "Remove test book" }).waitFor();
  const go = page.getByRole("button", { name: "Remove test book" });
  assert.equal(await go.isDisabled(), true);
  await page.getByLabel("Type test-smoke to confirm").fill("test-smok");
  assert.equal(await go.isDisabled(), true);
  await page.getByLabel("Type test-smoke to confirm").fill("test-smoke");
  await go.click();
  await page.getByText("its site stops answering within a few minutes").waitFor();
  assert.ok(lastCall("maintainer/test-books/test-smoke/remove"));
  // A real book's Settings never shows it, maintainer or not.
  await page.goto(`${origin}/#/a-book/settings`);
  await page.getByRole("heading", { name: "Type" }).waitFor();
  assert.equal(await page.getByRole("heading", { name: "Remove test book" }).count(), 0);
});

test("the guide opens in a new tab: from the header signed out, from the account menu signed in", async () => {
  await page.goto(`${origin}/`);
  const guide = page.locator(".masthead").getByRole("link", { name: "Guide", exact: true });
  assert.equal(await guide.getAttribute("href"), "https://guide.confused4now.org");
  assert.equal(await guide.getAttribute("target"), "_blank");
  await signIn();
  assert.equal(await guide.isVisible(), false, "signed in, it is in the account menu");
  await page.getByRole("button", { name: /^Account: / }).click();
  const item = page.getByRole("menuitem", { name: "Guide for authors" });
  assert.equal(await item.getAttribute("href"), "https://guide.confused4now.org");
  assert.equal(await item.getAttribute("target"), "_blank");
});

test("the account menu on a phone: avatar only, the full login inside, no label broken inside a word; Escape closes it", async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  stub.s.me = { ...stub.s.me, name: "Alexander Gordon-Whitfield", email: "a.very.long.address.for.testing@example.org" };
  await signIn();
  const button = page.getByRole("button", { name: "Account: Alexander Gordon-Whitfield" });
  assert.equal(await button.locator(".login").isVisible(), false, "only the initial under 720px");
  await button.click();
  assert.equal(await button.getAttribute("aria-expanded"), "true");
  await page.locator(".account-name").getByText("a.very.long.address.for.testing@example.org").waitFor();
  for (const name of ["Guide for authors", "Settings", "Sign out", "Sign out everywhere"]) {
    const lines = await page.getByRole("menuitem", { name, exact: true }).evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
    });
    assert.equal(lines, 1, `${name} on one line`);
  }
  await page.keyboard.press("Escape");
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  // The book's tabs: one row, the current one in view.
  await page.goto(`${origin}/#/a-book/history`);
  await page.getByRole("heading", { name: "History", exact: true }).waitFor();
  // The strip scrolls the current tab into view a frame or two after it is drawn, and again a
  // frame after the drafts count widens the Drafts tab: check once the count is in.
  await page.locator("nav.tabs").getByText(/^Drafts \(\d+\)$/).waitFor();
  await page.waitForFunction(() => {
    const nav = document.querySelector("nav.tabs");
    const cur = nav?.querySelector('[aria-current="page"]')?.getBoundingClientRect();
    const box = nav?.getBoundingClientRect();
    return cur && cur.right <= box.right + 1 && cur.left >= box.left - 1;
  }, null, { timeout: 3000 }).catch(() => {});
  const tabs = await page.locator("nav.tabs").evaluate((nav) => {
    const tops = new Set([...nav.querySelectorAll("a")].map((a) => Math.round(a.getBoundingClientRect().top)));
    const cur = nav.querySelector('[aria-current="page"]').getBoundingClientRect();
    const box = nav.getBoundingClientRect();
    const state = { scrollLeft: nav.scrollLeft, maxScroll: nav.scrollWidth - nav.clientWidth, current: `${Math.round(cur.left)}–${Math.round(cur.right)}`, strip: `${Math.round(box.left)}–${Math.round(box.right)}`, labels: [...nav.querySelectorAll("a")].map((a) => a.textContent).join("|"), fonts: document.fonts.status };
    return { rows: tops.size, visible: cur.left >= box.left - 1 && cur.right <= box.right + 1, state };
  });
  // When it fails, say what the strip looked like (it has failed only now and then, in CI).
  assert.deepEqual({ rows: tabs.rows, visible: tabs.visible }, { rows: 1, visible: true }, JSON.stringify(tabs.state));
});

test("theme: follows a dark system, the toggle switches to light and remembers it before first paint", async () => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(`${origin}/`);
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(await bg(), "rgb(23, 24, 28)");
  const toggle = page.locator("#theme-toggle");
  assert.equal(await toggle.getAttribute("aria-pressed"), "true");
  await toggle.click();
  assert.equal(await bg(), "rgb(255, 255, 255)");
  assert.equal(await toggle.getAttribute("aria-pressed"), "false");
  assert.equal(await page.evaluate(() => localStorage.getItem("theme")), "light");
  // Reloaded on a dark system: light from the first paint (theme-init.js runs before the body).
  await page.goto(`${origin}/`, { waitUntil: "commit" });
  await page.waitForSelector("body");
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute("data-theme")), "light");
});

test("settings: the DeepSeek key is kept in this browser only, checked with DeepSeek itself, and removed", async () => {
  await signIn();
  await page.getByRole("button", { name: /^Account: / }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await page.getByRole("heading", { name: "DeepSeek (optional)" }).waitFor();
  await page.getByRole("button", { name: "Save key" }).click();
  await page.getByText("Please paste a key first.").waitFor();
  await page.locator("#key-input").fill("  sk-abcdefgh9876  ");
  await page.getByRole("button", { name: "Save key" }).click();
  await page.getByText("The key works. DeepSeek answered normally.").waitFor();
  await page.getByText("…9876").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("tb-deepseek-key")), "sk-abcdefgh9876");
  assert.equal(await page.locator("#key-input").inputValue(), "", "the key isn't left on screen");
  const asked = stub.s.requests.filter((r) => r.endpoint === "deepseek");
  assert.deepEqual(asked.map((r) => r.auth), ["Bearer sk-abcdefgh9876"]);
  assert.ok(stub.s.requests.filter((r) => r.endpoint !== "deepseek").every((r) => !JSON.stringify(r).includes("sk-abcdefgh9876")), "never sent to the function");

  stub.s.deepseekStatus = 402;
  await page.getByRole("button", { name: "Check it works" }).click();
  await page.getByText("The key is valid, but the DeepSeek account has no credit left.").waitFor();
  await page.getByRole("button", { name: "Remove the key from this browser" }).click();
  await page.getByText("The key has been removed from this browser.").waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("tb-deepseek-key")), null);
});


test("fonts: interface in Source Sans 3, a chapter's text in Source Serif 4", async () => {
  await signIn();
  await openEditor();
  await page.getByRole("tab", { name: "Preview" }).click();
  await page.locator(".preview p").first().waitFor();
  const font = (sel) => page.locator(sel).first().evaluate((n) => getComputedStyle(n).fontFamily);
  assert.match(await font("h1"), /^"Source Sans 3"/);
  assert.match(await font(".preview p"), /^"Source Serif 4"/);
  // The faces themselves, from this site (site/fonts/): nothing from Google or any other host.
  await page.evaluate(() => document.fonts.ready);
  const loaded = await page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, "")));
  assert.ok(loaded.includes("Source Sans 3") && loaded.includes("Source Serif 4"), loaded.join(", "));
  const fonts = await page.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name).filter((u) => /\.woff2|fonts\.css|fonts\.g/.test(u)));
  assert.ok(fonts.length > 0);
  assert.deepEqual(fonts.filter((u) => !u.startsWith(`${origin}/fonts/`)), []);
});

const CH1_PATH = "chapters/chapter-01.md";
/** The author-facing text of the page: never a file name. */
const noFileNames = async () => {
  // The page's own words, not the chapter text it shows (a difference, a preview, the editor's box).
  const text = await page.locator("main").evaluate((m) => {
    const c = m.cloneNode(true);
    c.querySelectorAll(".diff, .preview, textarea").forEach((n) => n.remove());
    return c.innerText;
  });
  assert.doesNotMatch(text, /\.md\b|chapters\/|assets\/|\.docx|index\.md|glossary\.md/, text);
};

async function openEditor(path = CH1_PATH) {
  await page.goto(`${origin}/#/a-book/edit/${encodeURIComponent(path)}`);
  await page.getByRole("tab", { name: "Edit" }).waitFor();
  return page.locator("#editor-text");
}
const sends = () => stub.s.requests.filter((r) => r.endpoint === "author-send").map((r) => r.body);

// --- Chapters -------------------------------------------------------------------------------------

test("chapters: reading order with each chapter's status, the removed one listed apart, no file names", async () => {
  await signIn();
  await page.getByRole("link", { name: "A Book of Things" }).click();
  await page.getByRole("heading", { name: "Chapters, in reading order" }).waitFor();
  const rows = page.locator("ol.reorder > li");
  await rows.nth(2).waitFor();
  assert.deepEqual((await rows.allInnerTexts()).map((t) => t.split("\n").filter((l) => !/(suggestions?|notes?)$/.test(l)).slice(0, 3).join(" | ")), ["⠿ | Soils | Published", "⠿ | Chapter 1 | Draft changes", "⠿ | Water | New", "⠿ | Realism | Published", "⠿ | Glossary | Published"]);
  // Each chapter's open reader suggestions, written and proposed, linking to its editor.
  assert.equal(await rows.nth(0).locator(".badge.suggestions").innerText(), "1 suggestion");
  assert.equal(await rows.nth(1).locator(".badge.suggestions").innerText(), "1 note", "counted as Drafts counts: the accepted one is done");
  assert.equal(await rows.nth(1).locator(".badge.suggestions").getAttribute("href"), `#/a-book/edit/${encodeURIComponent(CH1_PATH)}`);
  assert.equal(await rows.nth(2).locator(".badge.suggestions").count(), 0);
  // The concept page and the glossary aren't in index.md's Contents: at its end, flagged, as the builder adds them.
  assert.equal(await rows.nth(3).getByText("Not in the Contents").count(), 1);
  assert.equal(await rows.nth(4).getByText("Not in the Contents").count(), 1);
  assert.equal(await rows.nth(2).getByText("Not in the Contents").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Remove Glossary" }).count(), 0, "the glossary is never removed here");
  await page.getByRole("heading", { name: "To be removed when you publish" }).waitFor();
  await page.getByText("Rocks").waitFor();
  assert.equal(await page.getByRole("link", { name: "Bring in a document" }).getAttribute("href"), "#/a-book/import");
  assert.equal(await page.getByRole("link", { name: "Download a copy" }).getAttribute("href"), "https://github.com/someone/a-book/archive/refs/heads/drafts.zip");
  assert.equal(await page.getByRole("link", { name: "Chapter 1" }).getAttribute("href"), `#/a-book/edit/${encodeURIComponent(CH1_PATH)}`);
  // The tabs: no Waiting for you, and Drafts with its count.
  await page.getByRole("link", { name: "Drafts (5)" }).waitFor();
  assert.equal(await page.getByText("Waiting for you").count(), 0);
  await noFileNames();
});

test("chapters: ↑ and ↓ or dragging change the order, saved to the drafts by themselves as one change", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book`);
  await page.getByRole("button", { name: "Move Water up" }).click();
  await page.getByRole("button", { name: "Move Water up" }).click();
  await page.getByText(/^Draft saved \d\d:\d\d$/).waitFor();
  assert.equal(sends().length, 1, "two moves, one change");
  const sent = sends()[0];
  assert.equal(sent.base, HEAD);
  assert.equal(sent.message, "Change the chapter order");
  assert.match(sent.files[0].text, /## Contents\n\n- \[\[chapters\/chapter-04\|Water\]\]\n- \[\[chapters\/chapter-02\|Soils\]\]\n- \[\[chapters\/chapter-01\|Chapter 1\]\]\n/);
  await page.locator("ol.reorder > li").nth(2).dragTo(page.locator("ol.reorder > li").nth(0));
  await page.waitForFunction(() => document.querySelector(".saved")?.textContent.startsWith("Draft saved") && true);
  await page.waitForTimeout(1300);
  assert.equal(sends().at(-1).base, SENT, "the next change is made on the one before");
});

test("chapters: Add to the Contents writes the flagged pages at its end, as one change", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book`);
  await Promise.all([page.waitForResponse((r) => r.url().includes("author-send")), page.getByRole("button", { name: "Add to the Contents" }).click()]);
  const sent = sends()[0];
  assert.equal(sent.message, "Add the missing pages to the Contents");
  assert.match(sent.files[0].text, /- \[\[chapters\/chapter-04\|Water\]\]\n- \[\[chapters\/Definitions\/Realism\|Realism\]\]\n- \[\[glossary\|Glossary\]\]\n$/);
});

test("chapters: Rename changes the heading and the reading order's label; Remove asks with the name, then takes it out", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book`);
  await page.getByRole("button", { name: "Rename Chapter 1" }).click();
  await page.locator("#retitle").fill("Chapter 1: Beginnings");
  await Promise.all([page.waitForResponse((r) => r.url().includes("author-send")), page.getByRole("button", { name: "Save the title" }).click()]);
  const renamed = sends()[0];
  assert.deepEqual(renamed.files.map((f) => f.path), [CH1_PATH, "index.md"]);
  assert.match(renamed.files[0].text, /^# Chapter 1: Beginnings\n/);
  assert.match(renamed.files[1].text, /\[\[chapters\/chapter-01\|Chapter 1: Beginnings\]\]/);

  await page.getByRole("button", { name: "Remove Water" }).click();
  await page.getByText("Remove “Water” from the book?").waitFor();
  assert.equal(sends().length, 1, "nothing until confirmed");
  await Promise.all([page.waitForResponse((r) => r.url().includes("author-send")), page.getByRole("button", { name: "Remove “Water”" }).click()]);
  const removed = sends().at(-1);
  assert.deepEqual(removed.deletes, ["chapters/chapter-04.md"]);
  assert.doesNotMatch(removed.files[0].text, /chapter-04/);
  assert.equal(removed.message, "Remove “Water”");
});

// --- the editor -------------------------------------------------------------------------------------

test("editor: the page's reader suggestions are a read-only list, each linking into the review at it", async () => {
  await signIn();
  await openEditor();
  const box = page.getByRole("region", { name: "Reader suggestions on this page" });
  await box.getByRole("heading", { name: "Reader suggestions on this page (2)" }).waitFor();
  await box.getByText('"recieve" should be "receive"').waitFor();
  assert.equal(await box.getByText("Accepted", { exact: true }).count(), 1);
  // Nothing is accepted or declined here: no such buttons, and the words say where and what.
  assert.equal(await box.getByRole("button", { name: /^(Accept|Decline|Use the)/ }).count(), 0);
  const said = await box.innerText();
  assert.match(said, /Accept puts the change into this chapter's draft \(not yet published\) and thanks the reader\./);
  assert.match(said, /Decline leaves the text as it is and replies to the reader; a reader who wasn't signed in finds the reply on the suggestion's entry in the book's history\./);
  const links = await box.getByRole("link", { name: "Review it" }).evaluateAll((as) => as.map((a) => a.getAttribute("href")));
  assert.ok(links.length >= 1);
  for (const href of links) assert.match(href, new RegExp(`^#/a-book/review/${encodeURIComponent(CH1_PATH)}/change/\\d+$`));
});

test("editor: suggestions that couldn't be loaded say so on the page, never as no suggestions", async () => {
  await signIn();
  stub.s.suggestionsFail = 2;
  await openEditor();
  const box = page.getByRole("region", { name: "Reader suggestions on this page" });
  await box.getByText("Reader suggestions couldn't be loaded just now, so some may be missing.").waitFor();
  await box.getByRole("button", { name: "Try again" }).waitFor();
});

test("editor: no suggestions, no list", async () => {
  await signIn();
  await openEditor("chapters/chapter-04.md");
  await page.getByRole("tab", { name: "Edit" }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole("region", { name: "Reader suggestions on this page" }).count(), 0);
});

test("editor: no Send; typing is saved to the drafts by itself, Saving… then Draft saved HH:MM, each save on the one before", async () => {
  await signIn();
  const box = await openEditor();
  assert.equal(await page.getByRole("button", { name: /^Send/ }).count(), 0);
  assert.equal(await box.inputValue(), CH1_DRAFTS);
  await box.press("End");
  await box.type(" More.");
  await page.getByText(/^Draft saved \d\d:\d\d$/).waitFor();
  const first = sends()[0];
  assert.equal(first.base, HEAD);
  assert.equal(first.message, "Edit “Chapter 1”");
  assert.ok(first.files[0].text.includes("More."));
  await noFileNames();
  // Changes compares with what readers have.
  await page.getByRole("tab", { name: "Changes" }).click();
  await page.locator("#ed-panel-2 ins").first().waitFor();
});

test("editor: after autosave, reopening the editor and reloading the page load the drafts as saved, never the live text", async () => {
  stub.s.applySends = true;
  await signIn();
  const box = await openEditor();
  await box.press("End");
  await box.type(" Saved by itself.");
  await page.getByText(/^Draft saved \d\d:\d\d$/).waitFor();
  const saved = await box.inputValue();
  const fileReads = () => stub.s.requests.filter((r) => r.endpoint === "author-read" && r.query.what === "file" && r.query.path === "chapters/chapter-01.md");
  // Away and back: a fresh read, at the drafts' new head.
  await page.goto(`${origin}/#/a-book`);
  await page.getByRole("heading", { name: "Chapters, in reading order" }).waitFor();
  const reopened = await openEditor();
  assert.equal(await reopened.inputValue(), saved);
  assert.equal(fileReads().at(-1).query.ref, SENT);
  // A reload: the same.
  await page.reload();
  await page.getByRole("tab", { name: "Edit" }).waitFor();
  assert.equal(await page.locator("#editor-text").inputValue(), saved);
  assert.equal(fileReads().at(-1).query.ref, SENT);
  assert.notEqual(saved, stub.s.liveFiles.get("chapters/chapter-01.md").toString());
  assert.equal(await page.getByText("Your changes from before weren't saved yet.").count(), 0);
});

test("editor: the book's lint as you type — fixes what it can away from the caret, lists the rest with Go to line", async () => {
  await signIn();
  const box = await openEditor();
  await box.fill("# Chapter 1\n\n\n\nSome text.   \n\n![](x.png)\n\nEnd");
  await page.getByText(/Formatting: 1 thing to put right/).waitFor();
  // The blank lines and trailing spaces went; the caret's line (the last) was left alone.
  assert.equal(await box.inputValue(), "# Chapter 1\n\nSome text.\n\n![](x.png)\n\nEnd");
  await page.getByRole("button", { name: "Go to line 5" }).click();
  assert.equal(await box.evaluate((t) => t.value.slice(t.selectionStart, t.selectionEnd)), "![](x.png)");
});

test("editor: Go to line and Drafts' Fix land on the words at fault, front matter counted, long paragraphs wrapped, after pictures and tables", async () => {
  // A page as books have them: front matter, then paragraphs that are one line each and
  // wrap over many rows, each ending in a space the editor takes off on opening (which
  // moves every line below it), a table, and problems near the top (line 12), after a
  // picture (line 64) and after the table, near the end.
  const long = (i) => `Paragraph ${i}. ${"Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor. ".repeat(8)}`;
  const paras = Array.from({ length: 30 }, (_, i) => long(i + 1));
  paras[1] = `TOP ![](top.png) ${paras[1]}`;
  paras[27] = `BOTTOM ![](bottom.png) ${paras[27]}`;
  paras[28] = `![A picture](fine.png)\n\n| A | B |\n| --- | --- |\n| 1 | 2 |`;
  paras[29] = `${long(30)}AFTER ![](after.png) and more.`;
  const text = `---\ntitle: "Chapter 1"\nauthors:\n  - Someone\ndate: 2026-10-01\n---\n\n# Chapter 1\n\n${paras.join("\n\n")}\n\nEnd\n`;
  const lineOf = (start) => text.split("\n").findIndex((l) => l.startsWith(start)) + 1;
  const [bottomLine, afterLine] = [lineOf("BOTTOM"), lineOf("Paragraph 30.")];
  assert.equal(bottomLine, 64);
  stub.s.bookFiles.set(CH1_PATH, Buffer.from(text));
  await signIn();
  const where = (box) => box.evaluate((t) => ({
    selected: t.value.slice(t.selectionStart, t.selectionEnd),
    // How far down the box is scrolled, as a share of how far it can go.
    down: t.scrollTop / (t.scrollHeight - t.clientHeight),
    // The selection's row is inside the box's visible rows.
    visible: (() => {
      const copy = document.createElement("div");
      const cs = getComputedStyle(t);
      for (const p of ["fontFamily", "fontSize", "lineHeight", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "tabSize"]) copy.style[p] = cs[p];
      Object.assign(copy.style, { position: "absolute", visibility: "hidden", boxSizing: "border-box", width: `${t.clientWidth}px`, whiteSpace: "pre-wrap", overflowWrap: "break-word" });
      copy.textContent = t.value.slice(0, t.selectionStart);
      const m = copy.appendChild(document.createElement("span"));
      m.textContent = "x";
      document.body.append(copy);
      const y = m.offsetTop;
      copy.remove();
      return y >= t.scrollTop && y < t.scrollTop + t.clientHeight;
    })(),
  }));
  // Drafts' Fix link opens the editor at the line, on the words at fault.
  await page.goto(`${origin}/#/a-book/edit/${encodeURIComponent(CH1_PATH)}/line/${bottomLine}`);
  const box = page.locator("#editor-text");
  await page.getByRole("button", { name: `Go to line ${bottomLine}` }).waitFor();
  let w = await where(box);
  assert.equal(w.selected, "![](bottom.png)");
  assert.ok(w.visible && w.down > 0.8, `scrolled to the bottom paragraph (${w.down.toFixed(2)} of the way down), not to row ${bottomLine}`);
  // Go to line, from the list under the editor.
  await page.getByRole("button", { name: "Go to line 12" }).click();
  w = await where(box);
  assert.equal(w.selected, "![](top.png)");
  assert.ok(w.visible && w.down < 0.1);
  await page.getByRole("button", { name: `Go to line ${afterLine}` }).click();
  w = await where(box);
  assert.equal(w.selected, "![](after.png)");
  assert.ok(w.visible);
  // Typing makes the list's numbers old: it waits, then comes back with the new ones.
  await box.evaluate((t) => {
    const at = t.value.indexOf("# Chapter 1\n\nParagraph 1.") + "# Chapter 1\n\n".length;
    t.setSelectionRange(at, at);
  });
  await page.keyboard.type("A new line above.\n\n");
  assert.ok(await page.getByRole("button", { name: `Go to line ${afterLine}` }).isDisabled());
  await page.getByRole("button", { name: `Go to line ${afterLine + 2}` }).click();
  assert.equal((await where(box)).selected, "![](after.png)");
});

test("editor: lists — type into an item, Enter adds one, Tab indents it, Backspace takes a marker off; every other list saved exactly as it was", async () => {
  const lists = "- first\n- second\n  - nested\n- third\n\n1. one\n2. two\n   1. two a\n3. three\n";
  const text = `---\ntitle: "Chapter 1"\n---\n\n# Chapter 1\n\nIntro.\n\n${lists}\nAfter.\n`;
  stub.s.bookFiles.set(CH1_PATH, Buffer.from(text));
  await signIn();
  const box = await openEditor();
  const caretAfter = (words) => box.evaluate((t, w) => {
    const i = t.value.indexOf(w) + w.length;
    t.focus();
    t.setSelectionRange(i, i);
  }, words);
  await caretAfter("- second");
  await page.keyboard.type(" edited");
  await caretAfter("- third");
  await page.keyboard.press("Enter");
  await page.keyboard.type("fourth");
  await page.keyboard.press("Tab");
  assert.ok(await box.evaluate((t) => document.activeElement === t), "Tab stays in the box on a list item");
  await caretAfter("2. ");
  await page.keyboard.press("Backspace");
  const want = text.replace("- second\n", "- second edited\n").replace("- third\n", "- third\n  - fourth\n")
    .replace("2. two\n   1. two a\n3. three", "two\n   1. two a\n2. three");
  await page.waitForFunction((w) => document.querySelector("#editor-text").value === w, want);
  await page.getByText(/^Draft saved/).waitFor();
  assert.equal(sends().at(-1).files[0].text, want);
  // Off a list, Tab moves on from the box as always.
  await caretAfter("Intro");
  await page.keyboard.press("Tab");
  assert.ok(await box.evaluate((t) => document.activeElement !== t));
});

test("editor: a save that fails goes to the fallback (Saving… this can take up to a minute); failing there too says so with Try again; the drafts moved elsewhere — saved on the new commit by itself", async () => {
  await signIn();
  // The Worker answers 5xx; the page queues the same save (same key) and waits for the job.
  stub.s.sendAnswers = [[503, { error: "x" }], [201, { sha: SENT, url: "", steps: [] }]];
  const box = await openEditor();
  await box.press("End");
  await box.type(" More.");
  await page.getByRole("status").filter({ hasText: "Saving… this can take up to a minute." }).waitFor();
  await page.getByText(/^Draft saved/).waitFor();
  assert.equal(sends().length, 2);
  const [inline, queued] = stub.s.requests.filter((r) => r.endpoint === "author-send");
  assert.match(inline.query.write_key, /^[0-9a-f]{32}$/);
  assert.equal(queued.query.write_key, inline.query.write_key);
  assert.equal(await page.locator("#write-wait").isHidden(), true);

  // The job fails too: the page says so, and Try again sends it once more.
  stub.s.sendAnswers = [[502, { error: "x" }], [502, { error: "x", userMessage: "GitHub didn't answer." }], [201, { sha: SENT, url: "", steps: [] }]];
  await box.type(" Again.");
  await page.getByText("Not saved.").waitFor();
  await page.getByRole("button", { name: "Try again" }).click();
  await page.getByText(/^Draft saved/).waitFor();
  assert.equal(sends().length, 5);

  stub.s.sendAnswers = [[409, { error: "conflict", conflict: { head: MOVED, commits: [], files: [{ path: "chapters/chapter-02.md", status: "modified", patch: "" }] } }], [201, { sha: SENT, url: "", steps: [] }]];
  await page.goto(`${origin}/#/a-book/edit/${encodeURIComponent("glossary.md")}`);
  const g = page.locator("#editor-text");
  await g.press("End");
  await g.type("\nA term.");
  await page.getByText(/^Draft saved/).waitFor();
  assert.equal(sends().at(-1).base, MOVED);
});

test("editor: Links & glossary saves what is typed first, then opens the chapter's questions; the page's links and last change are on top", async () => {
  await signIn();
  const box = await openEditor();
  await page.getByText(/^Last changed by author-one/).waitFor();
  assert.equal(await page.getByRole("link", { name: "On the live site" }).getAttribute("href"), "https://a-book.example.org/chapters/chapter-01");
  assert.equal(await page.getByRole("link", { name: "In the drafts preview" }).getAttribute("href"), "https://drafts.a-book.pages.dev/chapters/chapter-01");
  await box.press("End");
  await box.type(" More.");
  await page.getByRole("button", { name: "Links & glossary" }).click();
  await page.getByRole("heading", { name: "Links & glossary: “Chapter 1”" }).waitFor();
  assert.ok(sends()[0].files[0].text.includes("More."), "saved before leaving");
  for (const id of ["#opt-references", "#opt-terms", "#opt-glossary", "#opt-format"]) await page.locator(id).waitFor({ state: "attached" });
  assert.equal(await page.locator("#opt-format").isDisabled(), true, "the AI pass needs the DeepSeek key");
  await noFileNames();
  // Not offered for the front page or the glossary.
  await openEditor("index.md");
  assert.equal(await page.getByRole("button", { name: "Links & glossary" }).count(), 0);
});

test("chapters: book-wide glossary and concept links, concept pages in the reading order, and Reader discussion", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book`);
  await page.getByRole("heading", { name: "Across the whole book" }).waitFor();
  assert.equal(await page.getByRole("link", { name: "Glossary terms in every chapter" }).getAttribute("href"), "#/a-book/tidy-all/glossary");
  assert.equal(await page.getByRole("link", { name: "Concept links in every chapter" }).getAttribute("href"), "#/a-book/tidy-all/concepts");
  assert.equal(await page.locator("ol.reorder").getByRole("link", { name: "Realism" }).getAttribute("href"), `#/a-book/edit/${encodeURIComponent("chapters/Definitions/Realism.md")}`);
  assert.equal(await page.getByRole("link", { name: "Reader discussion" }).getAttribute("href"), "https://hypothes.is/search?q=url:https://a-book.example.org/*");
});

test("import: a concept page goes into its folder under a name of the author's choosing", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/import`);
  await page.locator("#where").selectOption("chapters/Definitions");
  stub.s.importState = [importDone()];
  await chooseFile("Structure.odt", Buffer.from("PK\x03\x04odt", "binary"));
  assert.equal(await page.locator("#chapter-name").inputValue(), "Structure");
  await page.getByRole("button", { name: "Convert it" }).click();
  await page.getByRole("button", { name: /to the drafts$/ }).waitFor();
  const start = lastCall("author-import", (r) => r.body?.action === "start").body;
  assert.deepEqual([start.folder, start.chapterName], ["chapters/Definitions", "Structure"]);
});

// --- bringing in a document -------------------------------------------------------------------------

async function chooseFile(name, bytes) {
  await page.locator("#docx").setInputFiles({ name, mimeType: "application/octet-stream", buffer: bytes });
}

test("import: an .odt is uploaded, converted and added to the drafts as a new chapter, with no file names on the way", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/import`);
  assert.equal(await page.locator("#docx").getAttribute("accept"), ".docx,.doc,.odt,.rtf");
  stub.s.importState = [{ state: "working", attempt: 1 }, importDone()];
  await chooseFile("Chapter 2 – Soils.odt", Buffer.from("PK\x03\x04odt", "binary"));
  await page.getByRole("button", { name: "Convert it" }).click();
  await page.getByRole("heading", { name: "A new chapter: “Chapter 2: Soils”" }).waitFor();
  await noFileNames();
  await page.getByRole("button", { name: "Add “Chapter 2: Soils” to the drafts" }).click();
  await page.getByRole("heading", { name: "“Chapter 2: Soils” is in the drafts" }).waitFor();
  const start = lastCall("author-import", (r) => r.body?.action === "start").body;
  assert.equal(start.name, "Chapter 2 – Soils.odt");
  const sent = sends()[0];
  assert.equal(sent.import, "0123456789abcdef0123");
  assert.equal(sent.replace, undefined);
  assert.equal(await page.getByRole("link", { name: "Open it in the editor" }).getAttribute("href"), "#/a-book/edit/chapters%2Fchapter-02.md");
  assert.equal(await page.getByRole("link", { name: "Links & glossary for it now" }).getAttribute("href"), "#/a-book/tidy/chapters%2Fchapter-02.md");
});

test("import: replacing says so on the button; a .pages file is refused in plain words", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/import`);
  await chooseFile("Chapter.pages", Buffer.from("x"));
  await page.getByText("That kind of file can't be brought in.", { exact: false }).waitFor();
  stub.s.importState = [importDone({ isNew: false })];
  await chooseFile("Chapter 2.rtf", Buffer.from("{\\rtf1 x}"));
  await page.getByRole("button", { name: "Convert it" }).click();
  await page.getByRole("button", { name: "Replace “Chapter 2: Soils” in the drafts" }).click();
  await page.getByRole("heading", { name: "“Chapter 2: Soils” was replaced in the drafts" }).waitFor();
  assert.equal(sends()[0].replace, true);
});

// --- Drafts -------------------------------------------------------------------------------------------

// The stub book: Soils has a reader's proposed edit; Chapter 1 a reader's note (an accepted
// one too, done) and a paragraph edited in the drafts; Water is new (with its picture),
// Rocks removed, and the chapter order changed.
const row = (key) => page.locator(`.drafts-row[data-row="${key}"]`);
// Each row: title, status, and its two buttons ("Review" / "Review (off)").
const rowTexts = () => page.locator(".drafts-row").evaluateAll((rs) => rs.map((r) => {
  const b = (sel) => {
    const el = r.querySelector(`${sel} .btn`);
    return `${el.textContent}${el.getAttribute("aria-disabled") === "true" ? " (off)" : ""}`;
  };
  return [r.querySelector(".drafts-row-title").textContent, r.querySelector(".drafts-row-status").textContent, b(".drafts-row-review"), b(".drafts-row-publish")];
}));
async function openDrafts() {
  await signIn();
  await page.goto(`${origin}/#/a-book/drafts`);
  await page.locator(".drafts-row").first().waitFor();
}

test("drafts: by chapter — the summary, Publish all (N) and Preview; every chapter in Contents order, each with Review and Publish; the tab counts the rows needing anything", async () => {
  await openDrafts();
  assert.equal(await page.locator(".drafts-summary").innerText(), "2 chapters to review, 2 chapters and the rest of the book ready to publish");
  assert.deepEqual(await rowTexts(), [
    ["Soils", "1 suggestion · nothing to publish", "Review", "Publish (off)"],
    ["Chapter 1", "1 note · 1 paragraph edited, not live", "Review", "Publish"],
    ["Water", "Nothing waiting from readers · new, not live", "Review (off)", "Publish"],
    ["Rocks", "Nothing waiting from readers · removed, not live", "Review (off)", "Publish"],
    ["Rest of the book", "Nothing waiting from readers · chapter order changed, not live", "Review (off)", "Publish"],
  ]);
  for (const r of await page.locator(".drafts-row").all()) {
    assert.equal(await r.locator(".drafts-row-review .btn").count(), 1, "one Review a row");
    assert.equal(await r.locator(".drafts-row-publish .btn").count(), 1, "one Publish a row");
  }
  assert.equal(await page.getByText(/chapters? up to date/).count(), 0, "no fold");
  await page.getByRole("link", { name: "Drafts (5)" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Publish all (4)" }).count(), 1);
  assert.equal(await page.getByRole("link", { name: "Preview the book with drafts" }).getAttribute("href"), "https://drafts.a-book.pages.dev/");
  assert.equal(await row("chapters/chapter-02.md").getByRole("link", { name: "Review" }).getAttribute("href"), `#/a-book/review/${encodeURIComponent("chapters/chapter-02.md")}`);
  // Gone: the written list, the picker, the global checks; nothing appears twice.
  for (const gone of ["Written suggestions", "Before publishing", "Reader suggestions"]) assert.equal(await page.getByRole("heading", { name: gone }).count(), 0, gone);
  assert.equal(await page.locator("#review-pick").count(), 0);
  assert.equal(await page.getByText("Fix a typo").count(), 0, "the proposal is in Soils' review, not here");
  assert.equal(await page.getByText("Could this be clearer?").count(), 0, "an accepted suggestion is in History, not here");
  await noFileNames();
  assert.doesNotMatch(await page.locator("main").innerText(), /author-one|textbookproject2026-alt|\[bot\]/);
});

test("drafts: every row on one grid — Review and Publish two straight columns of equal width, centred on the row's text; the ⋯ column kept on rows without a menu", async () => {
  stub.s.changes = []; // Soils up to date: a row with no menu, both greyed
  await openDrafts();
  for (const width of [1280, 1080]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await page.locator(".drafts-row").first().waitFor();
    const rows = await page.locator(".drafts-row").evaluateAll((rs) => rs.map((r) => {
      const box = (sel) => r.querySelector(sel).getBoundingClientRect();
      const t = box(".drafts-row-text");
      const [rv, pb, m] = [box(".drafts-row-review .btn"), box(".drafts-row-publish .btn"), box(".more-menu, .more-menu-space")];
      const mid = (b) => b.y + b.height / 2 - (t.y + t.height / 2);
      return { rx: rv.x, rw: rv.width, px: pb.x, pw: pb.width, rmid: mid(rv), pmid: mid(pb), mx: m.x, mw: m.width };
    }));
    const one = (k) => new Set(rows.map((r) => Math.round(r[k]))).size === 1;
    assert.ok(one("rx") && one("px"), `${width}: two straight columns`);
    assert.ok(one("rw") && one("pw") && Math.round(rows[0].rw) === Math.round(rows[0].pw), `${width}: equal widths`);
    assert.ok(rows.every((r) => Math.abs(r.rmid) <= 1 && Math.abs(r.pmid) <= 1), `${width}: centred against the text`);
    assert.ok(one("mx") && rows.every((r) => r.mw > 30), `${width}: the ⋯ column on every row`);
  }
  await page.setViewportSize({ width: 1100, height: 900 });
});

test("drafts: each button is enabled exactly when its row's data says so; a greyed one is disabled, says why on hover, focus and tap, and passes AA", async () => {
  stub.s.changes = []; // Soils now up to date
  stub.s.publish = { ...stub.s.publish, lint: [{ path: CH1_PATH, line: 3, rule: "MD045", description: "Images should have alternate text" }], lint_count: 1 };
  await openDrafts();
  await page.getByRole("link", { name: "Drafts (4)" }).waitFor();
  // What each row's data says, against what each button does.
  const want = {
    "chapters/chapter-02.md": [false, false, "Nothing waiting from readers", "Nothing to publish"],
    "chapters/chapter-01.md": [true, false, null, "1 problem to fix first"],
    "chapters/chapter-04.md": [false, true, "Nothing waiting from readers", null],
    "chapters/chapter-03.md": [false, true, "Nothing waiting from readers", null],
    rest: [false, true, "Nothing waiting from readers", null],
  };
  for (const [key, [rv, pb, rwhy, pwhy]] of Object.entries(want)) {
    const r = row(key);
    for (const [col, on, why] of [["review", rv, rwhy], ["publish", pb, pwhy]]) {
      const b = r.locator(`.drafts-row-${col} .btn`);
      assert.equal(await b.getAttribute("aria-disabled"), on ? null : "true", `${key} ${col}`);
      assert.equal(await r.locator(`.drafts-row-${col} .off-why`).count() ? await r.locator(`.drafts-row-${col} .off-why`).textContent() : null, why, `${key} ${col} why`);
    }
  }
  assert.equal(await row("chapters/chapter-02.md").locator(".drafts-row-status").innerText(), "Up to date");
  // Greyed: pressing it does nothing; its reason shows on hover, on keyboard focus and on a tap.
  const off = row("chapters/chapter-04.md").locator(".drafts-row-review .btn");
  const why = row("chapters/chapter-04.md").locator(".drafts-row-review .off-why");
  const before = page.url();
  const acts = stub.s.requests.length;
  // (force: Playwright won't press an aria-disabled button; a person can.)
  await off.click({ force: true });
  assert.equal(page.url(), before, "no navigation");
  assert.equal(stub.s.requests.filter((r) => r.endpoint === "author-act").length, stub.s.requests.slice(0, acts).filter((r) => r.endpoint === "author-act").length, "nothing sent");
  assert.ok(await why.isVisible(), "shown after a press (a tap)");
  await page.mouse.move(5, 5);
  await page.locator("h1").click();
  await off.hover();
  assert.ok(await why.isVisible(), "on hover");
  await page.mouse.move(5, 5);
  await page.keyboard.press("Tab");
  await off.focus();
  assert.ok(await why.isVisible(), "on focus");
  assert.equal(await off.getAttribute("aria-describedby"), await why.getAttribute("id"));
  // The label's contrast on the page: at least 4.5 (AA); a dashed outline and no fill, not colour alone.
  const [ratio, border, fill] = await off.evaluate((b) => {
    const rgb = (c) => c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number);
    const lum = ([r, g, bl]) => [r, g, bl].map((v) => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
    const s = getComputedStyle(b);
    const [l1, l2] = [lum(rgb(s.color)), lum(rgb(getComputedStyle(document.body).backgroundColor))];
    return [(Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05), s.borderTopStyle, s.backgroundColor];
  });
  assert.ok(ratio >= 4.5, `contrast ${ratio}`);
  assert.equal(border, "dashed");
  assert.match(fill, /rgba\(0, 0, 0, 0\)|transparent/);
});

test("drafts: ⋯ View changes says who (a person, never an account) and when, with the difference; the Rest of the book's each with its own Discard", async () => {
  await openDrafts();
  const ch1 = row("chapters/chapter-01.md");
  await ch1.locator(".more-menu > summary").click();
  await ch1.getByRole("menuitem", { name: "View changes" }).click();
  await ch1.locator(".diff ins").first().waitFor();
  assert.match(await ch1.locator(".draft-change").innerText(), /Changed by Author One, 10 minutes ago/);
  const rest = row("rest");
  await rest.locator(".more-menu > summary").click();
  assert.deepEqual(await rest.getByRole("menuitem").allInnerTexts(), ["View changes", "Discard"], "one change: Discard here too");
  await rest.getByRole("menuitem", { name: "View changes" }).click();
  await rest.locator(".draft-change").getByText("Chapter order changed").waitFor();
  assert.equal(await rest.locator(".draft-change").getByRole("button", { name: "Discard" }).count(), 1);
  await noFileNames();
  assert.doesNotMatch(await page.locator("main").innerText(), /author-one/);
});

test("drafts: Discard (⋯) asks first, then puts it back as readers have it: a removed chapter returns to its place; a new one goes; the order", async () => {
  await openDrafts();
  const discard = async (r) => {
    await r.locator(".more-menu > summary").click();
    await r.getByRole("menuitem", { name: "Discard" }).click();
    await r.getByRole("alertdialog").waitFor();
    assert.equal(sends().length, n, "nothing before it's confirmed");
    await r.getByRole("button", { name: "Discard it" }).click();
    await page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
    n++;
  };
  let n = 0;
  await discard(row("chapters/chapter-03.md"));
  const sent = sends()[0];
  assert.equal(sent.base, HEAD);
  assert.equal(sent.message, "Discard: Removed “Rocks”");
  assert.deepEqual(sent.files[0], { path: "chapters/chapter-03.md", text: ROCKS });
  // After Soils, as for readers.
  assert.match(sent.files[1].text, /- \[\[chapters\/chapter-02\|Soils\]\]\n- \[\[chapters\/chapter-03\|Rocks\]\]\n- \[\[chapters\/chapter-01\|Chapter 1\]\]/);
  await row("chapters/chapter-04.md").waitFor();
  await discard(row("chapters/chapter-04.md"));
  const gone = sends().at(-1);
  assert.deepEqual(gone.deletes, ["chapters/chapter-04.md"]);
  assert.doesNotMatch(gone.files[0].text, /chapter-04/);
  // The order: in the Rest of the book's View changes.
  const rest = row("rest");
  await rest.locator(".more-menu > summary").click();
  await rest.getByRole("menuitem", { name: "View changes" }).click();
  await rest.locator(".draft-change").getByRole("button", { name: "Discard" }).click();
  await rest.getByRole("button", { name: "Discard it" }).click();
  await page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
  assert.match(sends().at(-1).files[0].text, /- \[\[chapters\/chapter-01\|Chapter 1\]\]\n- \[\[chapters\/chapter-02\|Soils\]\]\n- \[\[chapters\/chapter-04\|Water\]\]/);
  void INDEX_LIVE;
});

test("drafts: a type change is the Rest of the book's \"settings changed\", apart from the front page; Discard takes it out", async () => {
  await signIn();
  const index = stub.s.bookFiles.get("index.md").toString("utf8");
  stub.s.bookFiles.set("index.md", Buffer.from("---\nresource_type: paper\n---\n\n" + index));
  await page.goto(`${origin}/#/a-book/drafts`);
  const rest = row("rest");
  await rest.waitFor();
  assert.equal(await rest.locator(".drafts-row-status").innerText(), "Nothing waiting from readers · chapter order changed, settings changed, not live");
  await rest.locator(".more-menu > summary").click();
  await rest.getByRole("menuitem", { name: "View changes" }).click();
  const type = rest.locator(".draft-change").filter({ hasText: "Type changed to “Paper”" });
  await type.getByRole("button", { name: "Discard" }).click();
  await Promise.all([page.waitForResponse((r) => r.url().includes("author-send")), type.getByRole("button", { name: "Discard it" }).click()]);
  assert.equal(sends()[0].message, "Discard: Type changed to “Paper”");
  assert.equal(sends()[0].files[0].text, index);
});

test("drafts: counts agree — the tab, the summary, a chapter's row and its review page; suggestions have a text change, notes don't", async () => {
  // Soils' readers as the review fixture has them: each proposal, each written one.
  const v = REVIEW.view;
  stub.s.changes = v.items.filter((i) => i.kind === "edit").map((i) => ({ number: i.number, who: i.who, title: i.title, when: new Date().toISOString(), url: i.url, path: v.path, choices: CHOICES }));
  stub.s.suggestions = v.items.filter((i) => i.kind !== "edit").map((i) => ({ number: i.number, who: i.who, path: v.path, page: "chapter-02", suggestion: i.title, original: i.kind === "suggestion" && i.hunks.length ? "the words it replaces" : "", reasoning: "", when: new Date().toISOString(), url: i.url, open: true, accepted: false }));
  await openDrafts();
  const soils = row("chapters/chapter-02.md");
  const status = (await soils.locator(".drafts-row-status").innerText()).split(" · ")[0];
  assert.equal(status, "4 suggestions, 5 notes");
  await page.getByRole("link", { name: "Drafts (5)" }).waitFor();
  assert.equal(await page.locator(".drafts-row").count(), 5);
  await soils.getByRole("link", { name: "Review" }).click();
  await page.locator(".rv-summary").waitFor();
  assert.match(await page.locator(".rv-summary").innerText(), new RegExp(`^${status}`));
  await page.getByRole("link", { name: "Drafts (5)" }).waitFor();
});

test("drafts: the Rest of the book — a note on no chapter makes it Review, opening a list with Decline and Keep open; its counts agree", async () => {
  stub.s.suggestions.push({ number: 9, who: "Lin", path: "", page: "", suggestion: "A lovely book; more pictures please.", original: "", reasoning: "", when: new Date().toISOString(), url: "https://github.com/someone/a-book/issues/9", open: true, accepted: false });
  await openDrafts();
  const rest = row("rest");
  assert.equal(await rest.locator(".drafts-row-status").innerText(), "1 note · chapter order changed, not live");
  await rest.getByRole("link", { name: "Review" }).click();
  await page.getByRole("heading", { name: "Review: Rest of the book" }).waitFor();
  assert.equal(await page.locator(".rv-summary").innerText(), "1 note");
  const item = page.locator(".review-rest > li");
  assert.equal(await item.count(), 1);
  assert.match(await item.innerText(), /On the book as a whole\s+Note — Lin/);
  await item.getByRole("button", { name: "Keep open" }).click();
  await item.getByText("Kept open: it stays waiting for later.").waitFor();
  await item.getByRole("button", { name: "Decline…" }).click();
  await item.getByLabel("Why is this being declined?").fill("Thank you: we'll add more when we can.");
  await item.getByRole("button", { name: "Decline", exact: true }).click();
  await item.getByText(/^Declined: your reason is posted/).waitFor();
  assert.deepEqual(lastCall("author-act").body, { book: "a-book", action: "suggestion-decline", number: 9, reason: "Thank you: we'll add more when we can." });
});

test("drafts: the Rest of the book's Publish sends publish-rest, and says when it's live", async () => {
  await openDrafts();
  const rest = row("rest");
  await rest.getByRole("button", { name: "Publish" }).click();
  await rest.getByText("Published “The rest of the book”.", { exact: false }).waitFor({ timeout: 20000 });
  assert.deepEqual(lastCall("author-act", (r) => r.body?.action === "publish-rest").body, { book: "a-book", action: "publish-rest" });
});

test("drafts: a chapter's Publish sends only that chapter, then says when it's live", async () => {
  stub.s.publishChapterStates = [{ state: "checking", checks: [], sha: SENT }, { state: "merged", checks: [], sha: SENT }];
  await openDrafts();
  const water = row("chapters/chapter-04.md");
  await water.getByRole("button", { name: "Publish" }).click();
  await water.getByText("Published “Chapter 1”.", { exact: false }).waitFor({ timeout: 20000 });
  assert.deepEqual(lastCall("author-act", (r) => r.body?.action === "publish-chapter").body, { book: "a-book", action: "publish-chapter", path: "chapters/chapter-04.md" });
});

test("drafts: a chapter's Publish checks the formatting of the drafts as just saved, so Fix opens the right line", async () => {
  const path = "chapters/chapter-04.md";
  stub.s.bookFiles.set(path, Buffer.from("# Water\n\nNew first paragraph.\n\nSecond.\n\n![](w.png)\n"));
  // raw.githubusercontent.com's copy of the branch, minutes old: the picture two lines higher.
  stub.s.rawBranch = new Map([[path, "# Water\n\n![](w.png)\n"]]);
  await openDrafts();
  const water = row(path);
  await water.getByRole("button", { name: "Publish" }).click();
  const fix = water.getByRole("link", { name: "Fix" });
  await fix.waitFor();
  assert.equal(await fix.getAttribute("href"), `#/a-book/edit/${encodeURIComponent(path)}/line/7`);
  assert.equal(lastCall("author-act", (r) => r.body?.action === "publish-chapter"), undefined, "not sent");
});

test("drafts: a chapter whose checks fail says which in plain words, never a check's name", async () => {
  stub.s.publishChapterStates = [{ state: "failed", checks: [{ name: "lychee / lychee", done: true, ok: false }, { name: "nudge", done: true, ok: true }], sha: SENT }];
  await openDrafts();
  const water = row("chapters/chapter-04.md");
  await water.getByRole("button", { name: "Publish" }).click();
  await water.getByText("“Chapter 1” didn't go live: the link check found a problem. Nothing else changed.").waitFor({ timeout: 20000 });
  assert.equal(await page.getByText("lychee").count(), 0);
});

test("drafts: a chapter linking to pages only in the drafts — Publish these too, or Publish without them with the broken links said plainly", async () => {
  await signIn();
  const linked = { error: "linked", userMessage: "This chapter links to pages that aren't live yet.", linked: [{ path: "concepts/soil-horizon.md", title: "Soil horizon", why: "only in the drafts" }] };
  stub.s.publishChapterAnswers = [[409, linked], [200, { done: true, number: 171, url: "https://github.com/o/a-book/pull/171", title: "Water", autoMerge: true, linkedLeft: [], steps: [] }],
    [409, linked], [200, { done: true, number: 172, url: "https://github.com/o/a-book/pull/172", title: "Water", autoMerge: true, linkedLeft: linked.linked, steps: [] }]];
  await page.goto(`${origin}/#/a-book/drafts`);
  const water = row("chapters/chapter-04.md");
  await water.getByRole("button", { name: "Publish" }).click();
  await water.getByText("links to a page the live book hasn't got yet", { exact: false }).waitFor();
  assert.match(await water.innerText(), /Soil horizon \(only in the drafts\)/);
  await water.getByRole("button", { name: "Publish these too" }).click();
  await water.getByText("Published “Water”.", { exact: false }).waitFor({ timeout: 20000 });
  assert.equal(lastCall("author-act", (r) => r.body?.action === "publish-chapter").body.linked, "with");
  assert.ok(await water.getByRole("button", { name: "Publish", exact: true }).isDisabled(), "published: not again");
  await page.reload();
  await water.getByRole("button", { name: "Publish", exact: true }).click();
  await water.getByRole("button", { name: "Publish without them" }).click();
  await water.getByText("Published without “Soil horizon”: its link is broken on the live book until you publish it.").waitFor();
  assert.equal(lastCall("author-act", (r) => r.body?.action === "publish-chapter").body.linked, "without");
});

test("drafts: formatting problems show on their row in place of Publish, with Fix in the editor; Publish all asks first and shows them again, and waits", async () => {
  stub.s.suggestions = [];
  stub.s.publish = { ...stub.s.publish, state: "lint", can_publish: false, state_words: "This cannot go to readers yet.",
    lint: [{ path: CH1_PATH, line: 3, rule: "MD045", description: "Images should have alternate text" }, { path: "docs/README.md", line: 1, rule: "MD041", description: "First line" }], lint_count: 2,
    links: { checked: true, dead: [{ url: "https://gone.example/x", file: CH1_PATH, status: "404" }] } };
  await openDrafts();
  const ch1 = row("chapters/chapter-01.md");
  // The count is a link in the status line; Publish is greyed and says why.
  const fix = ch1.locator(".drafts-row-status").getByRole("link", { name: "1 problem to fix" });
  assert.equal(await fix.getAttribute("href"), `#/a-book/edit/${encodeURIComponent(CH1_PATH)}/line/3`);
  assert.equal(await ch1.locator(".drafts-row-publish .btn").getAttribute("aria-disabled"), "true");
  assert.equal(await ch1.locator(".drafts-row-publish .off-why").textContent(), "1 problem to fix first");
  assert.match(await page.locator(".drafts-summary").innerText(), /1 chapter with problems to fix$/);
  await page.getByRole("button", { name: "Publish all (4)" }).click();
  const panel = page.getByRole("region", { name: "Publish all" });
  await panel.getByRole("heading", { name: "Formatting: 2 problems to fix" }).waitFor();
  assert.match(await panel.locator(".check.bad li").innerText(), /^Chapter 1, line 3: A picture has no description/);
  await panel.getByText("1 problem in the book's behind-the-scenes files", { exact: false }).waitFor();
  await panel.getByText("1 link to other websites doesn't work").waitFor();
  assert.equal(await panel.getByRole("button", { name: "Publish all 4" }).isDisabled(), true);
  assert.equal(await panel.locator(".publish-reason").textContent(), "Fix the 2 formatting problems first.");
  await noFileNames();
  await fix.click();
  await page.waitForFunction(() => document.querySelector("#editor-text")?.selectionEnd > 0);
});

test("drafts: Publish all — asks first, then one press: Publishing… then Published with links to the changed chapters", async () => {
  stub.s.publish = { ...stub.s.publish, open: false, number: null, state: "not_open", can_publish: false, lint: [], lint_count: 0 };
  await openDrafts();
  await page.getByRole("button", { name: "Publish all (4)" }).click();
  const panel = page.getByRole("region", { name: "Publish all" });
  await panel.getByText("✓ Formatting: nothing to fix.").waitFor();
  assert.equal(stub.s.requests.filter((r) => r.endpoint === "author-act").length, 0, "nothing sent before it's confirmed");
  stub.s.publish = { ...stub.s.publish, open: true, number: 30, state: "clean", can_publish: true };
  await panel.getByRole("button", { name: "Publish all 4" }).click();
  await panel.getByRole("heading", { name: "Published" }).waitFor();
  const acts = stub.s.requests.filter((r) => r.endpoint === "author-act").map((r) => r.body);
  assert.deepEqual(acts, [{ book: "a-book", action: "publish-prepare" }, { book: "a-book", action: "publish", number: 30, confirm: true }]);
  assert.deepEqual(await panel.locator(".published li a").evaluateAll((as) => as.map((a) => [a.textContent, a.href])),
    [["Chapter 1", "https://a-book.example.org/chapters/chapter-01"], ["Water", "https://a-book.example.org/chapters/chapter-04"]]);
});

test("drafts: Publish all while the formatting is being checked says so and waits, then shows the answer; a check that couldn't run says so with Check again", async () => {
  const sha = "c".repeat(40);
  stub.s.publish = { ...stub.s.publish, state: "checking", can_publish: false, state_words: "The pages' formatting is being checked.", lint: undefined, lint_count: undefined, lint_job: { sha } };
  stub.s.lintAnswer = { ...stub.s.publish, state: "clean", can_publish: true, lint: [], lint_count: 0, lint_job: undefined };
  await openDrafts();
  await page.getByRole("button", { name: "Publish all (4)" }).click();
  const panel = page.getByRole("region", { name: "Publish all" });
  await panel.getByText("Checking the formatting of what would go live.", { exact: false }).waitFor();
  assert.equal(await panel.locator(".publish-reason").textContent(), "The formatting is being checked.");
  await page.waitForFunction(() => document.querySelector(".drafts-row") && !document.querySelector(".publish-all:not([hidden])"), null, { timeout: 15000 });
  assert.deepEqual(lastCall("author-read", (c) => c.query.what === "lint")?.query, { what: "lint", book: "a-book", sha });
  stub.s.lintAnswer = null;
  stub.s.publish = { ...stub.s.publish, state: "unchecked", can_publish: false, lint: undefined, lint_job: undefined, state_words: "The pages' formatting couldn't be checked just now." };
  await page.reload();
  await page.getByRole("button", { name: "Publish all (4)" }).click();
  await panel.getByText("The formatting check couldn't be run just now, so publishing waits for it.").waitFor();
  await panel.getByRole("button", { name: "Check again" }).waitFor();
});

test("drafts: a publish that fails says so in plain words, with Try again", async () => {
  stub.s.publish = { ...stub.s.publish, lint: [], lint_count: 0 };
  await openDrafts();
  await page.route(`${origin}/fn/author-act?*`, (route) => route.fulfill({ status: 409, contentType: "application/json", headers: { "access-control-allow-origin": origin }, body: JSON.stringify({ error: "x", userMessage: "What is waiting to go live has changed." }) }), { times: 1 });
  await page.getByRole("button", { name: "Publish all (4)" }).click();
  await page.getByRole("button", { name: "Publish all 4" }).click();
  await page.getByText("What is waiting to go live has changed.").waitFor();
  await page.getByRole("button", { name: "Try again" }).waitFor();
});

test("drafts: what readers sent that couldn't be loaded says so with Try again; one failed try is retried unseen", async () => {
  stub.s.suggestionsFail = 1;
  await openDrafts();
  assert.equal(await row("chapters/chapter-01.md").locator(".drafts-row-status").innerText(), "1 note · 1 paragraph edited, not live");
  stub.s.suggestionsFail = 2;
  await page.reload();
  await page.getByText("What readers sent couldn't be loaded just now, so some of it may be missing here.").waitFor();
  await page.getByRole("button", { name: "Try again" }).click();
  await page.waitForFunction(() => !document.body.innerText.includes("couldn't be loaded just now"));
});

test("drafts on a phone (360 px): each row title and status, then Review and Publish side by side at half width, ⋯ at the top right; no sideways scroll", async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await openDrafts();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll");
  for (const r of await page.locator(".drafts-row").all()) {
    const [t, rv, pb, m, li] = await Promise.all([r.locator(".drafts-row-text").boundingBox(), r.locator(".drafts-row-review .btn").boundingBox(), r.locator(".drafts-row-publish .btn").boundingBox(), r.locator(".more-menu > summary").boundingBox().catch(() => null), r.boundingBox()]);
    assert.ok(rv.y >= t.y + t.height - 1 && Math.abs(rv.y - pb.y) <= 1, "the buttons below the text, side by side");
    assert.ok(Math.abs(rv.width - pb.width) <= 1 && rv.width + pb.width >= li.width - 20 && rv.width <= li.width / 2, `half width each (${rv.width}, ${pb.width} of ${li.width})`);
    if (m) assert.ok(m.x + m.width <= li.x + li.width + 1 && m.y <= t.y + 12, `⋯ at the top right: ${JSON.stringify({ m, t, li })}`);
  }
  const ch1 = row("chapters/chapter-01.md");
  await ch1.locator(".more-menu > summary").click();
  await ch1.getByRole("menuitem", { name: "View changes" }).click();
  await ch1.locator(".diff").first().waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "none with a change open");
  // A greyed button's reason fits on the screen.
  const off = row("chapters/chapter-04.md").locator(".drafts-row-review .btn");
  await off.click({ force: true });
  const tip = await row("chapters/chapter-04.md").locator(".drafts-row-review .off-why").boundingBox();
  assert.ok(tip.x >= 0 && tip.x + tip.width <= 360, JSON.stringify(tip));
});

test("settings: \"This is a…\" shows the book's type (the registry's when index.md has none) and saves a change to the drafts", async () => {
  await signIn();
  stub.s.registry = { ...structuredClone(REGISTRY), books: [{ ...REGISTRY.books[0], type: "report" }] };
  await page.goto(`${origin}/#/a-book/settings`);
  const pick = page.getByLabel("This is a…");
  await pick.waitFor();
  assert.equal(await pick.inputValue(), "report");
  assert.deepEqual(await pick.locator("option").allInnerTexts(), ["Book", "Paper", "Report", "Article"]);
  assert.equal(await page.locator("nav.tabs [aria-current=page]").innerText(), "Settings");
  await Promise.all([page.waitForResponse((r) => r.url().includes("author-send")), pick.selectOption("paper")]);
  const sent = sends()[0];
  assert.equal(sent.base, HEAD);
  assert.equal(sent.message, "Type changed to “Paper”");
  assert.deepEqual(sent.files.map((f) => f.path), ["index.md"]);
  assert.equal(sent.files[0].text, "---\nresource_type: paper\n---\n\n" + stub.s.bookFiles.get("index.md").toString("utf8"));
  await page.getByText("Saved to the drafts. Readers see it when you publish.").waitFor();
});

test("old links land: Waiting for you and the publish screen open Drafts; a chapter opens in the editor", async () => {
  await signIn();
  for (const hash of ["waiting", "publish", "change/12"]) {
    await page.goto(`${origin}/#/a-book/${hash}`);
    await page.getByRole("heading", { name: "Drafts", exact: true }).waitFor();
  }
  await page.goto(`${origin}/#/a-book/chapter/${encodeURIComponent(CH1_PATH)}`);
  await page.getByRole("tab", { name: "Edit" }).waitFor();
});

// --- people ---------------------------------------------------------------------------------

test("people: who works on the book; invite by name and email, sent or as a link; the change shows at once with an audit line", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/people`);
  await page.getByRole("heading", { name: "Who works on this book" }).waitFor();
  const people = page.locator("ul.people > li");
  assert.deepEqual(await people.locator("strong").allTextContents(), ["Author One", "Co Author", "Brandon"]);
  await page.getByText("Author One invited Co Author · ").waitFor();
  await page.getByLabel("Their name, as the book will credit them").fill("Dee Writer");
  await page.getByLabel("Their email address").fill("dee@example.org");
  await page.getByRole("button", { name: "Send the invitation" }).click();
  await page.getByText("Invitation sent to dee@example.org.").waitFor();
  await page.getByText("Dee Writer (dee@example.org)").waitFor();
  await page.getByText(/^Author One invited Dee Writer · /).waitFor();
  assert.deepEqual(stub.s.own.filter((c) => c.path === "/api/members" && c.method === "POST").at(-1).body, { book: "a-book", action: "invite", name: "Dee Writer", email: "dee@example.org", send: true });
  // Or a link to send yourself.
  await page.getByLabel("Their name, as the book will credit them").fill("Eve Editor");
  await page.getByLabel("Their email address").fill("eve@example.org");
  await page.getByRole("button", { name: "Copy a link instead" }).click();
  assert.equal(await page.getByLabel("The invitation link").inputValue(), `${origin}/#/invite/${"I".repeat(43)}`);
});

test("people: remove asks first and takes effect at once; a member without an email gets a link sent for them", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/people`);
  await page.getByText("needs an email address").waitFor();
  // Only the platform maintainer gives an address for someone else.
  await page.getByText("Brandon adds it the next time they sign in with GitHub.", { exact: false }).waitFor();
  assert.equal(await page.getByLabel("Brandon's email address").count(), 0);
  stub.s.me = { ...stub.s.me, maintainer: true };
  await page.reload();
  await page.getByLabel("Brandon's email address").fill("brandon@example.org");
  await page.getByRole("button", { name: "Send them a link" }).click();
  await page.getByText("Once Brandon opens it, they sign in with it.").waitFor();
  const row = page.locator("ul.people > li", { hasText: "Co Author" });
  await row.getByRole("button", { name: "Remove" }).click();
  assert.equal(stub.s.own.filter((c) => c.body?.action === "remove").length, 0, "asks first");
  await page.getByRole("button", { name: "Remove Co Author" }).click();
  await page.getByText("Co Author is no longer on this book.").waitFor();
  assert.deepEqual(await page.locator("ul.people > li strong").allTextContents(), ["Author One", "Brandon"]);
  await page.getByText(/^Author One removed Co Author · /).waitFor();
  assert.equal(await page.locator("ul.people > li", { hasText: "Author One" }).getByRole("button", { name: "Remove" }).count(), 0, "not yourself");
});

test("people: how you hear about reader items: once a day by default, each one, or none", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/people`);
  const group = page.getByRole("group", { name: "How you hear about reader items" });
  const daily = group.getByRole("radio", { name: /^Once a day, as a summary/ });
  const each = group.getByRole("radio", { name: /^Each one as it comes/ });
  const none = group.getByRole("radio", { name: /^No emails/ });
  assert.ok(await daily.isChecked(), "the default");
  assert.match(await each.getAttribute("aria-describedby"), /^emails-each-hint$/);
  await page.getByText("A reader can mark an item urgent: you get those at once, unless you chose No emails.").waitFor();
  await each.check();
  await page.waitForFunction(() => document.querySelector('input[value="each"]')?.checked && !document.querySelector('input[value="each"]').disabled);
  assert.deepEqual([stub.s.me.notify, stub.s.me.digest], [true, false]);
  await none.check();
  await page.waitForFunction(() => document.querySelector('input[value="none"]')?.checked && !document.querySelector('input[value="none"]').disabled);
  assert.equal(stub.s.me.notify, false);
  await daily.check();
  await page.waitForFunction(() => document.querySelector('input[value="daily"]')?.checked && !document.querySelector('input[value="daily"]').disabled);
  assert.deepEqual([stub.s.me.notify, stub.s.me.digest], [true, true]);
  assert.deepEqual(stub.s.own.filter((c) => c.path === "/api/me" && c.method === "POST").map((c) => c.body), [{ notify: true, digest: false }, { notify: false }, { notify: true, digest: true }]);
});

// --- history -----------------------------------------------------------------------------------

test("history: the book's changes in this site, paged, in the states readers see; not GitHub", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book`);
  const link = page.getByRole("link", { name: "History", exact: true });
  assert.equal(await link.getAttribute("href"), "#/a-book/history");
  await link.click();
  await page.getByRole("heading", { name: "History", exact: true }).waitFor();
  const open = page.locator("ul.history.proposed > li");
  assert.equal(await open.count(), 1);
  assert.match(await open.nth(0).textContent(), /Say where this is from — Jo Reader.*Proposed · Note/);
  assert.equal(await open.locator("a").getAttribute("href"), "#/a-book/suggestion/12");
  assert.deepEqual(lastCall("history").query, { book: "a-book" });
  const items = page.locator("ul.history:not(.proposed):not(.declined-list) > li");
  assert.equal(await items.count(), 30);
  assert.match(await items.nth(0).textContent(), /Say it better — author-one.*Being edited/);
  assert.match(await items.nth(2).textContent(), /Change 2 — co-author.*Published/);
  await page.getByRole("button", { name: "Show older changes" }).click();
  await items.nth(30).waitFor();
  assert.deepEqual(lastCall("author-history").query, { book: "a-book", page: "2" });
});

test("history: the published versions readers see (the book's history.json), rows as Page history's; Read and Changes on the book", async () => {
  // The fixture book on a platform address (this site's CSP allows those), its history.json served from there.
  const V = (id, sha, extra) => ({ id, sha: sha.repeat(40), date: id.slice(0, 10), added: 3, removed: 1, changes: [], ...extra });
  const HIST = { version: 2, releases: [], declined: [], pages: [
    { path: "/chapters/chapter-01", source: CH1_PATH, title: "Chapter 1", waiting: [], versions: [
      V("2026-12-16-2", "c", { minor: true, added: 0, removed: 0, changes: [{ date: "2026-12-16", who: "Ann Author", role: "author", summary: "Bold a term" }] }),
      V("2026-12-16", "b", { base: "a".repeat(40), changes: [{ date: "2026-12-15", who: "Jo Reader", role: "contributor", summary: "Plainer wording", pr: 16 }, { date: "2026-12-15", who: "Ann Author", role: "author", summary: "Tidy" }] }),
      V("2026-11-12", "a", { added: 161, removed: 0 }),
    ] },
  ] };
  stub.s.books = [{ ...BOOK, domain: "a-book.pages.dev" }];
  await page.route("https://a-book.pages.dev/.well-known/history.json", (route) => route.fulfill({ json: HIST, headers: { "access-control-allow-origin": "*" } }));
  try {
    await signIn();
    await page.goto(`${origin}/#/a-book/history/${encodeURIComponent(CH1_PATH)}`);
    await page.getByRole("heading", { name: "Published versions" }).waitFor();
    const rows = page.locator(".tb-versions > .tb-vrow");
    assert.equal(await rows.count(), 3);
    assert.equal(await rows.nth(0).isVisible(), false, "minor versions hidden until asked for");
    const first = rows.nth(1);
    assert.match(await first.textContent(), /^16 Dec 2026Jo Reader Contributor, Ann Author AuthorPlainer wording\+1 more.*discussion.*\+3 \/ −1 words/);
    assert.equal(await first.getByRole("link", { name: "Read" }).getAttribute("href"), "https://a-book.pages.dev/chapters/chapter-01?version=2026-12-16");
    assert.equal(await first.getByRole("link", { name: "Changes" }).getAttribute("href"), "https://a-book.pages.dev/chapters/chapter-01?changes=2026-12-16");
    // Restore stays the authors' own: the revision screen, at that published version.
    assert.equal(await first.getByRole("link", { name: "Restore…" }).getAttribute("href"), `#/a-book/revision/${"b".repeat(40)}/${encodeURIComponent(CH1_PATH)}`);
    assert.equal(await rows.nth(2).locator(".tb-vrow-sum").textContent(), "First published");
    await page.getByLabel("Show minor changes").check();
    assert.equal(await rows.nth(0).isVisible(), true);
    // Every saved change is still listed below, as before.
    await page.getByRole("heading", { name: "Every saved change" }).waitFor();
  } finally {
    await page.unroute("https://a-book.pages.dev/.well-known/history.json");
  }
});

test("history: a page's, from the editor; Restore opens the old text in the editor, which saves it on the drafts as they are now", async () => {
  await signIn();
  await openEditor();
  await page.getByRole("link", { name: "History of this page" }).click();
  await page.getByRole("heading", { name: "History of “Chapter 1”" }).waitFor();
  assert.deepEqual(lastCall("author-history").query, { book: "a-book", path: CH1_PATH });
  await page.locator("ul.history:not(.proposed) > li a").nth(1).click();
  await page.getByRole("heading", { name: "What this change did to the page" }).waitFor();
  assert.equal(await page.locator(".diff del").first().textContent(), "first");
  // As track changes (the review's styling): struck red for removed, green for added, inside
  // the paragraph; unchanged paragraphs folded behind Show.
  const del = await page.locator(".diff del").first().evaluate((e) => [getComputedStyle(e).textDecorationLine, getComputedStyle(e).backgroundColor]);
  assert.equal(del[0], "line-through");
  assert.equal(await page.locator(".diff .line").filter({ has: page.locator("del") }).first().evaluate((p) => p.tagName), "P");
  const folds = await page.locator(".diff details.same > summary").allTextContents();
  for (const f of folds) assert.match(f, /^Show \d+ unchanged paragraphs?$/);
  await noFileNames();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByText("from its history").waitFor();
  await page.getByText(/^Draft saved/).waitFor();
  const sent = sends()[0];
  assert.equal(sent.base, HEAD, "on the drafts as they are now, not the old revision");
  assert.match(sent.files[0].text, /Some older text/);
});

test("history: a change that removed a page offers Bring it back, with its line in the reading order", async () => {
  await signIn();
  const sha = stub.s.history[0].sha;
  await page.route(`${origin}/fn/author-history?*`, (route) => route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": origin },
    body: JSON.stringify({ ...stub.s.history[0], message: "Remove “Rocks”", files: [], page: { path: "chapters/chapter-03.md", text: null, before: ROCKS } }) }));
  await page.goto(`${origin}/#/a-book/revision/${sha}/${encodeURIComponent("chapters/chapter-03.md")}`);
  await page.getByRole("button", { name: "Bring “Rocks” back" }).click();
  await page.getByText("“Rocks” is back in the drafts, at the end of the reading order.", { exact: false }).waitFor();
  const sent = sends()[0];
  assert.deepEqual(sent.files[0], { path: "chapters/chapter-03.md", text: ROCKS });
  assert.match(sent.files[1].text, /- \[\[chapters\/chapter-04\|Water\]\]\n- \[\[chapters\/chapter-03\|Rocks\]\]\n$/);
});

test("at 375px nothing scrolls sideways", async () => {
  await page.setViewportSize({ width: 375, height: 800 });
  await signIn();
  for (const hash of ["#/", "#/a-book", "#/a-book/drafts", `#/a-book/edit/${encodeURIComponent(CH1_PATH)}`, "#/a-book/import", "#/a-book/history"]) {
    await page.goto(`${origin}/${hash}`);
    await page.locator("h1").first().waitFor();
    await page.waitForLoadState("networkidle");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(overflow <= 0, `${hash} overflows by ${overflow}px`);
  }
});

test("privacy: the first-visit note, OK closes it for good; the footer links Privacy", async () => {
  await page.goto(`${origin}/`);
  await page.evaluate(() => {
    sessionStorage.setItem("show-privacy", "1");
    localStorage.removeItem("tb-privacy-ok");
  });
  await page.reload();
  const note = page.getByRole("region", { name: "Privacy" });
  await note.getByText("No tracking cookies. Margin comments are provided by Hypothes.is, which may set its own cookies.").waitFor();
  assert.equal(await note.getByRole("link", { name: "Privacy" }).getAttribute("href"), "https://confused4now.org/privacy");
  await note.getByRole("button", { name: "OK" }).click();
  assert.equal(await note.count(), 0);
  await page.reload();
  await page.locator("footer.site-foot").waitFor();
  assert.equal(await page.getByRole("region", { name: "Privacy" }).count(), 0);
  assert.equal(await page.locator("footer.site-foot").getByRole("link", { name: "Privacy" }).getAttribute("href"), "https://confused4now.org/privacy");
});

// --- writing new pages (9 Oct) ---------------------------------------------------------

test("new chapter: the title and where it goes; chapters/chapter-NN.md with a heading, in the Contents, one change, then the editor", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book`);
  await page.getByRole("link", { name: "New chapter" }).click();
  await page.locator("#new-title").fill("Rivers and lakes");
  await page.locator("#new-where").selectOption({ label: "After “Soils”" });
  await Promise.all([page.waitForResponse((r) => r.url().includes("author-send")), page.getByRole("button", { name: "Make the chapter" }).click()]);
  const sent = sends()[0];
  assert.equal(sent.message, "New chapter “Rivers and lakes”");
  assert.equal(sent.base, HEAD);
  assert.deepEqual(sent.files.map((f) => f.path), ["chapters/chapter-05.md", "index.md"]);
  assert.equal(sent.files[0].text, "# Rivers and lakes\n");
  assert.match(sent.files[1].text, /- \[\[chapters\/chapter-02\|Soils\]\]\n- \[\[chapters\/chapter-05\|Rivers and lakes\]\]\n- \[\[chapters\/chapter-01\|Chapter 1\]\]/);
  await page.waitForURL(`${origin}/#/a-book/edit/${encodeURIComponent("chapters/chapter-05.md")}`);
  await page.getByRole("tab", { name: "Edit" }).waitFor();
});

test("new concept page: into a folder the book has, or a new one; at the end of the Contents; then the editor", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/new/concept`);
  await page.locator("#new-title").fill("Realism");
  await page.getByRole("button", { name: "Make the concept page" }).click();
  await page.getByText("There is already a page called that in this folder.").waitFor();
  assert.equal(sends().length, 0);
  await page.locator("#new-title").fill("Emergence");
  await page.locator("#new-folder").selectOption({ label: "A new folder…" });
  await page.locator("#new-folder-name").fill("Key ideas");
  await Promise.all([page.waitForResponse((r) => r.url().includes("author-send")), page.getByRole("button", { name: "Make the concept page" }).click()]);
  const sent = sends()[0];
  assert.deepEqual(sent.files.map((f) => f.path), ["chapters/Key ideas/Emergence.md", "index.md"]);
  assert.equal(sent.files[0].text, "# Emergence\n");
  assert.match(sent.files[1].text, /- \[\[chapters\/Key ideas\/Emergence\|Emergence\]\]\n$/);
  assert.equal(sent.message, "New concept page “Emergence”");
  await page.waitForURL(`${origin}/#/a-book/edit/${encodeURIComponent("chapters/Key ideas/Emergence.md")}`);
});

test("add glossary term: from a chapter, the Glossary page as its own change in A–Z order; on the Glossary, into the text", async () => {
  await signIn();
  await openEditor();
  await page.getByRole("button", { name: "Add glossary term" }).click();
  await page.locator("#gloss-term").fill("Agency");
  await page.locator("#gloss-def").fill("the capacity to act");
  await Promise.all([page.waitForResponse((r) => r.url().includes("author-send")), page.getByRole("button", { name: "Add to the glossary" }).click()]);
  await page.getByText("“Agency” is in the glossary.").waitFor();
  const sent = sends().at(-1);
  assert.deepEqual(sent.files.map((f) => f.path), ["glossary.md"]);
  assert.equal(sent.files[0].text, "# Glossary\n\n## Agency\n\nThe capacity to act.\n");
  assert.equal(sent.message, "Add “Agency” to the glossary");

  const box = await openEditor("glossary.md");
  await page.getByRole("button", { name: "Add glossary term" }).click();
  await page.locator("#gloss-term").fill("Structure");
  await page.locator("#gloss-def").fill("What endures.");
  await page.getByRole("button", { name: "Add to the glossary" }).click();
  assert.match(await box.inputValue(), /## Structure\n\nWhat endures\.\n$/);
  await page.getByText(/^Draft saved \d\d:\d\d$/).waitFor();
});

test("credits: add an editor with an ORCID iD (checked), reorder the authors, saved to the drafts as one change", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/credits`);
  await page.getByRole("heading", { name: "Authors" }).waitFor();
  await page.getByRole("button", { name: "Add author" }).click();
  await page.getByLabel("Author 1: name").fill("Ann Author");
  await page.getByRole("button", { name: "Add author" }).click();
  await page.getByLabel("Author 2: name").fill("Bo Second");
  await page.locator(".credit-row").nth(1).getByRole("button", { name: "Up" }).click();
  await page.getByRole("button", { name: "Add editor" }).click();
  await page.getByLabel("Editor 1: name").fill("Ed Itor");
  await page.getByLabel("Editor 1: ORCID iD").fill("0000-0002-1825-0098");
  await page.getByRole("button", { name: "Save to the drafts" }).click();
  await page.getByText(/isn't an ORCID iD/).waitFor();
  assert.equal(sends().length, 0, "a wrong check digit sends nothing");
  await page.getByLabel("Editor 1: ORCID iD").fill("0000-0002-1825-0097");
  await page.getByLabel("Editor 1: GitHub username").fill("@ed-itor");
  await page.getByRole("button", { name: "Save to the drafts" }).click();
  await page.getByText("Saved to the drafts. Readers see it when you publish.").waitFor();
  assert.equal(sends().length, 1);
  const sent = sends()[0];
  assert.equal(sent.base, HEAD);
  assert.equal(sent.message, "Credits: the book's authors and editors");
  assert.equal(sent.files[0].path, "index.md");
  assert.match(sent.files[0].text, /^---\nauthors:\n  - "Bo Second"\n  - "Ann Author"\neditors:\n  - name: "Ed Itor"\n    orcid: "0000-0002-1825-0097"\n    github: "ed-itor"\n---\n\n# A Book of Things\n/);
});

test("credits: with ORCID switched off for the platform, no ORCID field; an iD already there is kept on save", async () => {
  await signIn();
  stub.s.registry = { ...structuredClone(REGISTRY), platform: { ...REGISTRY.platform, features: { orcid: false } } };
  const index = stub.s.bookFiles.get("index.md").toString("utf8");
  stub.s.bookFiles.set("index.md", Buffer.from(index.replace(/^/, '---\neditors:\n  - name: "Ed Itor"\n    orcid: "0000-0002-1825-0097"\n---\n')));
  await page.goto(`${origin}/#/a-book/credits`);
  await page.getByLabel("Editor 1: name").waitFor();
  assert.equal(await page.getByLabel(/ORCID/).count(), 0);
  assert.equal(await page.getByText(/ORCID/).count(), 0);
  await page.getByLabel("Editor 1: name").fill("Ed Itor-Smith");
  await page.getByRole("button", { name: "Save to the drafts" }).click();
  await page.getByText("Saved to the drafts. Readers see it when you publish.").waitFor();
  assert.match(sends().at(-1).files[0].text, /editors:\n  - name: "Ed Itor-Smith"\n    orcid: "0000-0002-1825-0097"\n/);
});

test("credits: a chapter's own authors and editors, said to replace the book's", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/credits`);
  await page.getByLabel("Credits for").selectOption({ label: "Chapter 1" });
  await page.getByText(/replace the book's for that chapter/).waitFor();
  await page.getByRole("button", { name: "Add author" }).click();
  await page.getByLabel("Author 1: name").fill("Cee Writer");
  await page.getByRole("button", { name: "Save to the drafts" }).click();
  await page.getByText("Saved to the drafts. Readers see it when you publish.").waitFor();
  const sent = sends()[0];
  assert.equal(sent.files[0].path, "chapters/chapter-01.md");
  assert.match(sent.files[0].text, /^---\nauthors:\n  - "Cee Writer"\n---\n\n# Chapter 1\n/);
});

// --- batch 2c ----------------------------------------------------------------------------------

test("history: Declined, with who proposed and declined it, the reason (or none recorded), Show changes and comments; add one, delete your own", async () => {
  await signIn();
  await page.goto(`${origin}/#/a-book/history`);
  await page.getByRole("heading", { name: "Declined (2)" }).waitFor();
  const first = page.locator("li.declined", { hasText: "A clearer opening" });
  await first.getByText("Declined · Proposed edit").waitFor();
  await first.getByText("Chapter One · Proposed by Jo Reader on 8 Oct 2026. Declined by Co Author on 9 Oct 2026.").or(first.getByText(/Proposed by Jo Reader on 8 Oct 2026\. Declined by Co Author on 9 Oct 2026\./)).first().waitFor();
  await first.getByText("We keep the original wording.").waitFor();
  await page.locator("li.declined", { hasText: "Make it weirder" }).getByText("No reason was recorded.").waitFor();
  // Show changes: the proposal's change, from the function's public history.
  await first.getByRole("button", { name: "Show changes" }).click();
  // As track changes: one paragraph, only the changed word marked.
  await first.locator(".diff .line", { hasText: "opening." }).waitFor();
  assert.deepEqual([await first.locator(".diff del").allTextContents(), await first.locator(".diff ins").allTextContents()], [["old"], ["proposed"]]);
  // Someone else's comment: no Delete. Add one: it shows, with Delete; delete it: gone.
  await first.getByText("Thanks, though.").waitFor();
  assert.equal(await first.getByRole("button", { name: "Delete" }).count(), 0);
  await first.getByRole("button", { name: "Add a comment" }).click();
  await first.getByLabel("Your comment").fill("We may revisit this next year.");
  await first.getByRole("button", { name: "Post comment" }).click();
  await page.getByText("Your comment was added.").waitFor();
  const again = page.locator("li.declined", { hasText: "A clearer opening" });
  await again.getByText("We may revisit this next year.").waitFor();
  assert.deepEqual(lastCall("author-act").body, { book: "a-book", action: "comment-add", number: 14, text: "We may revisit this next year." });
  await again.getByRole("button", { name: "Delete" }).click();
  await page.getByText("Your comment was deleted.").waitFor();
  assert.equal(await page.getByText("We may revisit this next year.").count(), 0);
  assert.deepEqual(lastCall("author-act").body, { book: "a-book", action: "comment-delete", number: 14, id: 901 });
});

test("where you're signed in: from the account menu, each browser with its last activity, this one marked; Sign out ends another", async () => {
  await signIn();
  await page.getByRole("button", { name: /^Account:/ }).click();
  await page.getByRole("menuitem", { name: "Where you're signed in" }).click();
  await page.getByRole("heading", { name: "Where you're signed in" }).waitFor();
  const rows = page.locator("ul.sessions > li");
  assert.equal(await rows.count(), 2);
  await rows.nth(0).getByText("This browser").waitFor();
  await rows.nth(1).getByText(/^Last active /).waitFor();
  await page.getByRole("button", { name: "Sign out Safari on iPhone" }).click();
  await page.getByText("Safari on iPhone is signed out.").waitFor();
  assert.equal(await page.locator("ul.sessions > li").count(), 1);
  assert.deepEqual(stub.s.own.filter((c) => c.path === "/api/sessions" && c.method === "POST").at(-1).body, { id: "2222222222222222" });
});

test("a new-browser alert's link: opening it changes nothing; its button signs out everywhere, once", async () => {
  await signIn();
  for (let i = 0; i < 2; i++) {
    if (i) await page.reload();
    else await page.goto(`${origin}/#/revoke/${"R".repeat(43)}`);
    await page.getByRole("heading", { name: "Wasn't you?" }).waitFor();
    await page.getByText(/signed in on Safari on iPhone/).waitFor();
  }
  assert.equal(stub.s.own.filter((c) => c.path === "/api/auth/revoke" && c.body.action === "confirm").length, 0, "nothing on opening");
  assert.equal(stub.s.session, true);
  await page.getByRole("button", { name: "Sign out everywhere" }).click();
  await page.getByText(/^Done: your account is signed out on every browser/).waitFor();
  assert.equal(stub.s.session, false);
  await page.reload();
  await page.getByRole("heading", { name: "This link has expired" }).waitFor();
});

test("suggestion: a rewritten paragraph shows word by word against the text it started from", async () => {
  await signIn();
  stub.s.suggestions[1] = { ...stub.s.suggestions[1], original: "The domains are three.", suggestion: "The domains are four." };
  await page.goto(`${origin}/#/a-book/suggestion/8`);
  const said = page.locator("blockquote.said").first();
  await said.locator("del", { hasText: "three." }).waitFor();
  assert.match(await said.locator("ins").textContent(), /four\./);
  assert.match(await said.textContent(), /^The domains are /);
});

// --- Review all in chapter: track changes in the running text --------------------------------

const edit = (id) => page.locator(`.rv-text .rv-edit[data-id="${id}"]`).first();
const bare = (t) => t.replace(/\[(?:removed|added): |\]/g, "").trim();
const JO = "Edit ¶2 of Soils: Tighten the soil chapter";
async function openReview() {
  await signIn();
  await page.goto(`${origin}/#/a-book/drafts`);
  await page.locator('.drafts-row[data-row="chapters/chapter-02.md"]').getByRole("link", { name: "Review" }).click();
  await page.getByRole("heading", { name: "Review: Soils" }).waitFor();
  await page.locator(".rv-text .rv-edit").first().waitFor();
}

test("review: one continuous text as the book site renders it, every edit inline with a box before it; no rule, no file names", async () => {
  await openReview();
  assert.equal(stub.s.requests.filter((r) => r.endpoint === "author-read" && r.query.what === "review").length, 4);
  assert.equal(await page.locator(".rv-summary").innerText(), "4 suggestions, 5 notes · 7 to decide below");
  // A paragraph wrapped over two lines in the source is one paragraph, as on the book site.
  const blocks = await page.locator(".rv-text").evaluate((t) => [...t.children].filter((n) => /^(P|H\d)$/.test(n.nodeName) && n.textContent.trim()).map((n) => n.textContent.replace(/\[(?:removed|added): |\]/g, "")));
  assert.equal(blocks.length, 6);
  assert.match(blocks[1], /^Soil forms\s+very\s?slowly from weathered rock\s+and living things over many years\.$/);
  const text = await page.locator(".rv-text").innerText();
  for (const s of ["Chapter 2: Soils", "Soil forms", "A soil profile", "Clay soils hold", "Farmers", "Erosion can"]) assert.equal(text.split(s).length - 1, 1, `${s} once`);
  assert.equal(await page.locator(".rv-text .rv-hunk, .rv-text .three-way, .rv-text .card").count(), 0);
  const shownIds = await page.locator(".rv-text .rv-edit").evaluateAll((es) => [...new Set(es.map((e) => e.dataset.id))]);
  assert.deepEqual(shownIds.sort(), ["i31", "p21-t26svd", "p21-wyy2li-old", "p21-yyge7x", "p23-20vndj"]);
  assert.equal(await page.locator(".rv-text p .rv-edit > input.rv-tick:first-child").count(), 5);
  assert.equal(await page.locator(".rv-text .rv-tick:checked").count(), 0, "nothing ticked");
  // No rule beside paragraphs with edits: the marks are enough.
  assert.equal(await page.locator(".rv-text p").filter({ has: page.locator('.rv-edit[data-id="i31"]') }).evaluate((p) => getComputedStyle(p, "::before").content), "none");
  // No file names anywhere on the screen, nor in a popover.
  await edit("p21-t26svd").locator("ins").hover({ position: { x: 3, y: 6 } });
  await page.locator(".rv-pop").waitFor();
  assert.match(await page.locator(".rv-pop .rv-pop-title").innerText(), new RegExp(`^${JO}$`));
  assert.doesNotMatch(await page.locator("main").innerText() + await page.locator(".rv-pop").innerText(), /\.md\b|chapter-0\d/);
  // The bar: Tick all leaves the older-version edit alone.
  await page.mouse.move(5, 5);
  assert.equal(await page.locator(".rv-bar .publish-reason").innerText(), "Tick an edit, or edit a paragraph, to save.");
  await page.getByRole("button", { name: "Tick all", exact: true }).click();
  assert.equal(await page.locator(".rv-count").innerText(), "4 ticked");
  assert.ok(!(await edit("p21-wyy2li-old").locator(".rv-tick").isChecked()));
  await page.getByRole("button", { name: "Untick all" }).click();
  assert.equal(await page.locator(".rv-count").innerText(), "0 ticked");
});

test("review: Still to decide lists what the summary counts, before any accept, each with its actions", async () => {
  await openReview();
  const left = page.locator(".rv-left > ul > li");
  assert.deepEqual((await left.allInnerTexts()).map((t) => t.split("\n")[0]), [
    `Change 3 of 3 in “${JO}” — Jo Reader (made on an older version)`,
    "Proposed edit “Clay and sand” — Sam Lee (an alternative to the one shown)",
    "Note — Grace (a note to the authors)",
    "Note — Lin (a note to the authors)",
    "Note — Max (a note to the authors)",
    "Note — Kim (a note to the authors)",
    "Note — Pat (a note to the authors)",
  ]);
  assert.equal(await page.getByRole("heading", { name: "Still to decide (7)" }).count(), 1);
  // A part can't be declined alone before anything of it is accepted.
  assert.equal(await left.nth(0).getByRole("button", { name: "Decline the whole proposal…" }).count(), 1);
  for (let k = 0; k < 7; k++) {
    assert.equal(await left.nth(k).getByRole("button", { name: "Keep open" }).count(), 1);
    assert.equal(await left.nth(k).getByRole("button", { name: "Open in editor" }).count(), 1);
  }
  // Switching to Sam's alternative moves Jo's clay edit into the list instead.
  await edit("p21-yyge7x").locator(".rv-alts").click();
  await page.locator(".rv-pop").getByRole("button", { name: "Show Sam Lee's instead" }).click();
  assert.match(await left.nth(0).innerText(), /Change 2 of 3 .* \(an alternative to the one shown\)/);
  // Declining a note: the reason is required; the view is read again without it.
  await left.nth(3).getByRole("button", { name: "Decline…" }).click();
  await left.nth(3).getByRole("textbox").fill("Not this chapter's job.");
  await left.nth(3).getByRole("button", { name: "Decline", exact: true }).click();
  await page.getByText("Declined: your reason is posted").first().waitFor();
  assert.deepEqual(lastCall("author-act", (r) => r.body?.action === "suggestion-decline").body, { book: "a-book", action: "suggestion-decline", number: 33, reason: "Not this chapter's job." });
});

test("review: a note and its passage show each other — the quoted words for a while, the note from the passage", async () => {
  await openReview();
  assert.equal(await page.locator(".rv-chapter-notes li").count(), 3, "three chapter notes at first");
  await page.getByRole("button", { name: "Show 1 more" }).click();
  assert.deepEqual(await page.locator(".rv-chapter-notes li").allInnerTexts(), [
    "Lin: A diagram of a soil profile would help the whole chapter.", "Max: Could the chapter open with a photo?",
    "Kim: A short glossary box at the end would help.", "Pat: Please add further reading."]);
  const side = page.locator(".rv-margin-note");
  assert.match(await side.innerText(), /Grace Which farmers\?/);
  // The note's quote in the text, marked, not colour alone (underlined), and gone after about 2 s.
  await side.hover();
  const mark = page.locator(".rv-text mark.rv-flash");
  await mark.first().waitFor();
  assert.equal((await mark.allTextContents()).join(""), "test their soil every few");
  assert.match(await mark.first().evaluate((m) => getComputedStyle(m).textDecorationLine), /underline/);
  await mark.first().waitFor({ state: "detached", timeout: 4000 });
  assert.match(await page.locator(".rv-text p").filter({ hasText: "Farmers" }).textContent(), /test their soil every/, "the text is whole again");
  // The passage shows its note.
  await page.mouse.move(5, 5);
  await page.locator(".rv-text p").filter({ hasText: "Farmers" }).hover({ position: { x: 5, y: 5 } });
  await page.locator(".rv-margin-note.rv-flash-note").waitFor();
});

test("review: an anchored note keeps its words marked, resolves from the margin; a changed one shows what it was about", async () => {
  const v = structuredClone(REVIEW.view);
  // Grace's note on its words (the second "soil" would be nth 1; here the only one), Lin's on words since gone.
  v.notes[0] = { item: "i32", at: 5, nth: 0, text: "Which farmers? A source would help here.", quote: "test their soil", anchored: true };
  v.notes[1] = { item: "i33", at: -1, text: "A diagram here?", quote: "fifty years", changed: { text: "Soil forms slowly, over fifty years.", exact: "fifty years", prefix: "slowly, over " } };
  stub.s.review = v;
  await openReview();
  const hl = page.locator(".rv-text mark.rv-note-hl");
  await hl.first().waitFor();
  assert.equal((await hl.allTextContents()).join(""), "test their soil");
  const box = page.locator(".rv-margin-note").first();
  assert.equal(await box.getByRole("link", { name: "View on GitHub ↗" }).count(), 1);
  // The changed note, first in the list above the text: its words then, in bold.
  const changed = page.locator(".rv-chapter-notes li").first();
  assert.match((await changed.innerText()).replace(/\n+/g, "\n"), /^Lin: A diagram here\?\nThe text has changed since this comment\. What it was about, then:\nSoil forms slowly, over fifty years\.\nResolve\nDecline…/);
  assert.equal(await changed.locator("blockquote strong").textContent(), "fifty years");
  await box.getByRole("button", { name: "Resolve" }).click();
  await page.getByText("Resolved: the reader is thanked and credited.").first().waitFor();
  assert.deepEqual(lastCall("author-act", (r) => r.body?.action === "note-resolve").body, { book: "a-book", action: "note-resolve", number: 32 });
});

test("review: the popover's title opens the proposal's own page; Back returns to the same place with the same ticks", async () => {
  stub.s.changes.push({ number: 21, who: "reader-bot", title: "Edit ¶2 of chapter-02.md: Tighten the soil chapter", when: new Date().toISOString(), url: "https://github.com/someone/a-book/pull/21", path: "chapters/chapter-02.md", choices: CHOICES });
  await page.setViewportSize({ width: 1100, height: 500 });
  await openReview();
  await edit("p23-20vndj").locator(".rv-tick").check();
  await edit("p21-wyy2li-old").scrollIntoViewIfNeeded();
  const y = await page.evaluate(() => window.scrollY);
  assert.ok(y > 0);
  // Clicking the words opens the popover, not the page.
  await edit("p21-wyy2li-old").locator("del").first().click({ position: { x: 3, y: 6 } });
  assert.match(page.url(), /#\/a-book\/review\//);
  const pop = page.locator(".rv-pop");
  assert.equal(await pop.getByRole("link", { name: "View on GitHub" }).getAttribute("href"), "https://github.com/someone/a-book/pull/21");
  await pop.getByRole("link", { name: JO }).click();
  await page.waitForURL(/#\/a-book\/proposal\/21$/);
  await page.getByRole("heading", { name: JO }).waitFor();
  assert.match(await page.locator("main").innerText(), /From Jo Reader, .*, on “Soils”\./);
  assert.match(await page.locator("main").innerText(), /Small fixes to wording through the chapter\./);
  assert.equal(await page.locator(".proposal-change").count(), 3);
  assert.equal(await page.locator(".proposal-change .three-way").count(), 1);
  // Read-only: it is accepted or declined in the review, at this proposal.
  assert.equal(await page.getByRole("link", { name: "Review it in the page" }).getAttribute("href"), `#/a-book/review/${encodeURIComponent("chapters/chapter-02.md")}/change/21`);
  assert.equal(await page.getByRole("button", { name: /^(Accept|Decline|Use the)/ }).count(), 0);
  assert.doesNotMatch(await page.locator("main").innerText(), /\.md\b/);
  await page.getByRole("link", { name: "← Back to the chapter review" }).click();
  await edit("p23-20vndj").waitFor();
  assert.ok(await edit("p23-20vndj").locator(".rv-tick").isChecked(), "the tick kept");
  await page.waitForFunction((y0) => Math.abs(window.scrollY - y0) < 40, y);
});

const REVIEW_AT = (n) => `${origin}/#/a-book/review/${encodeURIComponent("chapters/chapter-02.md")}/change/${n}`;

test("review: opened at one suggestion from a list elsewhere — its words in view, its popover open with Accept and edit and Decline", async () => {
  await signIn();
  await page.goto(REVIEW_AT(23));
  const pop = page.locator(".rv-pop");
  await pop.getByRole("button", { name: "Accept and edit" }).waitFor();
  await pop.getByRole("button", { name: "Decline…" }).waitFor();
  assert.ok(await edit("p23-20vndj").evaluate((e) => e.classList.contains("rv-target")));
  assert.ok(await edit("p23-20vndj").isVisible());
  assert.match(await page.locator(".rv-what").innerText(), /Accept puts the change into this chapter's draft \(not yet published\) and thanks the reader\.\n+Decline leaves the text as it is/);
  // A note opens at its place in the text too.
  await page.goto(REVIEW_AT(32));
  await page.locator(".rv-pop").getByRole("button", { name: "Resolve" }).waitFor();
});

test("review: Accept and edit ticks a suggestion and opens its paragraph with the caret on its words; the corrected text is saved with it, credited, in one write", async () => {
  try {
    await signIn();
    await page.goto(REVIEW_AT(21));
    await page.locator(".rv-pop").getByRole("button", { name: "Accept and edit" }).click();
    const ta = page.locator(".rv-editor-text");
    await ta.waitFor();
    // The caret on the words the suggestion changed: correct them in place.
    assert.equal(await ta.evaluate((t) => t.value.slice(t.selectionStart, t.selectionEnd)), "very ");
    await page.keyboard.type("really ");
    await page.locator(".rv-editor").getByRole("button", { name: "Save" }).click();
    await page.getByRole("button", { name: "Save to drafts: 1 accepted, 1 paragraph edited" }).click();
    await page.getByRole("heading", { name: "Accepted" }).waitFor();
    const call = lastCall("author-act", (r) => r.body?.action === "review-accept").body;
    assert.deepEqual(call.hunks, ["p21-t26svd"], "accepted (the reader credited)");
    assert.equal(call.edits.length, 1);
    assert.match(call.edits[0].text, /^Soil forms really slowly from weathered rock/);
  } finally {
    await forgetEdits();
  }
});

test("review: Decline from the popover needs a reason; one made on an older version can be declined as outdated", async () => {
  await signIn();
  await page.goto(REVIEW_AT(23));
  const pop = page.locator(".rv-pop");
  await pop.getByRole("button", { name: "Decline…" }).click();
  await pop.getByLabel("Why is this being declined?").fill("The chapter already says this in ¶4.");
  await pop.getByRole("button", { name: "Decline", exact: true }).click();
  await pop.getByText(/^Declined: your reason is posted/).waitFor();
  assert.deepEqual(lastCall("author-act").body, { book: "a-book", action: "change-decline", number: 23, reason: "The chapter already says this in ¶4." });
  await page.goto(REVIEW_AT(21));
  await edit("p21-wyy2li-old").locator("del").first().click({ position: { x: 3, y: 6 } });
  await page.locator(".rv-pop").getByRole("button", { name: "Decline as outdated" }).click();
  await page.waitForFunction(() => document.querySelector(".rv-pop")?.textContent.includes("Declined as outdated"));
  assert.deepEqual(lastCall("author-act").body, { book: "a-book", action: "change-decline", number: 21, reason: "The paragraph has changed since this suggestion was made, so it no longer applies as written." });
});

test("review at phone width: a suggestion's popover with Accept and edit and Decline fits, nothing scrolls sideways", async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn();
  await page.goto(REVIEW_AT(21));
  const pop = page.locator(".rv-pop");
  await pop.getByRole("button", { name: "Accept and edit" }).waitFor();
  const box = await pop.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, `popover inside the screen (${Math.round(box.x)}–${Math.round(box.x + box.width)})`);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
});

test("review typography is the book site's (remark-smartypants): curly quotes, -- as an em dash, ... as an ellipsis; code left alone", async () => {
  const cdn = [];
  page.on("request", (r) => /cdn\.jsdelivr\.net/.test(r.url()) && cdn.push(r.url()));
  await signIn();
  const out = await page.evaluate(async () => {
    const { smarten } = await import("/lib/screens-review.js");
    const div = document.createElement("div");
    div.innerHTML = '<p>"Quoted" words, the Human--Environment link... it\'s the \'80s; <em>"emphasis"</em> <code>a--b "c"</code></p><h2>"Heading"</h2>';
    await smarten([div]);
    return [div.querySelector("p").textContent, div.querySelector("h2").textContent];
  });
  // A heading doesn't start the text afresh in remark-smartypants 3.0.2 (the book site's), so
  // its opening quote follows the paragraph's last character, as the book shows it.
  assert.deepEqual(out, ["“Quoted” words, the Human—Environment link… it’s the ’80s; “emphasis” a--b \"c\"", out[1]]);
  assert.match(out[1], /^[“”]Heading”$/);
  // From this site: nothing from jsDelivr for it.
  assert.deepEqual(cdn, []);
  assert.ok(await page.evaluate(() => performance.getEntriesByType("resource").some((e) => e.name.endsWith("/vendor/smartypants.js"))));
});

test("review: a chapter with nothing to tick — one plain line, no bar, no red warning", async () => {
  stub.s.review = REVIEW.quiet;
  await signIn();
  await page.goto(`${origin}/#/a-book/review/chapters%2Fchapter-02.md`);
  await page.locator(".rv-quiet").waitFor();
  assert.equal(await page.locator(".rv-quiet").innerText(), "Nothing to tick here; 2 items to decide below.");
  assert.equal(await page.locator(".rv-bar, .publish-reason").count(), 0);
  assert.equal(await page.locator(".rv-left > ul > li").count(), 2);
});

test("review: who and why on hover and on tap; an older-version edit inline, dotted and marked, with Compare; alternatives switch", async () => {
  await openReview();
  await edit("p21-t26svd").locator("ins").hover({ position: { x: 3, y: 6 } });
  const pop = page.locator(".rv-pop");
  await pop.waitFor();
  assert.match(await pop.innerText(), new RegExp(`Jo Reader · part 1 of 3\\s+${JO}\\s+Small fixes to wording through the chapter\\.`));
  await page.mouse.move(5, 5);
  await pop.waitFor({ state: "hidden" });
  const old = edit("p21-wyy2li-old");
  assert.equal(await old.locator(".rv-old-mark").innerText(), "OLDER VERSION");
  assert.equal(await old.locator("ins").first().evaluate((n) => getComputedStyle(n).textDecorationStyle), "dotted");
  await old.locator("del").first().click({ position: { x: 3, y: 6 } });
  await pop.waitFor();
  assert.match(await pop.innerText(), /Made on an older version of this paragraph/);
  await pop.getByRole("button", { name: "Compare" }).click();
  assert.equal(await pop.locator(".three-way .col").count(), 3);
  await page.keyboard.press("Escape");
  await pop.waitFor({ state: "hidden" });
  const clay = edit("p21-yyge7x");
  assert.equal(await clay.locator(".rv-alts").innerText(), "1 ALTERNATIVE");
  await clay.locator(".rv-tick").check();
  await clay.locator(".rv-alts").click();
  await pop.getByRole("button", { name: "Show Sam Lee's instead" }).click();
  await edit("p22-vffdtv").waitFor();
  assert.equal(await page.locator('.rv-text .rv-edit[data-id="p21-yyge7x"]').count(), 0);
  assert.ok(!(await edit("p22-vffdtv").locator(".rv-tick").isChecked()), "switching unticks");
  assert.equal((await page.locator(".rv-text").innerText()).split("Clay soils hold").length - 1, 1);
});

test("review: a batch with the older-version edit; Still to decide afterwards lists the rest, declines with a reason, keeps open", async () => {
  await openReview();
  for (const id of ["p21-t26svd", "p21-wyy2li-old", "p23-20vndj", "i31"]) await edit(id).locator(".rv-tick").check();
  await edit("p21-yyge7x").locator(".rv-alts").click();
  await page.locator(".rv-pop").getByRole("button", { name: "Show Sam Lee's instead" }).click();
  await edit("p22-vffdtv").locator(".rv-tick").check();
  await page.getByRole("button", { name: "Save to drafts: 5 accepted, 0 paragraphs edited" }).click();
  await page.getByRole("heading", { name: "Accepted" }).waitFor();
  const sent = lastCall("author-act", (r) => r.body?.action === "review-accept").body;
  assert.deepEqual([...sent.hunks].sort(), ["i31", "p21-t26svd", "p21-wyy2li-old", "p22-vffdtv", "p23-20vndj"]);
  const left = page.locator(".rv-left > ul > li");
  assert.equal((await left.allInnerTexts())[0].split("\n")[0], `Change 2 of 3 in “${JO}” — Jo Reader (not ticked)`);
  assert.equal(await left.count(), 6);
  await left.nth(0).getByRole("button", { name: "Decline…" }).click();
  await left.nth(0).getByRole("textbox").fill("We prefer the semicolon here.");
  await left.nth(0).getByRole("button", { name: "Decline", exact: true }).click();
  await left.nth(0).getByText("Declined: your reason is posted on the proposal").waitFor();
  await left.nth(1).getByRole("button", { name: "Keep open" }).click();
  await left.nth(1).getByText("Kept open").waitFor();
});

test("review: the drafts moved meanwhile — redrawn on them, ticks still good kept, the rest named, nothing claimed", async () => {
  await openReview();
  await edit("p21-t26svd").locator(".rv-tick").check();
  await edit("p23-20vndj").locator(".rv-tick").check();
  stub.s.reviewAnswers.push([409, { error: "review moved", userMessage: "The drafts changed while you were reviewing, so nothing was accepted. The review has been brought up to date.",
    view: REVIEW.moved, kept: ["p23-20vndj"], invalid: [{ id: "p21-t26svd", why: "its paragraph changed in the drafts since" }] }]);
  await page.getByRole("button", { name: "Save to drafts: 2 accepted, 0 paragraphs edited" }).click();
  await page.getByText("The drafts changed while you were reviewing").waitFor();
  assert.match(await page.locator(".note.warn").innerText(), /No longer ticked: Jo Reader's edit \(part 1 of 3\): its paragraph changed in the drafts since\./);
  assert.ok(await edit("p23-20vndj").locator(".rv-tick").isChecked());
  assert.equal(await page.getByRole("heading", { name: "Accepted" }).count(), 0);
  await page.getByRole("button", { name: "Save to drafts: 1 accepted, 0 paragraphs edited" }).click();
  await page.getByRole("heading", { name: "Accepted" }).waitFor();
  assert.equal(lastCall("author-act", (r) => r.body?.action === "review-accept").body.drafts, REVIEW.moved.drafts);
});

// --- the author's own paragraph edits in the review ------------------------------------------------

const block = (words) => page.locator(".rv-text .rv-block").filter({ hasText: words }).first();
const CLAY = "Clay soils hold water; sandy soils drain fast.";
/** No edits left in this browser, and nothing asking before the next test navigates. */
const forgetEdits = () => page.evaluate(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("tb-review-edits:")) localStorage.removeItem(k); });
async function editBlock(words) {
  await block(words).hover({ position: { x: 20, y: 6 } });
  await page.locator(".rv-pencil-edit").click();
  return page.locator(".rv-editor-text");
}

test("review: edit a paragraph — pencil on hover, the editor at the text's font and width, saved with two ticked edits as one drafts commit", async () => {
  try {
    await openReview();
    await edit("p21-t26svd").locator(".rv-tick").check();
    await edit("i31").locator(".rv-tick").check();
    const ta = await editBlock("Clay soils hold");
    assert.equal(await ta.inputValue(), CLAY);
    const [font, width] = await page.evaluate(() => {
      const t = document.querySelector(".rv-editor-text");
      const p = document.querySelector(".rv-text p");
      return [getComputedStyle(t).fontFamily === getComputedStyle(p).fontFamily && getComputedStyle(t).fontSize === getComputedStyle(p).fontSize, Math.abs(t.getBoundingClientRect().width - p.getBoundingClientRect().width)];
    });
    assert.ok(font, "same font");
    assert.ok(width < 2, `same width (${width})`);
    await ta.fill("Clay soils hold water, and sandy soils let it drain away fast.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const mine = page.locator(".rv-text .rv-mine");
    await mine.first().waitFor();
    assert.equal(await page.locator(".rv-mine-mark").innerText(), "YOUR EDIT");
    assert.equal(await page.locator(".rv-text .rv-mine .rv-tick").count(), 0, "no checkbox");
    assert.equal(await mine.locator("ins").first().evaluate((n) => getComputedStyle(n).textDecorationStyle), "double");
    // Suggestions in that paragraph aren't in the text any more: they wait below.
    assert.equal(await page.locator('.rv-text .rv-edit[data-id="p21-yyge7x"], .rv-text .rv-edit[data-id="p22-vffdtv"]').count(), 0);
    const left = await page.locator(".rv-left > ul > li").allInnerTexts();
    assert.equal(left.filter((t) => /made on an older version: you edited its paragraph/.test(t.split("\n")[0])).length, 2, left.join("|"));
    const go = page.getByRole("button", { name: "Save to drafts: 2 accepted, 1 paragraph edited" });
    await go.click();
    await page.getByRole("heading", { name: "Accepted" }).waitFor();
    const calls = stub.s.requests.filter((r) => r.endpoint === "author-act" && r.body?.action === "review-accept");
    assert.equal(calls.length, 1, "one save, one commit");
    assert.deepEqual([...calls[0].body.hunks].sort(), ["i31", "p21-t26svd"]);
    assert.deepEqual(calls[0].body.edits, [{ at: 4, end: 5, orig: `${CLAY}\n\n`, text: "Clay soils hold water, and sandy soils let it drain away fast." }]);
    // Still to decide afterwards: the two in the paragraph, as made on an older version.
    const after = (await page.locator(".rv-left > ul > li").allInnerTexts()).map((t) => t.split("\n")[0]);
    assert.ok(after.includes("Proposed edit “Clay and sand” — Sam Lee (made on an older version)"), after.join("|"));
    await page.locator(".rv-publish").getByRole("button", { name: "Publish this chapter" }).waitFor();
    assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("tb-review-edits:")).length), 0, "nothing left to keep");
  } finally {
    await forgetEdits();
  }
});

test("review: a ticked edit inside an edited paragraph is still accepted; Esc cancels; the edit survives a reload; leaving asks first", async () => {
  try {
    await openReview();
    await edit("p23-20vndj").locator(".rv-tick").check();
    // The keyboard: a paragraph takes focus, Enter opens its editor, Esc cancels.
    await page.keyboard.press("Shift");
    await block("Farmers").focus();
    await page.locator(".rv-pencil").waitFor();
    await page.keyboard.press("Enter");
    const ta = page.locator(".rv-editor-text");
    const ticked = await ta.inputValue();
    assert.match(ticked, /^Farmers should test their soil/, "begun from the ticked edit");
    await page.keyboard.press("Escape");
    await ta.waitFor({ state: "detached" });
    assert.ok(await block("Farmers").isVisible());
    await block("Farmers").focus();
    await page.keyboard.press("Enter");
    await ta.fill(`${ticked} Twice a year is better.`);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("button", { name: "Save to drafts: 1 accepted, 1 paragraph edited" }).waitFor();
    // Any question on leaving: yes, unless the test says no.
    let stay = false;
    const asked = [];
    page.on("dialog", (d) => {
      asked.push(d.message());
      return stay ? d.dismiss() : d.accept();
    });
    // A reload keeps it, and its ticked edit.
    await page.reload();
    await page.locator(".rv-text .rv-mine").first().waitFor();
    await page.getByRole("button", { name: "Save to drafts: 1 accepted, 1 paragraph edited" }).waitFor();
    // An editor open with typing in it comes back too.
    const ta2 = await editBlock("A soil profile");
    await ta2.fill("A soil profile has layers.");
    await page.reload();
    assert.equal(await page.locator(".rv-editor-text").inputValue(), "A soil profile has layers.");
    await page.getByRole("button", { name: "Cancel" }).click();
    // Going elsewhere in the site asks; staying keeps the page.
    stay = true;
    await page.evaluate(() => { location.hash = "#/a-book/history"; });
    await page.waitForFunction(() => location.hash.includes("/review/"));
    assert.match(asked.at(-1), /aren't saved to the drafts yet/);
    stay = false;
    assert.ok(await page.locator(".rv-text .rv-mine").first().isVisible());
    await page.getByRole("button", { name: "Save to drafts: 1 accepted, 1 paragraph edited" }).click();
    await page.getByRole("heading", { name: "Accepted" }).waitFor();
    const sent = lastCall("author-act", (r) => r.body?.action === "review-accept").body;
    assert.deepEqual(sent.hunks, ["p23-20vndj"], "accepted, with credit");
    assert.equal(sent.edits.length, 1);
    assert.match(sent.edits[0].text, /Twice a year is better\.$/);
  } finally {
    await forgetEdits();
  }
});

test("review: an edit with a formatting problem isn't saved; headings and two paragraphs stay in the chapter editor; add a paragraph after", async () => {
  try {
    await openReview();
    let ta = await editBlock("Clay soils hold");
    await ta.fill("## A heading");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Headings are added in the chapter editor, not here.").waitFor();
    await ta.fill("One.\n\nTwo.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("One paragraph at a time", { exact: false }).waitFor();
    await ta.fill(`${CLAY} ![](../assets/chapter-02/image1.png)`);
    await page.getByRole("button", { name: "Save", exact: true }).click();
    // A new paragraph after this one, after an edit higher up was saved.
    await block("Farmers").hover({ position: { x: 20, y: 6 } });
    await page.locator(".rv-pencil-add").click();
    ta = page.locator(".rv-editor-text");
    assert.equal(await ta.inputValue(), "");
    await ta.fill("Compost helps every soil.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const go = page.getByRole("button", { name: "Save to drafts: 0 accepted, 2 paragraphs edited" });
    await go.click();
    await page.getByText("A paragraph you edited needs a formatting fix before it can be saved", { exact: false }).waitFor();
    assert.equal(stub.s.requests.filter((r) => r.endpoint === "author-act" && r.body?.action === "review-accept").length, 0, "nothing sent");
  } finally {
    await forgetEdits();
  }
});

test("review: the drafts moved during a review edit — the edit is put where its paragraph is now, or kept aside, never written over newer text", async () => {
  try {
    await openReview();
    await edit("p23-20vndj").locator(".rv-tick").check();
    let ta = await editBlock("Clay soils hold");
    await ta.fill("Clay soils hold water, and sandy soils let it drain away fast.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    ta = await editBlock("Soil forms");
    await ta.fill("Soil forms over centuries.");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const moved = REVIEW.moved.paragraphs;
    stub.s.reviewAnswers.push([409, { error: "review moved", userMessage: "The drafts changed while you were reviewing, so nothing was accepted. The review has been brought up to date.",
      view: REVIEW.moved, kept: ["p23-20vndj"], invalid: [] }]);
    await page.getByRole("button", { name: "Save to drafts: 1 accepted, 2 paragraphs edited" }).click();
    await page.getByText("The drafts changed while you were reviewing").waitFor();
    // What moved and what didn't decides it: an edit whose paragraph reads the same is kept.
    const same = (orig) => moved.some((_, k) => moved.slice(k, k + orig.n).join("") === orig.text);
    const clayKept = same({ n: 1, text: `${CLAY}\n\n` });
    const soilKept = same({ n: 2, text: "Soil forms slowly from weathered rock\nand living things over many years.\n\n" });
    const n = Number(clayKept) + Number(soilKept);
    assert.ok(n < 2, "the fixture moves one of them");
    await page.getByRole("button", { name: `Save to drafts: 1 accepted, ${n === 1 ? "1 paragraph" : `${n} paragraphs`} edited` }).waitFor();
    if (n < 2) {
      await page.getByText("couldn't be put back", { exact: false }).waitFor();
      const kept = await page.locator(".rv-lost textarea").evaluateAll((ts) => ts.map((t) => t.value));
      assert.ok(kept.some((t) => /Soil forms over centuries\.|drain away fast/.test(t)), kept.join("|"));
    }
    assert.equal(stub.s.requests.filter((r) => r.endpoint === "author-act" && r.body?.action === "review-accept").length, 1);
  } finally {
    await forgetEdits();
  }
});

test("review on a phone (360 px): one column, no sideways scrolling; tap an edit or a note marker for its popover; the bar on screen", async () => {
  // A touch screen: taps, not clicks.
  const phone = await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true });
  await stub.install(phone);
  const desk = page;
  page = await phone.newPage();
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => localStorage.setItem("tb-privacy-ok", "1"));
  try {
    await phoneReview();
  } finally {
    await phone.close();
    page = desk;
  }
});
async function phoneReview() {
  await openReview();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no horizontal scroll");
  assert.ok(await page.locator(".rv-margin").isHidden());
  // Tapping a note's marker: its note, and its words marked in the text.
  await page.locator(".rv-text .rv-note-mark").evaluate((n) => n.scrollIntoView({ block: "center" }));
  await page.locator(".rv-text .rv-note-mark").tap();
  const pop = page.locator(".rv-pop");
  await pop.waitFor();
  assert.match(await pop.innerText(), /Grace · note to the authors\s+Which farmers\?/);
  await page.locator(".rv-text mark.rv-flash").first().waitFor();
  const box = await pop.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 360, JSON.stringify(box));
  await page.locator(".rv-summary").tap();
  await pop.waitFor({ state: "hidden" });
  await edit("p23-20vndj").locator("ins").first().tap({ position: { x: 14, y: 6 } });
  assert.match(await pop.innerText(), /Ann Smith/);
  await pop.getByRole("button", { name: "Tick this edit", exact: true }).tap();
  assert.ok(await edit("p23-20vndj").locator(".rv-tick").isChecked());
  const bar = await page.locator(".rv-bar").boundingBox();
  assert.ok(bar.x >= 0 && bar.x + bar.width <= 360 && bar.y + bar.height <= 740 + 1, JSON.stringify(bar));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "still none with the popover open");
  // Tapping a paragraph outside an edit mark: Edit this paragraph, in place, still one column.
  await page.locator(".rv-summary").tap();
  const at = await block("A soil profile").evaluate((b) => {
    b.scrollIntoView({ block: "center" });
    const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT, { acceptNode: (n) => n.textContent.trim() && !n.parentElement.closest(".rv-edit, .rv-note-mark, mark") ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP });
    const r = document.createRange();
    r.selectNodeContents(w.nextNode());
    const q = r.getClientRects()[0];
    return { x: q.left + 4, y: q.top + q.height / 2 };
  });
  await page.touchscreen.tap(at.x, at.y);
  assert.ok(await page.locator(".rv-pencil").isHidden(), "no hover pencil on a phone");
  await pop.getByRole("button", { name: "Edit this paragraph" }).tap();
  const ta = page.locator(".rv-editor-text");
  await ta.waitFor();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "none with the editor open");
  await page.getByRole("button", { name: "Cancel" }).tap();
}

test("history: a review's one change lists each item it accepted on its own line", async () => {
  stub.s.history[0] = { ...stub.s.history[0], message: "Accept 2 reader suggestions on chapter-02", accepted: [
    { number: 21, kind: "edit", title: "Tighten the soil chapter", who: "Jo Reader", part: "1 of 3" },
    { number: 31, kind: "suggestion", title: "", who: "Ada", part: null },
  ] };
  await signIn();
  await page.goto(`${origin}/#/a-book/history`);
  const items = page.locator(".accepted-items li");
  await items.first().waitFor();
  assert.deepEqual(await items.allInnerTexts(), ["Accepted #21 proposed edit “Tighten the soil chapter” — Jo Reader (1 of 3 changes)", "Accepted #31 suggestion — Ada"]);
});
