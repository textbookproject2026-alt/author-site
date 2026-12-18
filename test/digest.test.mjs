// The daily digest's pure parts (functions/_lib/digest.js): settings, the local clock
// across a DST change, item lines, and the email (escaped, one button per book).
import { test } from "node:test";
import assert from "node:assert/strict";
import { digestMail, digestSettings, itemLine, localClock, sendCutoff, withExplainer } from "../functions/_lib/digest.js";

test("settings: Europe/Amsterdam at 7 by default; a bad zone or hour falls back", () => {
  assert.deepEqual(digestSettings({}), { tz: "Europe/Amsterdam", hour: 7 });
  assert.deepEqual(digestSettings({ DIGEST_TZ: "America/New_York", DIGEST_HOUR: "9" }), { tz: "America/New_York", hour: 9 });
  assert.deepEqual(digestSettings({ DIGEST_TZ: "Mars/Olympus", DIGEST_HOUR: "24" }), { tz: "Europe/Amsterdam", hour: 7 });
  assert.deepEqual(digestSettings({ DIGEST_HOUR: "0" }).hour, 0);
  assert.deepEqual(digestSettings({ DIGEST_HOUR: "7.5" }).hour, 7);
});

test("localClock: the local day and hour, through both DST changes", () => {
  const tz = "Europe/Amsterdam";
  // Winter, UTC+1: 05:59 UTC is 06:59 there, 06:00 UTC is 07:00.
  assert.deepEqual(localClock(Date.parse("2026-12-17T05:59:00Z"), tz), { day: "2026-12-17", hour: 6 });
  assert.deepEqual(localClock(Date.parse("2026-12-17T06:00:00Z"), tz), { day: "2026-12-17", hour: 7 });
  // Summer, UTC+2: 05:00 UTC is 07:00 there.
  assert.deepEqual(localClock(Date.parse("2026-07-01T05:00:00Z"), tz), { day: "2026-07-01", hour: 7 });
  // The night clocks go forward (29 Mar 2026, 02:00 -> 03:00) and back (25 Oct 2026, 03:00 -> 02:00).
  assert.deepEqual(localClock(Date.parse("2026-03-29T01:00:00Z"), tz), { day: "2026-03-29", hour: 3 });
  assert.deepEqual(localClock(Date.parse("2026-10-25T01:00:00Z"), tz), { day: "2026-10-25", hour: 2 });
  // Midnight is hour 0, not 24; and late evening UTC is already tomorrow there.
  assert.deepEqual(localClock(Date.parse("2026-12-17T23:30:00Z"), tz), { day: "2026-12-18", hour: 0 });
});

test("itemLine: what it is, where, and the reader's words", () => {
  assert.equal(itemLine({ kind: "edit", summary: "Fix a typo", paragraph: 3 }), "A proposed edit on ¶3: “Fix a typo”");
  assert.equal(itemLine({ kind: "note", summary: "", paragraph: null }), "A note");
  assert.equal(itemLine({ kind: "suggestion", summary: "Clearer?" }), "A suggestion: “Clearer?”");
});

