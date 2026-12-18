// The author site's backend (functions/, batch 2b) run for real under
// `wrangler pages dev` with a local D1 (migrations applied, a few members seeded).
// What it proves: sign-in answers alike for known and unknown addresses and is
// rate-limited; links are single-use; invitations land the member in the book;
// removing someone ends their access at once; CSRF; the proxy forwards nothing that
// isn't on its list, nothing without a session on that book; assertions are single-
// use, bound to their request and refused once the member has left; notify refuses
// what isn't a real item. Nothing here reaches GitHub or sends email (no Resend key
// locally); the one upstream call a forwarded request makes is to the real
// suggest-edit function, which answers 401 to an assertion it can't read back.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname;
const PORT = 8790 + Math.floor(Math.random() * 100);
const BASE = `http://127.0.0.1:${PORT}`;
const sha = (s) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const sql = (command) =>
  execFileSync("npx", ["-y", "wrangler@4", "d1", "execute", "c4n-author-members", "--local", "--persist-to", ".wrangler/test-state", "--command", command, "--json"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const rows = (command) => JSON.parse(sql(command))[0].results;

let server;
const NOW = Date.now();
// Queued yesterday: before today's sending time whatever DIGEST_HOUR is (digests hold only earlier items).
const EARLIER = NOW - 86_400_000;
const ALEC = { id: "a1a1a1a1a1", email: "alec@example.org" };
const BRANDON = { id: "b2b2b2b2b2" };

before(async () => {
  rmSync(`${ROOT}.wrangler/test-state`, { recursive: true, force: true });
  execFileSync("npx", ["-y", "wrangler@4", "d1", "migrations", "apply", "c4n-author-members", "--local", "--persist-to", ".wrangler/test-state"], { cwd: ROOT, stdio: "ignore", env: { ...process.env, CI: "1" } });
  sql(`INSERT INTO members (id, display_name, email, github, created_at) VALUES ('${ALEC.id}', 'Alec Gordon', '${ALEC.email}', 'textbookproject2026-alt', ${NOW}), ('${BRANDON.id}', 'Brandon', NULL, 'BrandonAndCaroline', ${NOW});
       INSERT INTO book_members (book, member_id, added_at) VALUES ('platform-test-book', '${ALEC.id}', ${NOW}), ('ontology-for-social-research-a-criti', '${ALEC.id}', ${NOW}), ('ontology-for-social-research-a-criti', '${BRANDON.id}', ${NOW});`);
  server = spawn("npx", ["-y", "wrangler@4", "pages", "dev", "site", "--port", String(PORT), "--persist-to", ".wrangler/test-state", "--ip", "127.0.0.1"], { cwd: ROOT, stdio: process.env.WRANGLER_LOG ? ["ignore", "inherit", "inherit"] : "ignore" });
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(`${BASE}/api/me`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("wrangler pages dev didn't start");
});
after(() => server?.kill());

// The seeding (wrangler d1 execute) writes the same local state the dev server
// holds, which now and then drops a connection: a request that never got an answer
// is sent once more. An answer, any answer, is never retried.
const realFetch = globalThis.fetch;
globalThis.fetch = async (...args) => {
  try {
    return await realFetch(...args);
  } catch (err) {
    if (!/ECONNRESET|fetch failed|socket/i.test(`${err.message} ${err.cause?.message ?? ""}`)) throw err;
    await new Promise((r) => setTimeout(r, 500));
    return realFetch(...args);
  }
};
const site = { origin: BASE, "x-author-site": "1", "content-type": "application/json" };
const post = (path, body, { cookie, headers = site } = {}) =>
  fetch(`${BASE}${path}`, { method: "POST", headers: { ...headers, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const get = (path, { cookie, headers = site } = {}) => fetch(`${BASE}${path}`, { headers: { ...headers, ...(cookie ? { cookie } : {}) } });
const cookieOf = (res) => /(__Host-tb_session=[^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];

/** Work done after the answer (waitUntil): wait for what it writes. */
async function eventually(check) {
  for (let i = 0; i < 40; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  assert.fail("never happened");
}

async function signInAs(memberId, email) {
  const t = token();
  sql(`INSERT INTO links (token_hash, kind, member_id, email, created_at, expires_at) VALUES ('${sha(t)}', 'signin', '${memberId}', '${email}', ${Date.now()}, ${Date.now() + 900000})`);
  const res = await post("/api/auth/consume", { token: t });
  assert.equal(res.status, 200);
  return cookieOf(res);
}

test("sign-in: the same answer for a member and a stranger; at most five links an hour to an address, twenty asks per IP", async () => {
  const known = await post("/api/auth/request", { email: "ALEC@example.org " });
  const unknown = await post("/api/auth/request", { email: "nobody@example.org" });
  assert.equal(known.status, 200);
  assert.deepEqual(await known.json(), await unknown.json());
  // Only the member's address got a link (stored hashed), and it's for them.
  const signins = () => rows("SELECT kind, member_id, email, length(token_hash) AS l FROM links WHERE kind = 'signin'");
  await eventually(() => signins().length === 1);
  assert.deepEqual(signins(), [{ kind: "signin", member_id: ALEC.id, email: ALEC.email, l: 64 }]);
  // Six more asks for the member: all answered alike, five links in all.
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await post("/api/auth/request", { email: ALEC.email })).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 200]);
  await eventually(() => signins().length >= 5);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(signins().length, 5);
  // Asking about strangers costs no address budget, only the IP's: 20 in all, then 429.
  for (let i = 8; i < 20; i++) assert.equal((await post("/api/auth/request", { email: `x${i}@example.org` })).status, 200);
  assert.equal((await post("/api/auth/request", { email: "flood@example.org" })).status, 429);
  assert.equal((await post("/api/auth/request", { email: "not an email" })).status, 400);
});

test("CSRF: no site header, or another origin, is refused", async () => {
  assert.equal((await post("/api/auth/request", { email: "a@example.org" }, { headers: { origin: BASE, "content-type": "application/json" } })).status, 403);
  assert.equal((await post("/api/auth/request", { email: "a@example.org" }, { headers: { ...site, origin: "https://evil.example" } })).status, 403);
  // A GET without Origin passes only when the browser says it is same-origin.
  const alec = await signInAs(ALEC.id, ALEC.email);
  const bare = { "x-author-site": "1", cookie: alec };
  assert.equal((await fetch(`${BASE}/fn/author-read?what=books`, { headers: bare })).status, 403);
  assert.equal((await fetch(`${BASE}/fn/author-read?what=books`, { headers: { ...bare, "sec-fetch-site": "cross-site" } })).status, 403);
  const ok = await fetch(`${BASE}/fn/author-read?what=books`, { headers: { ...bare, "sec-fetch-site": "same-origin" } });
  assert.notEqual((await ok.json().catch(() => ({}))).error, "cross-site request", "forwarded (whatever the function then says)");
});

test("a sign-in link works once, gives an HttpOnly Secure SameSite=Lax 30-day cookie", async () => {
  const t = token();
  sql(`INSERT INTO links (token_hash, kind, member_id, email, created_at, expires_at) VALUES ('${sha(t)}', 'signin', '${ALEC.id}', '${ALEC.email}', ${Date.now()}, ${Date.now() + 900000})`);
  const res = await post("/api/auth/consume", { token: t });
  assert.equal(res.status, 200);
  const sc = res.headers.get("set-cookie");
  for (const part of ["__Host-tb_session=", "HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=2592000"]) assert.ok(sc.includes(part), part);
  assert.equal((await post("/api/auth/consume", { token: t })).status, 410, "single use");
  const me = await (await get("/api/me", { cookie: cookieOf(res) })).json();
  assert.deepEqual([me.member.name, me.member.maintainer], ["Alec Gordon", true]);
  // His two books, and any the live registry lists him on that had nobody yet (adopted once).
  assert.ok(["ontology-for-social-research-a-criti", "platform-test-book"].every((b) => me.books.includes(b)), me.books.join());
  // Expired: refused.
  const old = token();
  sql(`INSERT INTO links (token_hash, kind, member_id, email, created_at, expires_at) VALUES ('${sha(old)}', 'signin', '${ALEC.id}', '${ALEC.email}', 0, 1)`);
  assert.equal((await post("/api/auth/consume", { token: old })).status, 410);
});

test("invite: a copied link only sends the invitation to the address; from the inbox, two steps to join; People at once with an audit line; removal ends access at once", async () => {
  const alec = await signInAs(ALEC.id, ALEC.email);
  const inv = await (await post("/api/members", { book: "platform-test-book", action: "invite", name: "Test Member", email: "Test.Member@Example.org", send: false }, { cookie: alec })).json();
  const t = /#\/invite\/([A-Za-z0-9_-]{43})$/.exec(inv.link)[1];
  const info = await (await post("/api/invite", { kind: "invite", token: t, action: "info" })).json();
  assert.deepEqual([info.name, info.inviter, info.email], ["Test Member", "Alec Gordon", "test.member@example.org"]);
  const copied = await post("/api/invite", { kind: "invite", token: t, action: "accept", name: "Test Member" });
  assert.equal(copied.status, 200);
  // The inviter has seen a copied link: it adds nobody and signs nobody in. A fresh
  // invitation is written for the address (locally the mail fails, so it's marked unsent).
  assert.equal(cookieOf(copied), undefined);
  assert.equal((await copied.json()).joined, false);
  assert.equal(rows("SELECT COUNT(*) AS n FROM members WHERE email = 'test.member@example.org'")[0].n, 0);
  assert.equal(rows("SELECT COUNT(*) AS n FROM links WHERE kind = 'invite' AND email = 'test.member@example.org' AND used_at IS NULL")[0].n, 1);
  assert.equal((await post("/api/invite", { kind: "invite", token: t, action: "accept" })).status, 410, "single use");
  // The emailed one (as Resend would have delivered it): joins and signs in.
  const mailed = token();
  sql(`INSERT INTO links (token_hash, kind, book, email, name, created_by, mailed, created_at, expires_at) VALUES ('${sha(mailed)}', 'invite', 'platform-test-book', 'test.member@example.org', 'Test Member', '${ALEC.id}', 1, ${Date.now()}, ${Date.now() + 86400000})`);
  const joined = await post("/api/invite", { kind: "invite", token: mailed, action: "accept", name: "Test Member" });
  assert.equal((await joined.json()).joined, true);
  const member = cookieOf(joined);
  assert.ok(member);
  const people = await (await get("/api/members?book=platform-test-book", { cookie: alec })).json();
  const tm = people.members.find((m) => m.name === "Test Member");
  assert.ok(tm && tm.hasEmail);
  // New to the platform: the digest is no change to them, so no explanation is owed.
  assert.deepEqual(rows("SELECT digest_explained AS e FROM members WHERE email = 'test.member@example.org'"), [{ e: 1 }]);
  assert.deepEqual(rows(`SELECT digest_explained AS e FROM members WHERE id = '${ALEC.id}'`), [{ e: 0 }], "an existing member is still owed it");
  assert.deepEqual(people.log.slice(0, 2).map((l) => l.text), ["Test Member joined", "Alec Gordon invited Test Member"]);
  assert.equal(rows(`SELECT email FROM members WHERE id = '${tm.id}'`)[0].email, "test.member@example.org", "emails are lower-cased");
  // Not on another book.
  assert.equal((await get("/api/members?book=ontology-for-social-research-a-criti", { cookie: member })).status, 403);
  // Removed: their session is refused on the next request.
  assert.equal((await (await get("/api/me", { cookie: member })).json()).member.name, "Test Member");
  assert.equal((await post("/api/members", { book: "platform-test-book", action: "remove", member: tm.id }, { cookie: alec })).status, 200);
  assert.equal((await (await get("/api/me", { cookie: member })).json()).member, null);
  assert.equal((await get("/fn/author-read?what=tree&book=platform-test-book", { cookie: member })).status, 401);
  assert.equal(rows(`SELECT email FROM members WHERE id = '${tm.id}'`)[0].email, null, "on no book: email deleted");
});

test("set-email for someone else: the platform maintainer only", async () => {
  const DANA = { id: "d4d4d4d4d4", email: "dana@example.org" };
  sql(`INSERT INTO members (id, display_name, email, created_at) VALUES ('${DANA.id}', 'Dana', '${DANA.email}', ${NOW});
       INSERT INTO book_members (book, member_id, added_at) VALUES ('ontology-for-social-research-a-criti', '${DANA.id}', ${NOW}), ('platform-test-book', '${BRANDON.id}', ${NOW});`);
  const dana = await signInAs(DANA.id, DANA.email);
  const res = await post("/api/members", { book: "ontology-for-social-research-a-criti", action: "set-email", member: BRANDON.id, email: "dana2@example.org" }, { cookie: dana });
  assert.equal(res.status, 403);
  assert.equal(rows(`SELECT COUNT(*) AS n FROM links WHERE member_id = '${BRANDON.id}' AND kind = 'claim'`)[0].n, 0);
  sql(`DELETE FROM book_members WHERE book = 'platform-test-book' AND member_id = '${BRANDON.id}'; DELETE FROM book_members WHERE member_id = '${DANA.id}';`);
});

test("an invitation never renames someone who is already a member", async () => {
  const t = token();
  sql(`INSERT INTO links (token_hash, kind, book, email, name, created_by, mailed, created_at, expires_at) VALUES ('${sha(t)}', 'invite', 'platform-test-book', '${ALEC.email}', 'Mallory', '${ALEC.id}', 1, ${Date.now()}, ${Date.now() + 86400000})`);
  assert.equal((await post("/api/invite", { kind: "invite", token: t, action: "accept", name: "Mallory" })).status, 200);
  assert.equal(rows(`SELECT display_name FROM members WHERE id = '${ALEC.id}'`)[0].display_name, "Alec Gordon");
});

test("removing the last member of a book is refused", async () => {
  sql(`DELETE FROM book_members WHERE book = 'author-guide'; INSERT INTO book_members (book, member_id, added_at) VALUES ('author-guide', '${ALEC.id}', ${NOW})`);
  const alec = await signInAs(ALEC.id, ALEC.email);
  // Alec can't remove himself (the screen offers no button), and can't remove the last one either way.
  const res = await post("/api/members", { book: "author-guide", action: "remove", member: ALEC.id }, { cookie: alec });
  assert.ok([400, 409].includes(res.status), String(res.status));
  assert.equal(rows(`SELECT COUNT(*) AS n FROM book_members WHERE book = 'author-guide'`)[0].n, 1);
  sql(`DELETE FROM book_members WHERE book = 'author-guide'`);
});

test("set-email for a member who has none: a claim link to that address, theirs only once opened", async () => {
  const alec = await signInAs(ALEC.id, ALEC.email);
  const res = await post("/api/members", { book: "ontology-for-social-research-a-criti", action: "set-email", member: BRANDON.id, email: "brandon@example.org" }, { cookie: alec });
  // No Resend key locally: the mail fails, so nothing is pending for anyone to use.
  assert.equal(res.status, 502);
  assert.equal(rows(`SELECT email FROM members WHERE id = '${BRANDON.id}'`)[0].email, null);
  const t = token();
  sql(`INSERT INTO links (token_hash, kind, member_id, email, created_by, created_at, expires_at) VALUES ('${sha(t)}', 'claim', '${BRANDON.id}', 'brandon@example.org', '${ALEC.id}', ${Date.now()}, ${Date.now() + 86400000})`);
  assert.deepEqual(await (await post("/api/invite", { kind: "claim", token: t, action: "info" })).json(), { name: "Brandon", email: "brandon@example.org" });
  assert.equal((await post("/api/invite", { kind: "claim", token: t, action: "accept" })).status, 200);
  assert.equal(rows(`SELECT email FROM members WHERE id = '${BRANDON.id}'`)[0].email, "brandon@example.org");
});

test("the proxy: only its list, only with a session on that book, never the browser's headers", async () => {
  // A book Alec isn't on (someone else is, so it isn't adopted from the registry).
  sql(`DELETE FROM book_members WHERE book = 'from-ontology-to-method-an-ontologic'; INSERT INTO book_members (book, member_id, added_at) VALUES ('from-ontology-to-method-an-ontologic', 'd4d4d4d4d4', ${NOW})`);
  const alec = await signInAs(ALEC.id, ALEC.email);
  for (const [path, method] of [["/fn/author-people", "GET"], ["/fn/author-read/../x", "GET"], ["/fn/author-send", "GET"], ["/fn/author-read", "DELETE"], ["/fn/page-revision", "GET"], ["/fn/", "GET"], ["/fn/author-read/extra", "GET"]])
    assert.equal((await fetch(`${BASE}${path}`, { method, headers: { ...site, cookie: alec } })).status, 404, `${method} ${path}`);
  assert.equal((await get("/fn/author-read?what=tree&book=platform-test-book", { cookie: alec, headers: { origin: BASE } })).status, 403, "no site header");
  assert.equal((await get("/fn/author-read?what=tree&book=platform-test-book")).status, 401, "no session");
  assert.equal((await get("/fn/author-read?what=tree&book=from-ontology-to-method-an-ontologic", { cookie: alec })).status, 403, "not on that book");
  assert.equal((await get("/fn/author-read?what=tree", { cookie: alec })).status, 403, "a request for no book");
  assert.equal((await post("/fn/author-act", { action: "publish" }, { cookie: alec })).status, 403, "a POST names its book");
  // On the book: one assertion written, bound and hashed, then forwarded upstream.
  const before = rows("SELECT COUNT(*) AS n FROM assertions")[0].n;
  const res = await get("/fn/author-read?what=tree&book=platform-test-book", { cookie: alec });
  assert.ok([200, 401, 403].includes(res.status), `${res.status} ${await res.text()}`); // the function's answer, passed through
  assert.equal(res.headers.get("set-cookie"), null);
  const a = rows("SELECT member_id, book, length(id_hash) AS l, length(binding_hash) AS b, expires_at - " + Date.now() + " AS ttl FROM assertions ORDER BY expires_at DESC LIMIT 1")[0];
  assert.equal(rows("SELECT COUNT(*) AS n FROM assertions")[0].n, before + 1);
  assert.deepEqual([a.member_id, a.book, a.l, a.b], [ALEC.id, "platform-test-book", 64, 64]);
  assert.ok(a.ttl > 0 && a.ttl <= 60000);
});

test("read-back: once, only for its binding, only while the member is on the book", async () => {
  const id = token();
  const binding = sha("the request");
  sql(`INSERT INTO assertions (id_hash, member_id, book, binding_hash, expires_at) VALUES ('${sha(id)}', '${BRANDON.id}', 'ontology-for-social-research-a-criti', '${binding}', ${Date.now() + 60000})`);
  const readback = (b) => fetch(`${BASE}/api/internal/assertion`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  assert.equal((await readback({ id, binding: sha("another request") })).status, 404, "wrong binding");
  const ok = await readback({ id, binding });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { member: { id: BRANDON.id, name: "Brandon", github: "BrandonAndCaroline" }, book: "ontology-for-social-research-a-criti", books: ["ontology-for-social-research-a-criti"] });
  assert.equal((await readback({ id, binding })).status, 404, "single use");
  assert.equal((await fetch(`${BASE}/api/internal/assertion?id=${id}`)).status, 405, "no GET");
  // Removed from the book after the assertion was written: refused.
  const id2 = token();
  sql(`INSERT INTO assertions (id_hash, member_id, book, binding_hash, expires_at) VALUES ('${sha(id2)}', '${BRANDON.id}', 'platform-test-book', '${binding}', ${Date.now() + 60000})`);
  assert.equal((await readback({ id: id2, binding })).status, 404);
  // Expired: refused.
  const id3 = token();
  sql(`INSERT INTO assertions (id_hash, member_id, book, binding_hash, expires_at) VALUES ('${sha(id3)}', '${BRANDON.id}', 'ontology-for-social-research-a-criti', '${binding}', 1)`);
  assert.equal((await readback({ id: id3, binding })).status, 404);
});

test("notify: an unknown book or a nonsense number is 404, and sends nothing", async () => {
  const n = (b) => fetch(`${BASE}/api/internal/notify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
  assert.equal((await n({ book: "no-such-book", number: 1 })).status, 404);
  assert.equal((await n({ book: "platform-test-book", number: "1; DROP TABLE members" })).status, 404);
  assert.equal((await n({ book: "platform-test-book", number: 0 })).status, 404);
  assert.equal(rows("SELECT COUNT(*) AS n FROM notified")[0].n, 0);
});

test("the public member list: ids and names, linked logins, never an email", async () => {
  const d = await (await fetch(`${BASE}/api/internal/members?book=ontology-for-social-research-a-criti`)).json();
  assert.ok(d.members.every((m) => /^m-[0-9a-f]{10}$/.test(m.id) && !("email" in m)));
  assert.ok(!JSON.stringify(d).includes("@example.org"));
  assert.deepEqual(d.github, ["BrandonAndCaroline", "textbookproject2026-alt"]);
  assert.equal((await fetch(`${BASE}/api/internal/members?book=nope`)).status, 404);
});

// --- batch 2c, Part B: sign-in hardening -------------------------------------------------------

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const deviceOf = (res) => /(__Host-tb_device=[^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
async function signInFrom(memberId, email, ua, device) {
  const t = token();
  sql(`INSERT INTO links (token_hash, kind, member_id, email, created_at, expires_at) VALUES ('${sha(t)}', 'signin', '${memberId}', '${email}', ${Date.now()}, ${Date.now() + 900000})`);
  const res = await post("/api/auth/consume", { token: t }, { headers: { ...site, "user-agent": ua, ...(device ? { cookie: device } : {}) } });
  assert.equal(res.status, 200);
  return { session: cookieOf(res), device: deviceOf(res) };
}

test("scanner-safe: opening a sign-in or invitation link (GET, twice) uses nothing; the page's button (POST) does", async () => {
  const t = token();
  sql(`INSERT INTO links (token_hash, kind, member_id, email, created_at, expires_at) VALUES ('${sha(t)}', 'signin', '${ALEC.id}', '${ALEC.email}', ${Date.now()}, ${Date.now() + 900000})`);
  const inv = token();
  sql(`INSERT INTO links (token_hash, kind, book, email, name, created_by, mailed, created_at, expires_at) VALUES ('${sha(inv)}', 'invite', 'platform-test-book', 'scanned@example.org', 'Scanned', '${ALEC.id}', 1, ${Date.now()}, ${Date.now() + 86400000})`);
  for (const url of [`/#/link/${t}`, `/#/link/${t}`, `/#/invite/${inv}`, `/#/invite/${inv}`, `/api/auth/consume?token=${t}`, `/api/invite?token=${inv}`]) {
    const r = await fetch(`${BASE}${url}`, { headers: { "user-agent": "Microsoft Safe Links" } });
    assert.ok([200, 405].includes(r.status), `${url}: ${r.status}`);
    assert.equal(r.headers.get("set-cookie"), null, url);
  }
  assert.deepEqual(rows(`SELECT kind, used_at FROM links WHERE token_hash IN ('${sha(t)}', '${sha(inv)}') ORDER BY kind`), [{ kind: "invite", used_at: null }, { kind: "signin", used_at: null }]);
  assert.equal((await post("/api/auth/consume", { token: t })).status, 200, "the button still signs in");
  const joined = await post("/api/invite", { kind: "invite", token: inv, action: "accept", name: "Scanned" });
  assert.equal((await joined.json()).joined, true, "the button still joins");
  // A new member's first sign-in, from their invitation, is the one that never alerts.
  assert.equal(rows(`SELECT COUNT(*) AS n FROM links WHERE kind = 'revoke' AND member_id = (SELECT id FROM members WHERE email = 'scanned@example.org')`)[0].n, 0);
  sql(`DELETE FROM book_members WHERE member_id = (SELECT id FROM members WHERE email = 'scanned@example.org')`);
});

test("a new browser: a sign-in from one leaves a This-wasn't-me link (not the same browser again); it signs out everywhere and ends every way back in, once", async () => {
  const BO = { id: "e5e5e5e5e5", email: "bo@example.org" };
  sql(`INSERT INTO members (id, display_name, email, created_at) VALUES ('${BO.id}', 'Bo', '${BO.email}', ${NOW}); INSERT INTO book_members (book, member_id, added_at) VALUES ('platform-test-book', '${BO.id}', ${NOW});`);
  const revokes = () => rows(`SELECT device_hash FROM links WHERE kind = 'revoke' AND member_id = '${BO.id}'`);
  const mac = await signInFrom(BO.id, BO.email, MAC);
  assert.ok(mac.device, "a device cookie");
  // No Resend key locally: the alert fails, so the browser isn't remembered (it tries again next time).
  await eventually(() => revokes().length === 1);
  await eventually(() => rows(`SELECT COUNT(*) AS n FROM devices WHERE member_id = '${BO.id}'`)[0].n === 0);
  // As if the alert had gone: the browser is remembered; the same browser again doesn't alert.
  sql(`INSERT INTO devices (member_id, device_hash, label, first_seen) VALUES ('${BO.id}', '${sha(mac.device.split("=")[1])}', 'Chrome on macOS', ${NOW})`);
  await signInFrom(BO.id, BO.email, MAC, mac.device);
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(revokes().length, 1, "the same browser again: no alert");
  const phone = await signInFrom(BO.id, BO.email, IPHONE);
  await eventually(() => revokes().length === 2);
  sql(`DELETE FROM links WHERE kind = 'revoke' AND member_id = '${BO.id}' AND device_hash = '${sha(mac.device.split("=")[1])}'`);
  sql(`INSERT OR IGNORE INTO devices (member_id, device_hash, label, first_seen) SELECT member_id, device_hash, 'Safari on iPhone', ${Date.now()} FROM links WHERE kind = 'revoke' AND member_id = '${BO.id}'`);
  // Ways back in that revoking ends: an unused sign-in link, and an invitation to the address.
  sql(`INSERT INTO links (token_hash, kind, member_id, email, created_at, expires_at) VALUES ('${sha(token())}', 'signin', '${BO.id}', '${BO.email}', ${Date.now()}, ${Date.now() + 900000});
       INSERT INTO links (token_hash, kind, book, email, name, created_by, created_at, expires_at) VALUES ('${sha(token())}', 'invite', 'platform-test-book', '${BO.email}', 'Bo', '${ALEC.id}', ${Date.now()}, ${Date.now() + 86400000});`);
  assert.equal(rows(`SELECT label FROM devices WHERE member_id = '${BO.id}' ORDER BY first_seen DESC LIMIT 1`)[0].label, "Safari on iPhone");
  // The alert's link: GETs change nothing; its page tells which sign-in; the button ends every session.
  const t = token();
  sql(`UPDATE links SET token_hash = '${sha(t)}' WHERE kind = 'revoke' AND member_id = '${BO.id}'`);
  for (let i = 0; i < 2; i++) assert.equal((await fetch(`${BASE}/#/revoke/${t}`)).headers.get("set-cookie"), null);
  const info = await (await post("/api/auth/revoke", { token: t, action: "info" })).json();
  assert.equal(info.device, "Safari on iPhone");
  assert.equal((await (await get("/api/me", { cookie: mac.session })).json()).member.name, "Bo", "still signed in until the button");
  const done = await post("/api/auth/revoke", { token: t, action: "confirm" });
  assert.equal(done.status, 200);
  for (const s of [mac.session, phone.session]) assert.equal((await (await get("/api/me", { cookie: s })).json()).member, null);
  assert.equal(rows(`SELECT COUNT(*) AS n FROM sessions WHERE member_id = '${BO.id}'`)[0].n, 0);
  assert.equal(rows(`SELECT COUNT(*) AS n FROM devices WHERE member_id = '${BO.id}' AND label = 'Safari on iPhone'`)[0].n, 0, "that browser is forgotten: it alerts again");
  assert.equal(rows(`SELECT COUNT(*) AS n FROM links WHERE used_at IS NULL AND (member_id = '${BO.id}' OR email = '${BO.email}')`)[0].n, 0, "no unused link left to get back in with");
  assert.equal((await post("/api/auth/revoke", { token: t, action: "confirm" })).status, 410, "single use");
  assert.equal((await fetch(`${BASE}/api/auth/revoke?token=${t}&action=confirm`)).status, 405, "never on GET");
});

test("where you're signed in: each session with its browser, this one marked; signing one out ends it at once", async () => {
  const mac = await signInFrom(ALEC.id, ALEC.email, MAC);
  const phone = await signInFrom(ALEC.id, ALEC.email, IPHONE);
  const list = await (await get("/api/sessions", { cookie: mac.session })).json();
  const mine = list.sessions.filter((s) => s.device === "Chrome on macOS" || s.device === "Safari on iPhone");
  assert.ok(mine.length >= 2);
  assert.ok(list.sessions.every((s) => /^[0-9a-f]{16}$/.test(s.id) && !("id_hash" in s)));
  assert.equal(list.sessions.filter((s) => s.current).length, 1);
  const other = (await (await get("/api/sessions", { cookie: phone.session })).json()).sessions.find((s) => s.current);
  assert.equal((await post("/api/sessions", { id: other.id }, { cookie: mac.session })).status, 200);
  assert.equal((await (await get("/api/me", { cookie: phone.session })).json()).member, null, "signed out at once");
  assert.equal((await (await get("/api/me", { cookie: mac.session })).json()).member.name, "Alec Gordon");
  // Someone else's session id: not found, and nothing happens.
  const bo = rows(`SELECT sid FROM sessions WHERE member_id != '${ALEC.id}' LIMIT 1`)[0];
  if (bo) assert.equal((await post("/api/sessions", { id: bo.sid }, { cookie: mac.session })).status, 404);
  assert.equal((await post("/api/sessions", { id: "../x" }, { cookie: mac.session })).status, 400);
});

test("test books: the maintainer's routes need a session (403 without), are for no book, and the function decides", async () => {
  const alec = await signInAs(ALEC.id, ALEC.email);
  assert.equal((await get("/fn/maintainer/test-books")).status, 403, "no session: 403, not 401");
  assert.equal((await post("/fn/maintainer/test-books", { title: "Smoke" })).status, 403);
  assert.equal((await post("/fn/maintainer/test-books/test-smoke/remove", {})).status, 403);
  assert.equal((await post("/fn/maintainer/test-books", { title: "Smoke" }, { cookie: alec, headers: { ...site, origin: "https://evil.example" } })).status, 403, "CSRF");
  assert.equal((await get("/fn/maintainer/test-books/test-smoke/remove", { cookie: alec })).status, 404, "remove is POST only");
  assert.equal((await post("/fn/maintainer/test-books/Bad_Slug/remove", {}, { cookie: alec })).status, 404);
  assert.equal((await post("/fn/maintainer/test-books", { title: "Smoke", book: "platform-test-book" }, { cookie: alec })).status, 400, "names no book");
  // Forwarded with an assertion for no book; the real function can't read a local one back.
  const res = await get("/fn/maintainer/test-books", { cookie: alec });
  assert.ok([200, 401, 403].includes(res.status), `${res.status} ${await res.text()}`);
  assert.equal(rows("SELECT book FROM assertions ORDER BY expires_at DESC LIMIT 1")[0].book, "");
  // /api/me asks the same question: here the answer is no.
  assert.equal((await (await get("/api/me", { cookie: alec })).json()).is_maintainer, false);
});

test("on no book (signed in, then their last book removed): an empty list, not a refusal", async () => {
  sql(`INSERT INTO members (id, display_name, email, created_at) VALUES ('f7f7f7f7f7', 'Nobook', 'nobook@example.org', ${NOW});
       INSERT INTO book_members (book, member_id, added_at) VALUES ('test-gone', 'f7f7f7f7f7', ${NOW});`);
  const nobook = await signInAs("f7f7f7f7f7", "nobook@example.org");
  sql(`DELETE FROM book_members WHERE member_id = 'f7f7f7f7f7'`);
  const res = await get("/fn/author-read?what=books", { cookie: nobook });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { login: "m-f7f7f7f7f7", books: [] });
});

test("an invitation whose link is gone (a test book removed, or used) is no longer valid", async () => {
  const t = token();
  const info = await post("/api/invite", { kind: "invite", token: t, action: "info" });
  assert.equal(info.status, 410);
  assert.match((await info.json()).userMessage, /^This invitation is no longer valid\./);
});

/** The functions in process: D1 is node:sqlite with the migrations applied. */
async function memEnv(extra = {}) {
  const { DatabaseSync } = await import("node:sqlite");
  const { readdirSync, readFileSync } = await import("node:fs");
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(`${ROOT}migrations`).sort()) db.exec(readFileSync(`${ROOT}migrations/${f}`, "utf8"));
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async () => db.prepare(q).get(...args) ?? null,
    all: async () => ({ results: db.prepare(q).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(q).run(...args).changes) } }),
  });
  return { db, env: { DB: { prepare: (q) => stmt(q), batch: (list) => Promise.all(list.map((x) => x.all())) }, PLATFORM_OWNER: "textbookproject2026-alt", ...extra } };
}

