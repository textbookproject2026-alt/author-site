// The author site's backend (Cloudflare Pages Functions, batch 2b): helpers every
// endpoint shares. Plain Web APIs only (fetch, crypto.subtle, D1). Request bodies
// and tokens are never logged.

/** The suggest-edit function, production. The only upstream; never from a request. */
export const UPSTREAM = "https://api.confused4now.org"; // the c4n-api Worker; it forwards writes to Vercel (suggest-edit-function README, "What runs where")
/** This site in production: links in emails, and what the function reads back from. */
export const SITE = "https://author.confused4now.org";

export const SESSION_COOKIE = "__Host-tb_session";
export const SESSION_DAYS = 30;
export const SIGNIN_MINUTES = 15;
export const LINK_DAYS = 7;
export const ASSERTION_SECONDS = 60;
/**
 * The "Uptime probe" member (16 Dec 2026): on test-proof-of-concept only, no email, no
 * GitHub login; the suggest-edit Worker signs in as it every 15 minutes (its session is
 * the Worker's PROBE_SESSION secret) to time the author site. It is not a person: never
 * in a book's People list or log, never in the registry (so never in credits or
 * citations), never emailed.
 */
export const PROBE_MEMBER_ID = "0b5e7ab1e0";
const DAY = 86_400_000;

export const now = () => Date.now();

/** A JSON answer. A "set-cookie" may be one value or several (an array). */
export function json(data, status = 200, headers = {}) {
  const h = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
  });
  for (const [k, v] of Object.entries(headers)) for (const one of [v].flat()) h.append(k, one);
  return new Response(JSON.stringify(data), { status, headers: h });
}
export const fail = (status, error, userMessage) => json(userMessage ? { error, userMessage } : { error }, status);

