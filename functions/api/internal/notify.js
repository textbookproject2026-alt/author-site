// POST /api/internal/notify { book, number } — a reader just sent a proposal, note or
// suggestion on a book (the suggest-edit function calls this after opening it).
// Members of that book who have emails on, and an email address, hear about it:
//   - by default (members.digest = 1) it waits in digest_queue for their one email a
//     day (api/internal/digest.js); queueing sends nothing, so it uses no budget;
//   - members who chose "each one as it comes", and everyone with emails on when the
//     reader marked the item urgent, get one email now: what it is, the paragraph's
//     link, and a button to review it. If that email can't go (the sending budget is
//     used up, or Resend fails), the item is queued for the digest instead.
// A member's first reader-item email since the switch (members.digest_explained = 0)
// starts with how these emails work now (digest.js withExplainer); marked once Resend
// has accepted it, so a failed send leaves it for the next email.
//
// No secret, so nothing in the call is trusted: the item is read from the book's
// repository with the platform's App (the suggest-edit function's mode=item, from
// the hard-coded UPSTREAM), which answers only for an item that exists, is labelled
// as a proposal, note or suggestion, and was opened by the platform's App or carries
// its attribution line; anything else is 404 here too. The email's words come from
// that answer, never from the caller. At most one email per item per member
// (recorded in D1 before sending). Rate-limited per caller before the check, and per
// book and overall for the emails sent now once an item has passed it, so a burst of real items can't use up
// the sending quota and a burst of junk can't use up the real items' budget.
import { UPSTREAM, allow, body, bookEntry, fail, ipKey, json, linkOrigin, mailBody, now, sendMail } from "../../_lib/core.js";
import { KIND, withExplainer } from "../../_lib/digest.js";

const PER_BOOK_PER_HOUR = 30;
const OVERALL_PER_HOUR = 120;
const PER_CALLER_PER_HOUR = 120;

export async function onRequestPost({ request, env }) {
  const b = await body(request);
  const number = Number(b.number);
  const entry = await bookEntry(b.book).catch(() => null);
  if (!entry || !Number.isInteger(number) || number < 1 || number > 1e7) return fail(404, "not found");
  if (!(await allow(env, `notify:${await ipKey(env, request)}`, PER_CALLER_PER_HOUR, 3600))) return fail(429, "rate limited");

  const res = await fetch(`${UPSTREAM}/api/page-revision?mode=item&book=${encodeURIComponent(entry.slug)}&number=${number}`, { redirect: "manual", signal: AbortSignal.timeout(8000) });
  if (res.status === 404) return fail(404, "not found");
  if (!res.ok) return fail(502, "upstream");
  const item = await res.json().catch(() => null);
  if (!item || item.number !== number || !Object.hasOwn(KIND, item.kind)) return fail(404, "not found");
  if (item.state !== "open") return json({ ok: true, sent: 0 });
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.email, m.digest, m.digest_explained, m.github FROM book_members bm JOIN members m ON m.id = bm.member_id
     WHERE bm.book = ? AND m.notify = 1 AND m.email IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM notified n WHERE n.book = bm.book AND n.number = ? AND n.member_id = m.id)`,
  )
    .bind(entry.slug, number)
    .all();
  // Nobody new to tell (a repeat call): costs no budget, so repeats can't crowd out new items.
  if (!results.length) return json({ ok: true, sent: 0, queued: 0 });

  const urgent = item.urgent === true;
  const what = KIND[item.kind];
  // A reader wrote the summary: short, and only ever as text (mailBody and digestMail escape it).
  const summary = typeof item.summary === "string" ? item.summary.slice(0, 200) : "";
  const n = Number.isInteger(item.paragraph?.n) ? item.paragraph.n : null;
  const queue = (id) =>
    env.DB.prepare("INSERT OR IGNORE INTO digest_queue (member_id, book, number, kind, summary, paragraph, queued_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, entry.slug, number, item.kind, summary, n, now())
      .run();
  const nowList = results.filter((r) => urgent || !r.digest);
  // The budget is only for emails sent now; without it, they wait for the digest.
  const budget = nowList.length > 0 && (await allow(env, `notify:book:${entry.slug}`, PER_BOOK_PER_HOUR, 3600)) && (await allow(env, "notify:all", OVERALL_PER_HOUR, 3600));
  const mail = mailBody({
    lines: [
      ...(urgent ? ["The reader marked this urgent."] : []),
      `A reader ${what} ${entry.title}.`,
      ...(summary ? [`The reader wrote (their words, not ours): “${summary}”`] : []),
      ...(n ? [`Where: ¶${n}`] : []),
    ],
    button: "Review in the author site",
    url: `${linkOrigin(request)}/#/${entry.slug}/drafts`,
    footer: "You get these because of your email choice on the People tab of the author site.",
  });
  let sent = 0;
  let queued = 0;
  for (const r of results) {
    // Recorded first: a retry, or a second call for the same item, sends nothing.
    const fresh = await env.DB.prepare("INSERT OR IGNORE INTO notified (book, number, member_id, at) VALUES (?, ?, ?, ?) RETURNING member_id")
      .bind(entry.slug, number, r.id, now())
      .first();
    if (!fresh) continue;
    if (budget && nowList.includes(r)) {
      try {
        // Their first reader-item email since the switch explains it (once Resend has it).
        const body = r.digest_explained ? mail : withExplainer(mail, linkOrigin(request), entry.slug, { github: !!r.github });
        await sendMail(env, { to: r.email, subject: `${urgent ? "Urgent: " : ""}A reader ${what} ${entry.title}`, ...body });
        if (!r.digest_explained) await env.DB.prepare("UPDATE members SET digest_explained = 1 WHERE id = ?").bind(r.id).run();
        sent++;
        continue;
      } catch (err) {
        console.error(`notify: ${err.message}; queued for the digest`);
      }
    }
    await queue(r.id);
    queued++;
  }
  return json({ ok: true, sent, queued });
}

/** Anything but POST. */
export const onRequest = () => new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { "content-type": "application/json", "x-content-type-options": "nosniff", allow: "POST" } });