test("GET /api/me answers within 4.5 s when the suggest-edit function never does: is_maintainer false, the books listed", { timeout: 15000 }, async () => {
  // In process, not under wrangler: the upstream is a constant, so fetch is what hangs.
  const { db, env } = await memEnv();
  const t = token();
  db.exec(`INSERT INTO members (id, display_name, email, github, created_at) VALUES ('c3c3c3c3c3', 'Hang', 'hang@example.org', 'hang-test', ${NOW});
           INSERT INTO book_members (book, member_id, added_at) VALUES ('platform-test-book', 'c3c3c3c3c3', ${NOW});
           INSERT INTO sessions (id_hash, member_id, created_at, expires_at, sid, last_active) VALUES ('${sha(t)}', 'c3c3c3c3c3', ${Date.now()}, ${Date.now() + 900000}, 'abcdabcdabcdabcd', ${Date.now()});`);
  const saved = globalThis.fetch;
  globalThis.fetch = (url, init = {}) =>
    String(url).startsWith("https://raw.githubusercontent.com/")
      ? Promise.resolve(new Response(JSON.stringify({ books: [] })))
      : new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal.reason))); // never answers
  try {
    const { onRequestGet } = await import("../functions/api/me.js");
    const started = Date.now();
    const res = await onRequestGet({ request: new Request("https://author.confused4now.org/api/me", { headers: { cookie: `__Host-tb_session=${t}` } }), env, waitUntil: () => {} });
    const took = Date.now() - started;
    assert.equal(res.status, 200);
    assert.ok(took < 4500, `took ${took} ms`);
    const me = await res.json();
    assert.equal(me.is_maintainer, false);
    assert.deepEqual(me.books, ["platform-test-book"]);
    assert.match(res.headers.get("server-timing"), /maintainer;dur=\d+/);
  } finally {
    globalThis.fetch = saved;
  }
});

