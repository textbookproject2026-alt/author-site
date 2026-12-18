-- Reader-item emails as one digest a day (17 Dec 2026). members.digest: 1 = once a day,
-- as a summary (the default, existing members too); 0 = each one as it comes. notify = 0
-- still means no emails at all. Urgent items are emailed at once to everyone with
-- emails on, whatever their choice.
ALTER TABLE members ADD COLUMN digest INTEGER NOT NULL DEFAULT 1;
-- The local day (YYYY-MM-DD, DIGEST_TZ) of the last digest handled for this member:
-- set before sending, so a second call that day sends nothing.
ALTER TABLE members ADD COLUMN digest_day TEXT;

-- 0 until a reader-item email has told this member how these emails work now (the
-- first one after the switch, digest or immediate, set once Resend accepts it).
-- Existing members start at 0; members created from now on get 1 when their row is
-- made (api/invite.js, core.js adoptNewBooks), since the setting is new to them anyway.
ALTER TABLE members ADD COLUMN digest_explained INTEGER NOT NULL DEFAULT 0;

-- Reader items waiting for a member's next digest. The words are the item's as the
-- suggest-edit function answered them (never the caller's): kind, the reader's
-- summary (200 characters at most) and the paragraph number.
CREATE TABLE digest_queue (
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  book TEXT NOT NULL,
  number INTEGER NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  paragraph INTEGER,
  queued_at INTEGER NOT NULL,
  PRIMARY KEY (member_id, book, number)
);