test("digestMail: subjects, a text part, escaped HTML, one button per book", () => {
  const one = digestMail([{ slug: "a-book", title: "A Book", items: [{ kind: "note", summary: "Hi", paragraph: 2 }] }], "https://author.confused4now.org");
  assert.equal(one.subject, "1 new reader item on A Book");
  const two = digestMail(
    [
      { slug: "a-book", title: "A <Book>", items: [{ kind: "edit", summary: '<script>alert("x")</script>', paragraph: 1 }, { kind: "note", summary: "", paragraph: null }] },
      { slug: "b-book", title: "B & Co", items: [{ kind: "suggestion", summary: "ok", paragraph: 4 }] },
    ],
    "https://author.confused4now.org",
  );
  assert.equal(two.subject, "3 new reader items on your books");
  assert.ok(!two.html.includes("<script>"), "the reader's words are escaped");
  assert.match(two.html, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
  assert.match(two.html, /A &lt;Book&gt;/);
  assert.match(two.html, /B &amp; Co/);
  assert.equal(two.html.match(/>Review in the author site<\/a>/g).length, 2);
  assert.match(two.html, /href="https:\/\/author\.confused4now\.org\/#\/a-book\/drafts"/);
  assert.match(two.html, /href="https:\/\/author\.confused4now\.org\/#\/b-book\/drafts"/);
  assert.match(two.text, /^Readers sent 3 new reader items since your last summary\./);
  assert.match(two.text, /\nA <Book>\n- A proposed edit on ¶1: “<script>alert\("x"\)<\/script>”\n- A note\nReview in the author site: https:\/\/author\.confused4now\.org\/#\/a-book\/drafts\n/);
  assert.match(two.text, /Urgent items come at once\.$/);
});

test("withExplainer: the heading and the four paragraphs at the top of both parts, People tab linked, escaped", () => {
  const mail = digestMail([{ slug: "a-book", title: "A Book", items: [{ kind: "note", summary: "x", paragraph: 1 }] }], "https://p.c4n-author-site.pages.dev");
  const e = withExplainer(mail, "https://p.c4n-author-site.pages.dev", "a-book", { github: true });
  assert.equal(e.subject, mail.subject);
  assert.equal(
    e.text,
    [
      "How these emails work now",
      "",
      "Emails about reader suggestions have changed. Instead of one email for every proposal, note or suggestion, you now get one summary each morning listing what readers sent on your books since the last one. On a day with nothing new, you get nothing.",
      "",
      "Readers can now mark something as urgent, such as a wrong figure or a broken instruction. You hear about those straight away, whatever your setting.",
      "",
      "GitHub will also stop emailing you when you're @mentioned on new reader suggestions; this summary replaces those emails.",
      "",
      "You can change this at any time on the People tab (https://p.c4n-author-site.pages.dev/#/a-book/people) of the author site: once a day (the new default), each one as it comes, or no emails.",
      "",
      "---",
      "",
      mail.text,
    ].join("\n"),
  );
  assert.match(e.html, /<div style="max-width:480px;margin:0 auto">\n<div[^>]*>\n<h2[^>]*>How these emails work now<\/h2>/);
  assert.match(e.html, /You can change this at any time on the <a href="https:\/\/p\.c4n-author-site\.pages\.dev\/#\/a-book\/people"[^>]*>People tab<\/a> of the author site/);
  assert.match(e.html, /when you&#39;re @mentioned/);
  assert.ok(e.html.indexOf("How these emails work now") < e.html.indexOf("Readers sent"));
});

test("withExplainer: without a GitHub login, the GitHub sentence is left out of both parts", () => {
  const mail = digestMail([{ slug: "a-book", title: "A Book", items: [{ kind: "note", summary: "", paragraph: null }] }], "https://author.confused4now.org");
  const e = withExplainer(mail, "https://author.confused4now.org", "a-book");
  assert.doesNotMatch(e.text, /GitHub|@mentioned/);
  assert.doesNotMatch(e.html, /GitHub|@mentioned/);
  assert.match(e.text, /whatever your setting\.\n\nYou can change this at any time/);
});

test("sendCutoff: DIGEST_HOUR:00 local on t's day, through both clock changes", () => {
  const c = (iso, hour = 7) => new Date(sendCutoff(Date.parse(iso), { tz: "Europe/Amsterdam", hour })).toISOString();
  assert.equal(c("2026-12-18T12:00:00Z"), "2026-12-18T06:00:00.000Z", "winter: 07:00 CET");
  assert.equal(c("2026-07-01T12:00:00Z"), "2026-07-01T05:00:00.000Z", "summer: 07:00 CEST");
  // 29 Mar 2026: clocks go forward at 02:00. Asked before and after the change.
  assert.equal(c("2026-03-29T00:30:00Z"), "2026-03-29T05:00:00.000Z");
  assert.equal(c("2026-03-29T12:00:00Z"), "2026-03-29T05:00:00.000Z");
  assert.equal(c("2026-03-28T12:00:00Z"), "2026-03-28T06:00:00.000Z", "the day before: still CET");
  // 25 Oct 2026: clocks go back at 03:00. Asked before and after the change.
  assert.equal(c("2026-10-25T00:30:00Z"), "2026-10-25T06:00:00.000Z");
  assert.equal(c("2026-10-25T12:00:00Z"), "2026-10-25T06:00:00.000Z");
  assert.equal(c("2026-10-24T12:00:00Z"), "2026-10-24T05:00:00.000Z", "the day before: still CEST");
  // Late in the evening, and another zone and hour.
  assert.equal(c("2026-12-18T22:30:00Z"), "2026-12-18T06:00:00.000Z", "23:30 local is still the 18th");
  assert.equal(new Date(sendCutoff(Date.parse("2026-03-08T15:00:00Z"), { tz: "America/New_York", hour: 9 })).toISOString(), "2026-03-08T13:00:00.000Z", "US spring forward: 09:00 EDT");
});