test("upstream signs a v2 assertion the function can check: bound to the request, the member's books, a minute", async () => {
  const SECRET = "s".repeat(43);
  const { db, env } = await memEnv({ ASSERTION_SECRET: SECRET });
  db.exec(`INSERT INTO members (id, display_name, email, github, created_at) VALUES ('e5e5e5e5e5', 'Signer', 's@example.org', NULL, ${NOW});
           INSERT INTO book_members (book, member_id, added_at) VALUES ('platform-test-book', 'e5e5e5e5e5', ${NOW}), ('test-other', 'e5e5e5e5e5', ${NOW});`);
  const { upstream, bindingOf } = await import("../functions/_lib/core.js");
  const sent = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => (sent.push({ url: String(url), init }), new Response("{}"));
  try {
    const params = new URLSearchParams("what=tree&book=platform-test-book");
    await upstream(env, "e5e5e5e5e5", { endpoint: "author-read", params, book: "platform-test-book" });
    await upstream(env, "e5e5e5e5e5", { endpoint: "maintainer/test-books" });
    await assert.rejects(upstream(env, "e5e5e5e5e5", { endpoint: "author-read", params, book: "ontology-x" }), /not on this book/);
  } finally {
    globalThis.fetch = saved;
  }
  const read = (auth) => {
    const [, v, p, sig] = /^Member (v2)\.([^.]+)\.([^.]+)$/.exec(auth);
    assert.equal(v, "v2");
    // Checked exactly as suggest-edit-function lib/member.mjs readSigned does.
    assert.equal(createHmac("sha256", SECRET).update(p).digest("base64url"), sig);
    return JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  };
  const one = read(sent[0].init.headers.authorization);
  assert.deepEqual({ ...one, exp: 0 }, { id: "e5e5e5e5e5", name: "Signer", github: null, book: "platform-test-book", books: ["platform-test-book"], exp: 0,
    binding: await bindingOf({ method: "GET", endpoint: "author-read", params: new URLSearchParams("what=tree&book=platform-test-book"), bodyText: "", book: "platform-test-book" }) });
  assert.ok(one.exp > Date.now() && one.exp <= Date.now() + 60_000);
  assert.deepEqual(read(sent[1].init.headers.authorization).books, ["platform-test-book", "test-other"], "for no book: all of theirs");
  assert.equal(sent.length, 2, "not on the book: nothing sent");
  // The single-use row is still written (a rollback to the read-back works).
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM assertions WHERE member_id = 'e5e5e5e5e5'").get().n, 3);
  // Without the secret (a preview): the old form.
  const { env: bare, db: db2 } = await memEnv();
  db2.exec(`INSERT INTO members (id, display_name, created_at) VALUES ('e5e5e5e5e5', 'Signer', ${NOW});`);
  globalThis.fetch = async (url, init) => (sent.push({ init }), new Response("{}"));
  try {
    await upstream(bare, "e5e5e5e5e5", { endpoint: "maintainer/test-books" });
  } finally {
    globalThis.fetch = saved;
  }
  assert.match(sent[2].init.headers.authorization, /^Member [A-Za-z0-9_-]{43}$/);
});

