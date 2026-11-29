-- Phase 3: give-away decisions and reorganisation plans.
ALTER TABLE copies ADD COLUMN giveaway TEXT; -- NULL | 'keep' | 'give' | 'undecided'

CREATE TABLE plans (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'proposed',   -- proposed | active | done | discarded
  instructions TEXT,                          -- the household's own words, if any
  schemes TEXT NOT NULL,                      -- JSON: proposed schemes with their computed summaries
  chosen INTEGER,                             -- index into schemes once one is picked
  layout TEXT,                                -- JSON: shelf-by-shelf target (when active)
  steps TEXT,                                 -- JSON: moving plan (when active)
  done TEXT NOT NULL DEFAULT '[]',            -- JSON: ids of steps ticked off
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
