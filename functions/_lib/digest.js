// Reader-item emails as one digest a day (17 Dec 2026): the settings, the local clock
// and the email itself. functions/api/internal/notify.js queues items here;
// functions/api/internal/digest.js sends each member's digest once a day.
import { esc } from "./core.js";

export const KIND = { edit: "proposed an edit to", note: "left a note on", suggestion: "suggested a change to" };
const NOUN = { edit: "A proposed edit", note: "A note", suggestion: "A suggestion" };

/** DIGEST_TZ (an IANA zone, default Europe/Amsterdam) and DIGEST_HOUR (0–23, default 7). */
export function digestSettings(env) {
  let tz = "Europe/Amsterdam";
  try {
    if (env.DIGEST_TZ) tz = new Intl.DateTimeFormat("en", { timeZone: env.DIGEST_TZ }).resolvedOptions().timeZone;
  } catch {
    /* not a zone: the default */
  }
  const h = Number(env.DIGEST_HOUR);
  return { tz, hour: Number.isInteger(h) && h >= 0 && h <= 23 ? h : 7 };
}

/** The local date (YYYY-MM-DD) and hour (0–23) at time t in zone tz. */
export function localClock(t, tz) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(t))
      .map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

/**
 * The epoch ms of DIGEST_HOUR:00 local time on t's local day: only items queued before
 * it go in that day's digest; later ones wait for the next. The zone's offset is read
 * from Intl at t, then again at the first answer, so a day with a clock change (always
 * at 02:00 or 03:00 local, before any sending hour of 4 or later) comes out right.
 */
export function sendCutoff(t, { tz, hour }) {
  const offset = (at) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
        .formatToParts(new Date(at))
        .map((x) => [x.type, Number(x.value)]),
    );
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
  };
  const [y, m, d] = localClock(t, tz).day.split("-").map(Number);
  const wall = Date.UTC(y, m - 1, d, hour);
  const first = wall - offset(t);
  return wall - offset(first);
}

/** One item, one line: what it is, where, and the reader's words (as text, escaped later). */
export function itemLine({ kind, summary, paragraph }) {
  const where = Number.isInteger(paragraph) ? ` on ¶${paragraph}` : "";
  return `${NOUN[kind] ?? "An item"}${where}${summary ? `: “${summary}”` : ""}`;
}

/**
 * The digest: books = [{ slug, title, items: [{ kind, summary, paragraph }] }].
 * { subject, text, html }, in mailBody's style, one "Review in the author site" button per book.
 */
export function digestMail(books, origin) {
  const total = books.reduce((n, b) => n + b.items.length, 0);
  const things = total === 1 ? "1 new reader item" : `${total} new reader items`;
  const subject = books.length === 1 ? `${things} on ${books[0].title}` : `${things} on your books`;
  const footer = "You get this summary once a day because of your email choice on the People tab of the author site. Urgent items come at once.";
  const url = (b) => `${origin}/#/${b.slug}/drafts`;
  const text = [
    `Readers sent ${things} since your last summary.`,
    ...books.flatMap((b) => ["", b.title, ...b.items.map((i) => `- ${itemLine(i)}`), `Review in the author site: ${url(b)}`]),
    "",
    footer,
  ].join("\n");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Confused for Now</title></head><body style="margin:0;padding:24px 16px;background:#ffffff;color:#2b2b2b;font-family:-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5">
<div style="max-width:480px;margin:0 auto">
<p style="margin:0 0 12px">${esc(`Readers sent ${things} since your last summary.`)}</p>
${books
  .map(
    (b) => `<h2 style="margin:24px 0 8px;font-size:18px">${esc(b.title)}</h2>
<ul style="margin:0 0 12px;padding-left:20px">${b.items.map((i) => `<li style="margin:0 0 6px">${esc(itemLine(i))}</li>`).join("")}</ul>
<p style="margin:12px 0 20px"><a href="${esc(url(b))}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#52562f;color:#ffffff;text-decoration:none;font-weight:600">Review in the author site</a></p>`,
  )
  .join("\n")}
<p style="margin:24px 0 0;font-size:14px;color:#5f6368">${esc(footer)}</p>
</div></body></html>`;
  return { subject, text, html };
}

// The one-time explanation of the switch (17 Dec 2026), at the top of a member's first
// reader-item email after it: the digest or an immediate one. members.digest_explained.
export const EXPLAINER_HEADING = "How these emails work now";
const EXPLAINER_ALL = [
  "Emails about reader suggestions have changed. Instead of one email for every proposal, note or suggestion, you now get one summary each morning listing what readers sent on your books since the last one. On a day with nothing new, you get nothing.",
  "Readers can now mark something as urgent, such as a wrong figure or a broken instruction. You hear about those straight away, whatever your setting.",
];
// Only for a member with a GitHub login: nobody else was ever @mentioned.
const EXPLAINER_GITHUB = "GitHub will also stop emailing you when you're @mentioned on new reader suggestions; this summary replaces those emails.";
const CHOICE = ["You can change this at any time on the ", "People tab", " of the author site: once a day (the new default), each one as it comes, or no emails."];

/**
 * { text, html } (from mailBody or digestMail) with the explanation at the top, above
 * the items. "People tab" links to `${origin}/#/<slug>/people`. The GitHub sentence
 * only when the member has a GitHub login.
 */
export function withExplainer({ text, html, ...rest }, origin, slug, { github = false } = {}) {
  const url = `${origin}/#/${slug}/people`;
  const EXPLAINER = github ? [...EXPLAINER_ALL, EXPLAINER_GITHUB] : EXPLAINER_ALL;
  const t = [EXPLAINER_HEADING, "", ...EXPLAINER.flatMap((p) => [p, ""]), `${CHOICE[0]}${CHOICE[1]} (${url})${CHOICE[2]}`, "", "---", "", text].join("\n");
  const block = `<div style="margin:0 0 24px;padding:16px;border-radius:8px;background:#f4f4ef">
<h2 style="margin:0 0 8px;font-size:18px">${esc(EXPLAINER_HEADING)}</h2>
${EXPLAINER.map((p) => `<p style="margin:0 0 12px">${esc(p)}</p>`).join("\n")}
<p style="margin:0">${esc(CHOICE[0])}<a href="${esc(url)}" style="color:#52562f">${esc(CHOICE[1])}</a>${esc(CHOICE[2])}</p>
</div>`;
  const opening = '<div style="max-width:480px;margin:0 auto">';
  return { ...rest, text: t, html: html.replace(opening, `${opening}\n${block}`) };
}