test("the book list is answered here: the function's shape, retired books left out, the same zip rule", async () => {
  const { db, env } = await memEnv();
  db.exec(`INSERT INTO members (id, display_name, created_at) VALUES ('e6e6e6e6e6', 'Lister', ${NOW});
           INSERT INTO book_members (book, member_id, added_at) VALUES ('a-book', 'e6e6e6e6e6', ${NOW}), ('old-book', 'e6e6e6e6e6', ${NOW}), ('test-x', 'e6e6e6e6e6', ${NOW});`);
  const book = (slug, extra = {}) => ({ slug, title: `T ${slug}`, status: "live", content: { repo: `org/${slug}`, live_branch: "main", drafts_branch: "drafts" }, site: { domain: `${slug}.example.org` }, ...extra });
  const reg = { books: [book("a-book"), book("old-book", { status: "retired" }), book("not-mine"), book("test-x", { sandbox: true, status: "preview", content: { repo: "org/test-x", live_branch: "main", drafts_branch: "feature/a b" } })] };
  const { booksAnswer, zipUrl, testing } = await import("../functions/_lib/core.js");
  const saved = globalThis.fetch;
  globalThis.fetch = async (url) => (assert.match(String(url), /^https:\/\/raw\.githubusercontent\.com\//), new Response(JSON.stringify(reg)));
  try {
    testing.resetRegistry();
    assert.deepEqual(await booksAnswer(env, "e6e6e6e6e6"), {
      login: "m-e6e6e6e6e6",
      books: [
        { slug: "a-book", title: "T a-book", status: "live", repo: "org/a-book", drafts_branch: "drafts", live_branch: "main", domain: "a-book.example.org", zip: "https://github.com/org/a-book/archive/refs/heads/drafts.zip" },
        { slug: "test-x", title: "T test-x", status: "preview", repo: "org/test-x", drafts_branch: "feature/a b", live_branch: "main", domain: "test-x.example.org", zip: "https://github.com/org/test-x/archive/refs/heads/feature/a%20b.zip", sandbox: true },
      ],
    });
    // suggest-edit-function author/author-read.js: `.../archive/refs/heads/${encodePath(drafts_branch)}.zip`, encodePath = each segment encodeURIComponent'd.
    assert.equal(zipUrl(reg.books[3]), `https://github.com/org/test-x/archive/refs/heads/${"feature/a b".split("/").map(encodeURIComponent).join("/")}.zip`);
    assert.deepEqual(await booksAnswer(env, "nobody0000"), { login: "m-nobody0000", books: [] });
  } finally {
    globalThis.fetch = saved;
    testing.resetRegistry();
  }
});

test("the uptime probe is no person: not in People or its log, not in the registry's people, never emailed, never 'the last person'", async () => {
  const { db, env } = await memEnv({ RESEND_API_KEY: "re_test", MAIL_FROM: "x@example.org" });
  const { PROBE_MEMBER_ID } = await import("../functions/_lib/core.js");
  const t = token();
  db.exec(`INSERT INTO members (id, display_name, email, github, notify, created_at) VALUES ('${PROBE_MEMBER_ID}', 'Uptime probe', NULL, NULL, 0, ${NOW}), ('e7e7e7e7e7', 'Real Person', 'real@example.org', NULL, 1, ${NOW});
           INSERT INTO book_members (book, member_id, added_at) VALUES ('test-proof-of-concept', '${PROBE_MEMBER_ID}', ${NOW}), ('test-proof-of-concept', 'e7e7e7e7e7', ${NOW});
           INSERT INTO audit (book, at, actor_id, actor_name, action, subject_name) VALUES ('test-proof-of-concept', ${NOW}, '${PROBE_MEMBER_ID}', 'Uptime probe', 'published', 'Proof'), ('test-proof-of-concept', ${NOW}, 'e7e7e7e7e7', 'Real Person', 'invited', 'Someone');
           INSERT INTO sessions (id_hash, member_id, created_at, expires_at, sid, last_active) VALUES ('${sha(t)}', 'e7e7e7e7e7', ${NOW}, ${NOW + 900000}, 'abababababababab', ${NOW});`);
  const mails = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://api.resend.com/")) mails.push(JSON.parse(init.body));
    if (String(url).startsWith("https://raw.githubusercontent.com/"))
      return new Response(JSON.stringify({ books: [{ slug: "test-proof-of-concept", title: "Proof", status: "live", content: { repo: "o/r", live_branch: "main", drafts_branch: "drafts" }, site: { domain: "p.example.org" } }] }));
    return new Response("{}");
  };
  const { testing } = await import("../functions/_lib/core.js");
  testing.resetRegistry();
  try {
    const cookie = `__Host-tb_session=${t}`;
    const people = await (await (await import("../functions/api/members.js")).onRequestGet({ request: new Request("https://author.confused4now.org/api/members?book=test-proof-of-concept", { headers: { cookie } }), env })).json();
    assert.deepEqual(people.members.map((m) => m.name), ["Real Person"]);
    assert.deepEqual(people.log.map((l) => l.text), ["Real Person invited Someone"]);
    const reg = await (await (await import("../functions/api/internal/members.js")).onRequestGet({ request: new Request("https://author.confused4now.org/api/internal/members?book=test-proof-of-concept"), env })).json();
    assert.deepEqual(reg.members, [{ id: "m-e7e7e7e7e7", name: "Real Person" }]);
    // The real person is the book's last person: the probe doesn't count.
    const { onRequestPost } = await import("../functions/api/members.js");
    const remove = await onRequestPost({ request: new Request("https://author.confused4now.org/api/members", { method: "POST", headers: { cookie, origin: "https://author.confused4now.org", "x-author-site": "1", "content-type": "application/json" }, body: JSON.stringify({ book: "test-proof-of-concept", action: "remove", member: "e7e7e7e7e7" }) }), env, waitUntil: () => {} });
    assert.equal(remove.status, 409);
    // A new session for the probe (none is ever made this way, but if it were): no new-browser email.
    const { startSession } = await import("../functions/_lib/signin.js");
    const later = [];
    await startSession(env, PROBE_MEMBER_ID, new Request("https://author.confused4now.org/", { headers: { "user-agent": "c4n-uptime-probe" } }), (p) => later.push(p));
    await Promise.all(later);
    assert.deepEqual(mails, []);
  } finally {
    globalThis.fetch = saved;
    testing.resetRegistry();
  }
});

test("every /fn/* answer carries Server-Timing: proxy and upstream", async () => {
  const { onRequest } = await import("../functions/fn/[[path]].js");
  const { env } = await memEnv();
  const ctx = (path, headers = {}) => ({ request: new Request(`https://author.confused4now.org/fn/${path}`, { headers: { "x-author-site": "1", "sec-fetch-site": "same-origin", ...headers } }), env, params: { path: path.split("?")[0].split("/") }, waitUntil: () => {} });
  for (const res of [await onRequest(ctx("author-read?what=books")), await onRequest(ctx("nope"))])
    assert.match(res.headers.get("server-timing"), /^proxy;dur=\d+, upstream;dur=\d+/);
});

// --- reader-item emails: queued for the daily digest, or sent at once (17 Dec 2026) ---

/**
 * A book with four people: Daily (the default digest), Each (each one as it comes),
 * Off (no emails) and Nomail (no address). fetch answers the registry, the suggest-edit
 * function's mode=item from `items` (number -> item, or a status), and Resend (into
 * `mails`, or 500 while `resendDown`).
 */
async function readerWorld(extra = {}) {
  const { db, env } = await memEnv({ RESEND_API_KEY: "re_test", MAIL_FROM: "x@example.org", DIGEST_HOUR: "0", ...extra });
  const x = extra.explained ?? 1; // digest_explained: 0 for "the first email since the switch"
  db.exec(`INSERT INTO members (id, display_name, email, github, notify, digest, created_at, digest_explained) VALUES
             ('d1d1d1d1d1', 'Daily', 'daily@example.org', 'daily-gh', 1, 1, ${NOW}, ${x}),
             ('e1e1e1e1e1', 'Each', 'each@example.org', 'each-gh', 1, 0, ${NOW}, ${x}),
             ('f1f1f1f1f1', 'Off', 'off@example.org', 'off-gh', 0, 1, ${NOW}, ${x}),
             ('a9a9a9a9a9', 'Nomail', NULL, NULL, 1, 1, ${NOW}, ${x});
           INSERT INTO book_members (book, member_id, added_at) VALUES ('a-book', 'd1d1d1d1d1', ${NOW}), ('b-book', 'd1d1d1d1d1', ${NOW}),
             ('a-book', 'e1e1e1e1e1', ${NOW}), ('a-book', 'f1f1f1f1f1', ${NOW}), ('a-book', 'a9a9a9a9a9', ${NOW});`);
  const w = { db, env, mails: [], items: {}, resendDown: false, synced: [], checks: 0 };
  const book = (slug, title) => ({ slug, title, status: "live", content: { repo: `org/${slug}`, live_branch: "main", drafts_branch: "drafts" }, site: { domain: `${slug}.example.org` } });
  w.fetch = async (url, init = {}) => {
    const u = new URL(String(url));
    if (u.hostname === "raw.githubusercontent.com") return new Response(JSON.stringify({ books: [book("a-book", "A Book"), book("b-book", "B Book")] }));
    if (u.hostname === "api.resend.com") {
      if (w.resendDown) return new Response("{}", { status: 500 });
      w.mails.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: "m" }));
    }
    if (u.pathname === "/api/page-revision") {
      w.checks++;
      const it = w.items[u.searchParams.get("number")];
      if (typeof it === "number") return new Response("{}", { status: it });
      return it ? new Response(JSON.stringify({ number: Number(u.searchParams.get("number")), kind: "note", summary: "", state: "open", ...it })) : new Response("{}", { status: 404 });
    }
    if (u.pathname === "/api/author-sync") return (w.synced.push(JSON.parse(init.body).book), new Response("{}"));
    if (u.pathname === "/api/maintainer/test-books") return new Response("{}", { status: 403 });
    throw new Error(`unexpected fetch ${url}`);
  };
  w.run = async (fn) => {
    const saved = globalThis.fetch;
    globalThis.fetch = w.fetch;
    const { testing } = await import("../functions/_lib/core.js");
    testing.resetRegistry();
    testing.resetSalt();
    try {
      return await fn();
    } finally {
      globalThis.fetch = saved;
      testing.resetRegistry();
    }
  };
  w.notify = async (book, number) => {
    const { onRequestPost } = await import("../functions/api/internal/notify.js");
    const req = new Request("https://author.confused4now.org/api/internal/notify", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" }, body: JSON.stringify({ book, number }) });
    return w.run(async () => (await onRequestPost({ request: req, env })).json());
  };
  w.digest = async () => {
    const { onRequestPost } = await import("../functions/api/internal/digest.js");
    return w.run(async () => (await onRequestPost({ request: new Request("https://author.confused4now.org/api/internal/digest", { method: "POST" }), env })).json());
  };
  w.queue = () => db.prepare("SELECT member_id, book, number, kind, summary, paragraph FROM digest_queue ORDER BY member_id, book, number").all().map((r) => ({ ...r }));
  w.day = (id) => db.prepare("SELECT digest_day FROM members WHERE id = ?").get(id).digest_day;
  w.explained = (id) => db.prepare("SELECT digest_explained AS e FROM members WHERE id = ?").get(id).e;
  return w;
}

