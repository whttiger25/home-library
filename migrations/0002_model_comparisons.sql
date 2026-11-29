-- Side-by-side model comparisons on an already-scanned photo. Never changes the catalog.

CREATE TABLE comparisons (
  id INTEGER PRIMARY KEY,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  models TEXT NOT NULL,                        -- JSON array of model ids
  status TEXT NOT NULL DEFAULT 'running',      -- running | done
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX comparisons_photo ON comparisons(photo_id);

CREATE TABLE comparison_runs (
  id INTEGER PRIMARY KEY,
  comparison_id INTEGER NOT NULL REFERENCES comparisons(id) ON DELETE CASCADE,
  crop_id INTEGER NOT NULL REFERENCES photo_crops(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',       -- queued | done | failed
  spines TEXT,                                 -- JSON: readings mapped to photo coordinates
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd REAL,
  ms INTEGER,
  error TEXT
);
CREATE INDEX comparison_runs_cmp ON comparison_runs(comparison_id);
