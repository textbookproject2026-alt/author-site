// POST /api/internal/digest — send the reader-item digests that are due (17 Dec 2026).
// The suggest-edit Worker calls this from its five-minute jobs (lib/member.mjs
// nudgeDigests). No secret, and harmless to call at any time: it does nothing before
// DIGEST_HOUR (DIGEST_TZ local time), sends each member at most one digest per local
// day (members.digest_day, set before sending) holding only items queued before that
// day's DIGEST_HOUR:00 (sendCutoff; later ones wait for tomorrow's), and words come only from the queue,
// which holds what the suggest-edit function said about each item.
//
// Each call: rows for members with emails off, no address, or no longer on that book
// go; then up to MEMBERS_PER_CALL due members are handled. Each queued item is read
// again from the suggest-edit function (mode=item, at most CHECKS_PER_CALL a call):
// gone (404) or closed, it is dropped; an error counts as still open. Nothing still
// open: no email. A failed send puts digest_day back and keeps the rows for the next call.
// A member's first reader-item email since the switch carries the explanation of it
// (withExplainer), marked digest_explained once Resend accepts it.
import { UPSTREAM, allow, bookEntry, json, linkOrigin, now, sendMail } from "../../_lib/core.js";
import { digestMail, digestSettings, localClock, sendCutoff, withExplainer } from "../../_lib/digest.js";

const MEMBERS_PER_CALL = 5;
const CHECKS_PER_CALL = 20;
const DIGESTS_PER_HOUR = 60;

export async function onRequestPost({ request, env }) {
  const { tz, hour } = digestSettings(env);
  const t = now();
  const clock = localClock(t, tz);
  if (clock.hour < hour) return json({ ok: true, sent: 0, why: "too early" });
  const today = clock.day;
  // Only what was queued before today's sending time: later items are tomorrow's.
  const cutoff = sendCutoff(t, { tz, hour });

  await env.DB.prepare(
    `DELETE FROM digest_queue WHERE member_id IN (SELECT id FROM members WHERE notify = 0 OR email IS NULL)
       OR NOT EXISTS (SELECT 1 FROM book_members bm WHERE bm.book = digest_queue.book AND bm.member_id = digest_queue.member_id)`,
  ).run();
  const { results: due } = await env.DB.prepare(
    `SELECT m.id, m.email, m.digest_day, m.digest_explained, m.github FROM members m
     WHERE (m.digest_day IS NULL OR m.digest_day <> ?) AND EXISTS (SELECT 1 FROM digest_queue q WHERE q.member_id = m.id AND q.queued_at < ?)
     ORDER BY m.id LIMIT ?`,
  )
    .bind(today, cutoff, MEMBERS_PER_CALL)
    .all();

  const open = new Map(); // "book#number" -> still open?
  const check = async (book, number) => {
    const key = `${book}#${number}`;
    if (!open.has(key)) {
      if (open.size >= CHECKS_PER_CALL) return null; // not checked this call
      let state = true;
      try {
        const res = await fetch(`${UPSTREAM}/api/page-revision?mode=item&book=${encodeURIComponent(book)}&number=${number}`, { redirect: "manual", signal: AbortSignal.timeout(8000) });
        if (res.status === 404) state = false;
        else if (res.ok) state = (await res.json().catch(() => ({}))).state !== "closed";
      } catch {
        /* an error: still open */
      }
      open.set(key, state);
      if (!state) await env.DB.prepare("DELETE FROM digest_queue WHERE book = ? AND number = ?").bind(book, number).run();
    }
    return open.get(key);
  };

  let sent = 0;
  for (const m of due) {
    const { results: rows } = await env.DB.prepare("SELECT book, number, kind, summary, paragraph FROM digest_queue WHERE member_id = ? AND queued_at < ? ORDER BY book, queued_at").bind(m.id, cutoff).all();
    // Out of checks before this member's first item: they wait for the next call.
    if (open.size >= CHECKS_PER_CALL && rows.some((r) => !open.has(`${r.book}#${r.number}`))) break;
    // Claimed before anything is sent: a call alongside this one skips them.
    const claimed = await env.DB.prepare("UPDATE members SET digest_day = ? WHERE id = ? AND (digest_day IS NULL OR digest_day <> ?)").bind(today, m.id, today).run();
    if (!claimed.meta?.changes) continue;
    const keep = [];
    for (const r of rows) if ((await check(r.book, r.number)) !== false) keep.push(r); // null (unchecked) counts as open
    if (!keep.length) continue; // nothing to report today: no email
    const putBack = () => env.DB.prepare("UPDATE members SET digest_day = ? WHERE id = ?").bind(m.digest_day, m.id).run();
    if (!(await allow(env, "digest:all", DIGESTS_PER_HOUR, 3600))) {
      await putBack(); // over the hour's cap: next call
      break;
    }
    const books = [];
    for (const r of keep) {
      let b = books.find((x) => x.slug === r.book);
      if (!b) books.push((b = { slug: r.book, title: (await bookEntry(r.book).catch(() => null))?.title ?? r.book, items: [] }));
      b.items.push({ kind: r.kind, summary: r.summary, paragraph: r.paragraph });
    }
    try {
      const mail = digestMail(books, linkOrigin(request));
      // Their first reader-item email since the switch explains it (once Resend has it).
      await sendMail(env, { to: m.email, ...(m.digest_explained ? mail : withExplainer(mail, linkOrigin(request), books[0].slug, { github: !!m.github })) });
    } catch (err) {
      console.error(`digest: ${err.message}`);
      await putBack();
      continue;
    }
    sent++;
    if (!m.digest_explained) await env.DB.prepare("UPDATE members SET digest_explained = 1 WHERE id = ?").bind(m.id).run();
    await env.DB.prepare("DELETE FROM digest_queue WHERE member_id = ? AND queued_at < ? AND (book || '#' || number) IN (SELECT value FROM json_each(?))")
      .bind(m.id, cutoff, JSON.stringify(keep.map((r) => `${r.book}#${r.number}`)))
      .run();
  }
  return json({ ok: true, sent, due: due.length });
}

/** Anything but POST. */
export const onRequest = () => new Response(JSON.stringify({ error: "method not allowed" }), { status: 405, headers: { "content-type": "application/json", "x-content-type-options": "nosniff", allow: "POST" } });