test("notify: digest members are queued (no email), 'each one' members emailed now, emails-off and no-address members nothing; a repeat does nothing", async () => {
  const w = await readerWorld();
  w.items[5] = { kind: "edit", summary: "Fix a typo", paragraph: { n: 3, url: "x" } };
  assert.deepEqual(await w.notify("a-book", 5), { ok: true, sent: 1, queued: 1 });
  assert.deepEqual(w.queue(), [{ member_id: "d1d1d1d1d1", book: "a-book", number: 5, kind: "edit", summary: "Fix a typo", paragraph: 3 }]);
  assert.deepEqual(w.mails.map((m) => [m.to[0], m.subject]), [["each@example.org", "A reader proposed an edit to A Book"]]);
  assert.doesNotMatch(w.mails[0].text, /urgent/);
  assert.deepEqual(await w.notify("a-book", 5), { ok: true, sent: 0, queued: 0 });
  assert.equal(w.mails.length, 1);
  assert.equal(w.queue().length, 1);
});

test("notify: an urgent item is emailed at once to everyone with emails on, marked urgent, and queued for nobody", async () => {
  const w = await readerWorld();
  w.items[6] = { kind: "suggestion", summary: "Wrong date", urgent: true };
  assert.deepEqual(await w.notify("a-book", 6), { ok: true, sent: 2, queued: 0 });
  assert.deepEqual(w.mails.map((m) => m.to[0]).sort(), ["daily@example.org", "each@example.org"]);
  for (const m of w.mails) {
    assert.equal(m.subject, "Urgent: A reader suggested a change to A Book");
    assert.match(m.text, /^The reader marked this urgent\.\n/);
  }
  assert.deepEqual(w.queue(), []);
});

