// GET /api/me — who is signed in: { member: { id, name, email, github, notify, digest,
//   maintainer }, books: [slug], is_maintainer, githubSignin } or { member: null, githubSignin }.
//   is_maintainer: the suggest-edit function says this member may make and remove test
//   books (its MAINTAINER_MEMBER_IDS); it checks again on every such request, so this
//   only decides what the page shows.
// POST /api/me { notify?, digest? } — how they hear about reader items: notify false is
//   no emails (and empties their digest queue); digest true is once a day as a summary,
//   false each one as it comes. The registry's mentions_off follows (author-sync).
// POST /api/me { email } — a member moved over from GitHub gives an address: a link
//   goes there, and the address is theirs once they open it (api/invite.js, claim).
import { adoptNewBooks, allow, audit, body, booksOf, fail, isMaintainer, json, linkOrigin, mailBody, normEmail, prune, sameSite, sendMail, session, upstream, validEmail } from "../_lib/core.js";
import { createLink } from "../_lib/links.js";
import { requestSync } from "../_lib/sync.js";

// Every page load waits on this, so nothing here may hang (16 Dec 2026: "Loading…" for a
// minute after a sign-in link). The maintainer check (a round trip to the suggest-edit
// function and back) and adoptNewBooks (a registry fetch) run alongside, are cached per
// member in this isolate, and the maintainer check gives up after 4 s.
const MAINTAINER_TTL = 10 * 60_000;
const ADOPT_TTL = 60 * 60_000;
const maintainerSeen = new Map();
const adoptedAt = new Map();

export async function onRequestGet({ request, env, waitUntil }) {
  prune(env, waitUntil);
  const t0 = Date.now();
  const s = await session(request, env);
  const githubSignin = env.GITHUB_SIGNIN !== "off";
  if (!s) return json({ member: null, githubSignin });
  const m = s.member;
  const tSession = Date.now() - t0;
  const timed = async (p) => {
    const t = Date.now();
    const v = await p;
    return [v, Date.now() - t];
  };
  // adoptNewBooks only matters to someone on no book yet: anyone else is answered first.
  const listed = async () => {
    const mine = await booksOf(env, m.id);
    if (mine.length) {
      waitUntil(adoptOnce(env, m));
      return mine;
    }
    await adoptOnce(env, m);
    return booksOf(env, m.id);
  };
  const [[books, tBooks], [is_maintainer, tMaint]] = await Promise.all([timed(listed()), timed(testBookMaintainer(env, m.id))]);
  return json(
    {
      member: { id: m.id, name: m.display_name, email: m.email, github: m.github, notify: !!m.notify, digest: !!m.digest, maintainer: isMaintainer(env, m) },
      books,
      is_maintainer,
      githubSignin,
    },
    200,
    { "server-timing": `session;dur=${tSession}, books;dur=${tBooks}, maintainer;dur=${tMaint}, total;dur=${Date.now() - t0}` },
  );
}

/** adoptNewBooks at most once an hour per member in this isolate; never fails the page. */
async function adoptOnce(env, m) {
  if (!m.github) return;
  const last = adoptedAt.get(m.id);
  if (last && Date.now() - last < ADOPT_TTL) return;
  try {
    await adoptNewBooks(env, m);
    adoptedAt.set(m.id, Date.now());
  } catch (err) {
    console.error(`me: adoptNewBooks: ${err.message}`);
  }
}

/** Whether the function lets this member make test books (false if it can't be asked in 4 s). */
async function testBookMaintainer(env, id) {
  const hit = maintainerSeen.get(id);
  if (hit && Date.now() - hit.at < MAINTAINER_TTL) return hit.value;
  try {
    const value = (await upstream(env, id, { endpoint: "maintainer/test-books", signal: AbortSignal.timeout(4000) })).status === 200;
    maintainerSeen.set(id, { at: Date.now(), value });
    return value;
  } catch (err) {
    console.error(`me: maintainer check: ${err.message}`);
    return false;
  }
}

export async function onRequestPost({ request, env, waitUntil }) {
  if (!sameSite(request)) return fail(403, "cross-site request");
  const s = await session(request, env);
  if (!s) return fail(401, "signed out", "Please sign in again.");
  const b = await body(request);
  if (typeof b.notify === "boolean" || typeof b.digest === "boolean") {
    const notify = typeof b.notify === "boolean" ? b.notify : !!s.member.notify;
    const digest = typeof b.digest === "boolean" ? b.digest : !!s.member.digest;
    await env.DB.batch([
      env.DB.prepare("UPDATE members SET notify = ?, digest = ? WHERE id = ?").bind(notify ? 1 : 0, digest ? 1 : 0, s.member.id),
      ...(notify ? [] : [env.DB.prepare("DELETE FROM digest_queue WHERE member_id = ?").bind(s.member.id)]),
    ]);
    // GitHub @mentions email at once, so the registry's mentions_off follows this choice.
    if (s.member.github) for (const book of await booksOf(env, s.member.id)) waitUntil(requestSync(env, book));
    return json({ ok: true, notify, digest });
  }
  if ("email" in b) {
    if (s.member.email) return fail(409, "has email", "You already sign in with an email address.");
    const email = normEmail(b.email);
    if (!validEmail(email)) return fail(400, "bad email", "That doesn't look like an email address.");
    if (!(await allow(env, `claim:${s.member.id}`, 5, 3600))) return fail(429, "rate limited", "Too many tries. Wait a little.");
    const token = await createLink(env, { kind: "claim", memberId: s.member.id, email, createdBy: s.member.id });
    const mail = mailBody({
      lines: [`Hello ${s.member.display_name},`, "Open this link to sign in to the author site on Confused for Now with this email address from now on."],
      button: "Use this address",
      url: `${linkOrigin(request)}/#/claim/${token}`,
      footer: "If you didn't ask for this, you can ignore it.",
    });
    try {
      await sendMail(env, { to: email, subject: "Confirm your email for Confused for Now", ...mail });
    } catch (err) {
      console.error(`claim mail: ${err.message}`);
      return fail(502, "mail", "The email couldn't be sent just now. Try again in a moment.");
    }
    for (const book of await booksOf(env, s.member.id)) await audit(env, book, s.member, "email-requested", s.member.display_name);
    return json({ ok: true, sent: true });
  }
  return fail(400, "nothing to change");
}