const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
/** A secret for a link, a cookie or an assertion: 32 random bytes, URL-safe (43 characters). */
export const randomToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** A member id: 10 lower-case hex digits ("m-<id>" outside this database). */
export const memberId = () => [...crypto.getRandomValues(new Uint8Array(5))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** SHA-256, hex. Tokens are stored only as this. */
export async function hash(text) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text)));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Emails are compared lower-cased and trimmed. */
export const normEmail = (e) => String(e ?? "").trim().toLowerCase();
export const validEmail = (e) =>
  typeof e === "string" && e.length <= 254 && /^[^\s@<>()",;:\\]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(e);
/** A display name: one line, no control characters, trimmed, at most 80 characters, no "@" (the registry is public). */
export const cleanName = (n) =>
  String(n ?? "")
    .replace(/[\p{Cc}\u2028\u2029]/gu, " ")
    // Invisible and direction-changing characters (all of Unicode's "format" class, and
    // variation selectors): a name must read as it is (it is public).
    .replace(/[\p{Cf}\u034f\u180b-\u180f\ufe00-\ufe0f]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/@/g, "")
    .slice(0, 80);
export const memberNoreply = (id) => `m-${id}@users.noreply.confused4now.org`;

const MAX_JSON = 64 * 1024;
/** A small JSON body (the site's own forms), or {}. */
export async function body(request) {
  try {
    const text = await request.text();
    if (text.length > MAX_JSON) return {};
    const b = JSON.parse(text);
    return b && typeof b === "object" && !Array.isArray(b) ? b : {};
  } catch {
    return {};
  }
}

/**
 * Every request that changes something, and every proxied one, comes from this
 * site's own pages: the same origin (the Origin header, which browsers set on
 * POST and on fetches) and the header the site's fetch adds, which a form or an
 * image on another site can't send. With the SameSite=Lax cookie, that is the CSRF
 * protection.
 */
export function sameSite(request) {
  if (request.headers.get("x-author-site") !== "1") return false;
  const origin = request.headers.get("origin");
  if (origin) return origin === new URL(request.url).origin;
  // Browsers leave Origin off a same-origin GET; Fetch Metadata says where it came from.
  return (request.method === "GET" || request.method === "HEAD") && request.headers.get("sec-fetch-site") === "same-origin";
}

export function cookies(request) {
  const out = {};
  for (const part of (request.headers.get("cookie") ?? "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}
export const sessionCookie = (token, maxAgeSeconds) =>
  `${SESSION_COOKIE}=${token ?? ""}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;

/**
 * The signed-in member, or null: { member, sessionHash, sid }. Expired sessions don't
 * count. "Last active" moves on at most every five minutes (one write, not one per request).
 */
export async function session(request, env) {
  const token = cookies(request)[SESSION_COOKIE];
  if (!token || !TOKEN_RE.test(token)) return null;
  const sessionHash = await hash(token);
  const row = await env.DB.prepare(
    "SELECT m.*, s.sid AS session_sid, s.last_active AS session_last_active FROM sessions s JOIN members m ON m.id = s.member_id WHERE s.id_hash = ? AND s.expires_at > ?",
  )
    .bind(sessionHash, now())
    .first();
  if (!row) return null;
  const { session_sid: stored, session_last_active: last, ...member } = row;
  // A session from before batch 2c has no public handle yet: it gets one now.
  const sid = stored ?? [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!stored || !last || now() - last > 300_000)
    await env.DB.prepare("UPDATE sessions SET last_active = ?, sid = COALESCE(sid, ?) WHERE id_hash = ?").bind(now(), sid, sessionHash).run().catch(() => {});
  return { member, sessionHash, sid };
}

export async function booksOf(env, id) {
  const { results } = await env.DB.prepare("SELECT book FROM book_members WHERE member_id = ? ORDER BY book").bind(id).all();
  return results.map((r) => r.book);
}
export async function onBook(env, id, book) {
  if (typeof book !== "string" || !book) return false;
  return !!(await env.DB.prepare("SELECT 1 AS x FROM book_members WHERE member_id = ? AND book = ?").bind(id, book).first());
}

/** One line of a book's People log. `actor` is a member row ({ id, display_name }) or a name. */
export async function audit(env, book, actor, action, subjectName) {
  const id = typeof actor === "object" && actor ? actor.id : null;
  const name = typeof actor === "object" && actor ? actor.display_name : String(actor);
  await env.DB.prepare("INSERT INTO audit (book, at, actor_id, actor_name, action, subject_name) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(book, now(), id, name, action, subjectName)
    .run();
}

/** At most `limit` uses of `key` per window of `seconds`; true when this one is allowed. */
export async function allow(env, key, limit, seconds, t = now()) {
  const window = Math.floor(t / (seconds * 1000));
  const row = await env.DB.prepare(
    "INSERT INTO rate (key, window, count, expires_at) VALUES (?, ?, 1, ?) ON CONFLICT(key, window) DO UPDATE SET count = count + 1 RETURNING count",
  )
    .bind(key, window, (window + 1) * seconds * 1000)
    .first();
  return (row?.count ?? 1) <= limit;
}

// Rate-limit keys never hold an IP address: HMAC-SHA256(IP, a random salt per UTC day),
// as the suggest-edit Worker does (its lib/common.mjs hashKey). The salt lives in this
// site's own D1 (`salts`, migration 0003), so every isolate agrees; the first request
// of a new day makes the next salt and deletes the days before (and every count whose
// window is over), so once a day is over its keys can't be tied to an address.
const hexOf = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
let salted = { day: -1, key: null };

/** The caller's address as a limiter key: "h:" + 64 hex. The address itself goes nowhere. */
export async function ipKey(env, request, t = now()) {
  const day = Math.floor(t / DAY);
  if (salted.day !== day) {
    const [, , row] = await env.DB.batch([
      env.DB.prepare("DELETE FROM salts WHERE day < ?").bind(day),
      env.DB.prepare("DELETE FROM rate WHERE expires_at < ?").bind(t),
      env.DB.prepare("INSERT INTO salts (day, salt) VALUES (?, ?) ON CONFLICT (day) DO UPDATE SET day = day RETURNING salt")
        .bind(day, hexOf(crypto.getRandomValues(new Uint8Array(32)))),
    ]);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(row.results[0].salt), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    salted = { day, key };
  }
  const ip = request.headers.get("cf-connecting-ip") ?? "unknown";
  return `h:${hexOf(await crypto.subtle.sign("HMAC", salted.key, new TextEncoder().encode(ip)))}`;
}

/** The salt is per isolate: tests start each day fresh. */
export const testing = { resetSalt: () => { salted = { day: -1, key: null }; }, resetRegistry: () => { registryCache = null; } };

/** The registry, public (raw GitHub), cached for a minute in this isolate. */
let registryCache = null;
export async function registry() {
  if (registryCache && now() - registryCache.at < 60_000) return registryCache.data;
  const res = await fetch("https://raw.githubusercontent.com/textbookproject2026-alt/textbook-registry/main/registry.json", { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`registry: HTTP ${res.status}`);
  const data = await res.json();
  registryCache = { at: now(), data };
  return data;
}
/** A registered book that isn't retired, or null. */
export async function bookEntry(slug) {
  if (typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) return null;
  const r = await registry();
  return r.books.find((b) => b.slug === slug && b.status !== "retired") ?? null;
}

/** A book's "Download a copy" link: its drafts as a zip. The same rule as suggest-edit-function author/author-read.js zipUrl (test/functions.test.mjs checks). */
export const zipUrl = (b) => `https://github.com/${b.content.repo}/archive/refs/heads/${b.content.drafts_branch.split("/").map(encodeURIComponent).join("/")}.zip`;

/**
 * GET /fn/author-read?what=books, answered here (16 Dec 2026): this database says which
 * books, the registry what they are. The same shape as the function's answer
 * (author/author-read.js), retired books left out. Throws if the registry can't be read.
 */
export async function booksAnswer(env, id) {
  const mine = new Set(await booksOf(env, id));
  const reg = mine.size ? await registry() : { books: [] };
  return {
    login: `m-${id}`,
    books: reg.books
      .filter((b) => b.status !== "retired" && mine.has(b.slug))
      .map((b) => ({
        slug: b.slug, title: b.title, status: b.status, repo: b.content.repo,
        drafts_branch: b.content.drafts_branch, live_branch: b.content.live_branch,
        domain: b.site.domain, zip: zipUrl(b),
        ...(b.sandbox === true ? { sandbox: true } : {}),
      })),
  };
}

/** A book's title as invitations say it: a test book (registry `sandbox: true`) says so. */
export const bookTitle = (entry, fallback = "") => `${entry?.title ?? fallback}${entry?.sandbox === true ? " (test book)" : ""}`;

/**
 * One request to the suggest-edit function as `memberId`. Since 16 Dec 2026 it carries a
 * signed assertion (suggest-edit-function lib/member.mjs): "Authorization: Member
 * v2.<payload>.<sig>", payload = base64url JSON { id, name, github, book, books, binding,
 * exp }, sig = base64url HMAC-SHA-256 with ASSERTION_SECRET. The function checks it
 * itself, with no read-back here (that round trip stalled now and then). Before signing,
 * the member must still be on `book` (or, for no book, the assertion lists their books).
 * The single-use row is still written for one release, so rolling this site back to the
 * read-back still works (remove with the read-back, 6 Jan 2027). Without the secret (a
 * preview), only the row and its id go, as before. The fetch carries only a content type,
 * this site's origin and the assertion. Returns the Response; throws if the function
 * can't be reached, or if the member is no longer on the book (a 403 from the caller's
 * own check has already caught that, so it is a race).
 */
export async function upstream(env, memberId, { method = "GET", endpoint, params = new URLSearchParams(), bodyText = "", book = "", signal }) {
  const id = randomToken();
  const binding = await bindingOf({ method, endpoint, params, bodyText, book });
  const exp = now() + ASSERTION_SECONDS * 1000;
  const [, who, on] = await env.DB.batch([
    env.DB.prepare("INSERT INTO assertions (id_hash, member_id, book, binding_hash, expires_at) VALUES (?, ?, ?, ?, ?)").bind(await hash(id), memberId, book, binding, exp),
    env.DB.prepare("SELECT id, display_name, github FROM members WHERE id = ?").bind(memberId),
    env.DB.prepare("SELECT book FROM book_members WHERE member_id = ? ORDER BY book").bind(memberId),
  ]);
  let auth = `Member ${id}`;
  const m = who.results[0];
  const books = on.results.map((r) => r.book);
  if (env.ASSERTION_SECRET && m) {
    if (book && !books.includes(book)) throw new Error("not on this book");
    const payload = { id: m.id, name: m.display_name, github: m.github ?? null, book, books: book ? [book] : books, binding, exp };
    auth = `Member ${await signAssertion(env.ASSERTION_SECRET, payload)}`;
  }
  const headers = { authorization: auth, origin: SITE, accept: "application/json" };
  if (method !== "GET") headers["content-type"] = "application/json";
  const query = params.toString();
  return fetch(`${UPSTREAM}/api/${endpoint}${query ? `?${query}` : ""}`, { method, headers, body: method === "GET" ? undefined : bodyText, redirect: "manual", signal });
}

/** "v2.<base64url JSON>.<base64url HMAC-SHA-256 of that>", as the function checks it. */
export async function signAssertion(secret, payload) {
  const p = b64url(new TextEncoder().encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `v2.${p}.${b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(p))))}`;
}

/** Whether a member is the platform's maintainer (the GitHub login in PLATFORM_OWNER). */
export const isMaintainer = (env, member) =>
  !!member?.github && member.github.toLowerCase() === String(env.PLATFORM_OWNER ?? "").toLowerCase();

/**
 * One email through Resend: { to, subject, text, html }. Returns Resend's id or throws.
 * MAIL_REPLY_TO (optional) must be an address on the sending domain: a freemail
 * Reply-To under a confused4now.org From costs 2.75 SpamAssassin points
 * (FREEMAIL_FORGED_REPLYTO, mail-tester 14 Oct), so none is better than that.
 */
export async function sendMail(env, { to, subject, text, html }) {
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Error("mail: not configured");
  const res = await fetch("https://api.resend.com/emails", {
    signal: AbortSignal.timeout(10000),
    method: "POST",
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], ...(env.MAIL_REPLY_TO ? { reply_to: env.MAIL_REPLY_TO } : {}), subject, text, html }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`mail: Resend answered ${res.status}`);
  return out.id;
}

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/**
 * A short, plain email in the platform's name: a few lines, one button, the link
 * written out too, and a text part. Names and summaries go in escaped.
 */
export function mailBody({ lines, button, url, footer }) {
  const text = [...lines, "", `${button}: ${url}`, "", footer].join("\n");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Confused for Now</title></head><body style="margin:0;padding:24px 16px;background:#ffffff;color:#2b2b2b;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:480px;margin:0 auto">
${lines.map((l) => `<p style="margin:0 0 12px">${esc(l)}</p>`).join("\n")}
<p style="margin:20px 0"><a href="${esc(url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#52562f;color:#ffffff;text-decoration:none;font-weight:600">${esc(button)}</a></p>
<p style="margin:0 0 12px;font-size:14px;color:#5f6368">Or open this link: <a href="${esc(url)}" style="color:#52562f;word-break:break-all">${esc(url)}</a></p>
<p style="margin:24px 0 0;font-size:14px;color:#5f6368">${esc(footer)}</p>
</div></body></html>`;
  return { text, html };
}

/**
 * Where links in emails point: this site in production. On a preview deployment,
 * that preview (so a test there links back to itself).
 */
export function linkOrigin(request) {
  const o = new URL(request.url).origin;
  return /^https:\/\/[a-z0-9-]+\.c4n-author-site\.pages\.dev$/.test(o) ? o : SITE;
}

// --- the request binding, exactly as the suggest-edit function computes it (lib/member.mjs) ---

export function canonicalQuery(params) {
  return [...params]
    .filter(([k]) => k !== "route")
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join("&");
}
export async function bindingOf({ method, endpoint, params, bodyText, book }) {
  return hash([method.toUpperCase(), `/api/${endpoint}`, canonicalQuery(params), await hash(bodyText), book].join("\n"));
}

/**
 * A new book (provisioned since batch 2b) arrives with its people as GitHub logins in
 * the registry's `authors`, and no members here yet. When one of those logins signs
 * in, each such book adopts its registry authors once: linked members are added,
 * missing ones are made (GitHub-linked, no email, "needs an email address"). A book
 * that already has members here is never touched: from then on the author site
 * decides, and the registry follows it.
 */
export async function adoptNewBooks(env, member) {
  if (!member?.github) return;
  let reg;
  try {
    reg = await registry();
  } catch {
    return;
  }
  const mine = reg.books.filter(
    (b) => b.status !== "retired" && (b.authors ?? []).some((a) => a.toLowerCase() === member.github.toLowerCase()),
  );
  for (const b of mine) {
    const has = await env.DB.prepare("SELECT 1 AS x FROM book_members WHERE book = ? LIMIT 1").bind(b.slug).first();
    if (has) continue;
    for (const login of b.authors ?? []) {
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(login)) continue;
      let m = await env.DB.prepare("SELECT id FROM members WHERE github = ?").bind(login).first();
      if (!m) {
        m = { id: memberId() };
        await env.DB.prepare("INSERT INTO members (id, display_name, github, created_at, digest_explained) VALUES (?, ?, ?, ?, 1)").bind(m.id, login, login, now()).run();
      }
      await env.DB.prepare("INSERT OR IGNORE INTO book_members (book, member_id, added_at) VALUES (?, ?, ?)").bind(b.slug, m.id, now()).run();
    }
    await audit(env, b.slug, "The platform", "joined", `${(b.authors ?? []).length} people from the book's set-up`);
  }
}

/** Now and then, after answering: expired links, sessions, assertions and old rate windows go. */
export function prune(env, waitUntil) {
  if (Math.random() > 0.05) return;
  const t = now();
  waitUntil(
    env.DB.batch([
      env.DB.prepare("DELETE FROM links WHERE expires_at < ?").bind(t - DAY),
      env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(t),
      env.DB.prepare("DELETE FROM assertions WHERE expires_at < ?").bind(t - 3_600_000),
      env.DB.prepare("DELETE FROM rate WHERE expires_at < ?").bind(t),
      // On no book and signed in nowhere (a test book they were on was removed, at most
      // 30 days ago: a sign-in's life): their email goes. The name stays in the credits.
      env.DB.prepare(
        "UPDATE members SET email = NULL WHERE email IS NOT NULL AND NOT EXISTS (SELECT 1 FROM book_members b WHERE b.member_id = members.id) AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.member_id = members.id AND s.expires_at > ?)",
      ).bind(t),
      // A browser not signed in on for 400 days (its cookie's life) is forgotten.
      env.DB.prepare("DELETE FROM devices WHERE first_seen < ? AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.member_id = devices.member_id)").bind(t - 400 * DAY),
    ]).catch(() => {}),
  );
}