test("notify: when an email can't go now (Resend fails, or the hour's budget is used up), the item waits for the digest", async () => {
  const w = await readerWorld();
  w.items[7] = { urgent: true };
  w.resendDown = true;
  assert.deepEqual(await w.notify("a-book", 7), { ok: true, sent: 0, queued: 2 });
  w.resendDown = false;
  w.db.exec(`INSERT OR REPLACE INTO rate (key, window, count, expires_at) VALUES ('notify:all', ${Math.floor(Date.now() / 3_600_000)}, 120, ${Date.now() + 3_600_000})`);
  w.items[8] = {};
  assert.deepEqual(await w.notify("a-book", 8), { ok: true, sent: 0, queued: 2 });
  assert.deepEqual(w.queue().map((r) => `${r.member_id}#${r.number}`), ["d1d1d1d1d1#7", "d1d1d1d1d1#8", "e1e1e1e1e1#7", "e1e1e1e1e1#8"]);
  assert.equal(w.mails.length, 0);
});

test("digest: one email a day per member, grouped by book; closed and deleted items dropped; an upstream error counts as open", async () => {
  const w = await readerWorld();
  const q = (book, number, kind, summary, paragraph) =>
    w.db.prepare("INSERT INTO digest_queue (member_id, book, number, kind, summary, paragraph, queued_at) VALUES ('d1d1d1d1d1', ?, ?, ?, ?, ?, ?)").run(book, number, kind, summary, paragraph, EARLIER);
  q("a-book", 5, "edit", "Fix <b>", 3);
  q("a-book", 9, "note", "closed now", null);
  q("b-book", 10, "note", "deleted", null);
  q("b-book", 11, "suggestion", "Clearer", 4);
  w.items[5] = {};
  w.items[9] = { state: "closed" };
  w.items[11] = 502;
  const first = await w.digest();
  assert.equal(first.sent, 1);
  assert.equal(w.mails.length, 1);
  const m = w.mails[0];
  assert.deepEqual([m.to[0], m.subject], ["daily@example.org", "2 new reader items on your books"]);
  assert.match(m.text, /\nA Book\n- A proposed edit on ¶3: “Fix <b>”\nReview in the author site: https:\/\/author\.confused4now\.org\/#\/a-book\/drafts\n\nB Book\n- A suggestion on ¶4: “Clearer”\n/);
  assert.match(m.html, /Fix &lt;b&gt;/);
  assert.deepEqual(w.queue(), []);
  // Later the same day: a new item waits for tomorrow.
  q("a-book", 12, "note", "", null);
  w.items[12] = {};
  assert.equal((await w.digest()).sent, 0);
  assert.equal(w.mails.length, 1);
  assert.equal(w.queue().length, 1);
  assert.match(w.day("d1d1d1d1d1"), /^\d{4}-\d{2}-\d{2}$/);
  // The next day it goes.
  w.db.exec("UPDATE members SET digest_day = '2000-01-01'");
  assert.equal((await w.digest()).sent, 1);
  assert.equal(w.mails[1].subject, "1 new reader item on A Book");
});

test("digest: a day with nothing still open sends nothing; emails-off, no-address and left-the-book rows are cleared; nothing before DIGEST_HOUR", async () => {
  const w = await readerWorld();
  w.db.exec(`INSERT INTO digest_queue (member_id, book, number, kind, queued_at) VALUES ('d1d1d1d1d1', 'a-book', 20, 'note', ${EARLIER}), ('f1f1f1f1f1', 'a-book', 21, 'note', ${EARLIER}),
               ('a9a9a9a9a9', 'a-book', 21, 'note', ${NOW}), ('e1e1e1e1e1', 'b-book', 21, 'note', ${NOW});`);
  w.items[20] = { state: "closed" };
  assert.deepEqual(await w.digest(), { ok: true, sent: 0, due: 1 });
  assert.deepEqual(w.mails, []);
  assert.deepEqual(w.queue(), []);
  // Before the hour: nothing at all, not even a check.
  const late = await readerWorld({ DIGEST_HOUR: "7", DIGEST_TZ: "Europe/Amsterdam" });
  late.db.exec(`INSERT INTO digest_queue (member_id, book, number, kind, queued_at) VALUES ('d1d1d1d1d1', 'a-book', 22, 'note', ${EARLIER})`);
  const realNow = Date.now;
  Date.now = () => Date.parse("2026-12-17T05:30:00Z"); // 06:30 in Amsterdam
  try {
    assert.deepEqual(await late.digest(), { ok: true, sent: 0, why: "too early" });
  } finally {
    Date.now = realNow;
  }
  assert.equal(late.checks, 0);
  assert.equal(late.queue().length, 1);
});

test("digest: a failed send keeps the rows and the day open, and the next call sends it", async () => {
  const w = await readerWorld();
  w.db.exec(`INSERT INTO digest_queue (member_id, book, number, kind, summary, queued_at) VALUES ('d1d1d1d1d1', 'a-book', 30, 'note', 'hi', ${EARLIER})`);
  w.items[30] = {};
  w.resendDown = true;
  assert.equal((await w.digest()).sent, 0);
  assert.equal(w.day("d1d1d1d1d1"), null);
  assert.equal(w.queue().length, 1);
  w.resendDown = false;
  assert.equal((await w.digest()).sent, 1);
  assert.equal(w.queue().length, 0);
});

test("digest: only items queued before today's sending time; later ones wait for tomorrow's", async () => {
  const w = await readerWorld({ DIGEST_HOUR: "7", DIGEST_TZ: "Europe/Amsterdam" });
  const at = (iso) => Date.parse(iso);
  const q = (number, iso) => w.db.prepare("INSERT INTO digest_queue (member_id, book, number, kind, summary, queued_at) VALUES ('d1d1d1d1d1', 'a-book', ?, 'note', ?, ?)").run(number, `n${number}`, at(iso));
  const digestAt = async (iso) => {
    const realNow = Date.now;
    Date.now = () => at(iso);
    try {
      return await w.digest();
    } finally {
      Date.now = realNow;
    }
  };
  // Left at 12:55 (Amsterdam) by a member with nothing else queued: not sent at 13:00.
  q(70, "2026-12-18T11:55:00Z");
  w.items[70] = {};
  assert.deepEqual(await digestAt("2026-12-18T12:00:00Z"), { ok: true, sent: 0, due: 0 });
  assert.deepEqual([w.mails.length, w.queue().length, w.day("d1d1d1d1d1")], [0, 1, null]);
  // It goes at 07:05 the next morning.
  assert.equal((await digestAt("2026-12-19T06:05:00Z")).sent, 1);
  assert.match(w.mails[0].text, /n70/);
  assert.deepEqual(w.queue(), []);
  // One from 06:30 and one from 09:00: the 07:05 digest lists only the 06:30 one.
  q(71, "2026-12-20T05:30:00Z");
  q(72, "2026-12-20T08:00:00Z");
  w.items[71] = {};
  w.items[72] = {};
  assert.equal((await digestAt("2026-12-20T06:05:00Z")).sent, 1);
  assert.match(w.mails[1].text, /n71/);
  assert.doesNotMatch(w.mails[1].text, /n72/);
  assert.deepEqual(w.queue().map((r) => r.number), [72], "the 09:00 item stays queued");
  assert.equal((await digestAt("2026-12-20T09:00:00Z")).sent, 0, "not again today");
  assert.equal((await digestAt("2026-12-21T06:05:00Z")).sent, 1);
  assert.match(w.mails[2].text, /n72/);
  assert.deepEqual(w.queue(), []);
});

test("me: how you hear about reader items; no emails empties your queue; the registry's mentions_off follows (digest or off)", async () => {
  const w = await readerWorld();
  const t = token();
  w.db.exec(`INSERT INTO sessions (id_hash, member_id, created_at, expires_at, sid, last_active) VALUES ('${sha(t)}', 'd1d1d1d1d1', ${NOW}, ${NOW + 900000}, 'cdcdcdcdcdcdcdcd', ${NOW});
             INSERT INTO digest_queue (member_id, book, number, kind, queued_at) VALUES ('d1d1d1d1d1', 'a-book', 40, 'note', ${EARLIER});`);
  const { onRequestGet, onRequestPost } = await import("../functions/api/me.js");
  const cookie = `__Host-tb_session=${t}`;
  const later = [];
  const post = (b) =>
    w.run(async () => {
      const res = await onRequestPost({ request: new Request("https://author.confused4now.org/api/me", { method: "POST", headers: { cookie, origin: "https://author.confused4now.org", "x-author-site": "1", "content-type": "application/json" }, body: JSON.stringify(b) }), env: w.env, waitUntil: (p) => later.push(p) });
      await Promise.all(later.splice(0));
      return res.json();
    });
  const me = async () => (await w.run(async () => (await onRequestGet({ request: new Request("https://author.confused4now.org/api/me", { headers: { cookie } }), env: w.env, waitUntil: (p) => later.push(p) })).json())).member;
  assert.deepEqual([(await me()).notify, (await me()).digest], [true, true], "the default");
  const regOff = async () => (await (await (await import("../functions/api/internal/members.js")).onRequestGet({ request: new Request("https://author.confused4now.org/api/internal/members?book=a-book"), env: w.env })).json()).mentionsOff;
  assert.deepEqual(await w.run(regOff), ["daily-gh", "off-gh"], "digest and off: no instant GitHub mentions");
  assert.deepEqual(await post({ notify: true, digest: false }), { ok: true, notify: true, digest: false });
  assert.deepEqual(w.synced.sort(), ["a-book", "b-book"], "a sync for each of their books");
  assert.deepEqual(await w.run(regOff), ["off-gh"]);
  assert.equal(w.queue().length, 1, "switching to each one keeps what's queued");
  assert.deepEqual(await post({ notify: false }), { ok: true, notify: false, digest: false });
  assert.equal(w.queue().length, 0);
  assert.deepEqual(await w.run(regOff), ["daily-gh", "off-gh"]);
  assert.deepEqual(await post({ digest: true, notify: true }), { ok: true, notify: true, digest: true });
  assert.deepEqual([(await me()).notify, (await me()).digest], [true, true]);
});

// --- the one-time explanation of the switch, in the first reader-item email after it ---

const EXPLAINED_TOP = /^How these emails work now\n\nEmails about reader suggestions have changed\./;

test("explanation: the first immediate email after the switch carries it, once Resend accepts it; then never again", async () => {
  const w = await readerWorld({ explained: 0 });
  w.items[50] = { urgent: true };
  w.resendDown = true;
  await w.notify("a-book", 50);
  assert.equal(w.explained("e1e1e1e1e1"), 0, "not sent: still owed");
  w.resendDown = false;
  w.items[51] = { kind: "note", summary: "Hi", paragraph: { n: 2, url: "x" } };
  assert.deepEqual(await w.notify("a-book", 51), { ok: true, sent: 1, queued: 1 });
  const first = w.mails[0];
  assert.equal(first.to[0], "each@example.org");
  assert.match(first.text, EXPLAINED_TOP);
  assert.match(first.text, /People tab \(https:\/\/author\.confused4now\.org\/#\/a-book\/people\) of the author site: once a day \(the new default\), each one as it comes, or no emails\.\n\n---\n\nA reader left a note on A Book\./);
  assert.match(first.html, /<h2[^>]*>How these emails work now<\/h2>/);
  assert.match(first.html, /<a href="https:\/\/author\.confused4now\.org\/#\/a-book\/people"[^>]*>People tab<\/a>/);
  assert.ok(first.html.indexOf("How these emails work now") < first.html.indexOf("A reader left a note on A Book"), "above the item");
  assert.match(first.text, /you're @mentioned/, "linked to GitHub: the GitHub sentence");
  assert.equal(w.explained("e1e1e1e1e1"), 1);
  assert.equal(w.explained("d1d1d1d1d1"), 0, "queued, not emailed: still owed");
  // The member without a GitHub login, on an urgent item: no GitHub sentence.
  w.db.exec("UPDATE members SET email = 'nomail@example.org' WHERE id = 'a9a9a9a9a9'");
  w.items[53] = { urgent: true };
  await w.notify("a-book", 53);
  const noGh = w.mails.find((m) => m.to[0] === "nomail@example.org");
  assert.match(noGh.text, EXPLAINED_TOP);
  assert.doesNotMatch(noGh.text, /GitHub|@mentioned/);
  assert.equal(noGh.subject, "Urgent: A reader left a note on A Book");
  w.items[52] = {};
  await w.notify("a-book", 52);
  assert.doesNotMatch(w.mails.at(-1).text, /How these emails work now/);
  // Emails off: nothing sent, the setting untouched, nothing marked.
  assert.deepEqual({ ...w.db.prepare("SELECT notify, digest_explained AS e FROM members WHERE id = 'f1f1f1f1f1'").get() }, { notify: 0, e: 0 });
  assert.ok(!w.mails.some((m) => m.to[0] === "off@example.org"));
});

test("explanation: a member's first digest carries it, People tab linked to the email's first book; a failed send leaves it owed", async () => {
  const w = await readerWorld({ explained: 0 });
  w.db.exec(`INSERT INTO digest_queue (member_id, book, number, kind, summary, queued_at) VALUES ('d1d1d1d1d1', 'b-book', 60, 'note', 'b', ${EARLIER}), ('d1d1d1d1d1', 'a-book', 61, 'note', 'a', ${EARLIER});`);
  w.items[60] = {};
  w.items[61] = {};
  w.resendDown = true;
  await w.digest();
  assert.equal(w.explained("d1d1d1d1d1"), 0);
  w.resendDown = false;
  assert.equal((await w.digest()).sent, 1);
  const m = w.mails[0];
  assert.match(m.text, EXPLAINED_TOP);
  assert.match(m.text, /\(https:\/\/author\.confused4now\.org\/#\/a-book\/people\)/, "the first book in the email (a-book sorts first)");
  assert.ok(m.text.indexOf("How these emails work now") < m.text.indexOf("Readers sent"), "above the items");
  assert.match(m.html, /you&#39;re @mentioned/);
  assert.equal(w.explained("d1d1d1d1d1"), 1);
  w.db.exec(`UPDATE members SET digest_day = '2000-01-01'; INSERT INTO digest_queue (member_id, book, number, kind, queued_at) VALUES ('d1d1d1d1d1', 'a-book', 62, 'note', ${EARLIER});`);
  w.items[62] = {};
  await w.digest();
  assert.doesNotMatch(w.mails[1].text, /How these emails work now/);
});

test("explanation: members a book's set-up brings in are new, so they start explained", async () => {
  const w = await readerWorld();
  w.db.exec(`INSERT INTO members (id, display_name, github, created_at) VALUES ('c0c0c0c0c0', 'Old', 'old-gh', ${NOW});`);
  const reg = { books: [{ slug: "c-book", title: "C", status: "live", authors: ["old-gh", "new-gh"], content: { repo: "o/c", live_branch: "main", drafts_branch: "drafts" }, site: { domain: "c.example.org" } }] };
  const saved = w.fetch;
  w.fetch = async (url, init) => (new URL(String(url)).hostname === "raw.githubusercontent.com" ? new Response(JSON.stringify(reg)) : saved(url, init));
  const { adoptNewBooks } = await import("../functions/_lib/core.js");
  await w.run(() => adoptNewBooks(w.env, { id: "c0c0c0c0c0", github: "old-gh" }));
  assert.deepEqual(w.db.prepare("SELECT github, digest_explained AS e FROM members WHERE github IN ('old-gh', 'new-gh') ORDER BY github").all().map((r) => ({ ...r })), [{ github: "new-gh", e: 1 }, { github: "old-gh", e: 0 }]);
});
