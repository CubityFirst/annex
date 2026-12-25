-- Link targets as written in each doc's body, so rebuilding a site's graph
-- after a create/rename/move doesn't re-read every body from R2.
--
-- A cache owned by reindexProject (lib/docLinks.ts): nothing else writes it. A
-- row counts only while `version` equals docs.updated_at, which every save
-- bumps, so a missing or old row just means that one body is read again. No
-- backfill: the first rebuild of each site after this migration fills it.
CREATE TABLE doc_refs (
  doc_id TEXT PRIMARY KEY REFERENCES docs(id) ON DELETE CASCADE,
  version TEXT NOT NULL,
  refs_json TEXT NOT NULL
);
