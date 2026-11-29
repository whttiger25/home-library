-- Phase 1 schema. Locations are kept separate from books: a move is a new placement.

CREATE TABLE rooms (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE bookcases (
  id INTEGER PRIMARY KEY,
  room_id INTEGER NOT NULL REFERENCES rooms(id),
  name TEXT NOT NULL COLLATE NOCASE,
  shelf_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  rules TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (room_id, name)
);

CREATE TABLE shelves (
  id INTEGER PRIMARY KEY,
  bookcase_id INTEGER NOT NULL REFERENCES bookcases(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,                      -- 1 = top shelf
  height_class TEXT NOT NULL DEFAULT 'standard',
  capacity_est INTEGER,
  UNIQUE (bookcase_id, idx)
);

CREATE TABLE photos (
  id INTEGER PRIMARY KEY,
  bookcase_id INTEGER NOT NULL REFERENCES bookcases(id),
  scope TEXT NOT NULL,                       -- JSON: "all" or [shelf indexes]
  description TEXT,
  key_original TEXT,
  key_work TEXT NOT NULL,                    -- resized copy (<= 2576px long edge) used for reading + display
  width INTEGER NOT NULL,                    -- of the work image
  height INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'uploaded',   -- uploaded | layout_done | reading | ready | failed
  error TEXT,
  layout TEXT,                               -- JSON from layout detection
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE photo_crops (
  id INTEGER PRIMARY KEY,
  photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  shelf_idx INTEGER NOT NULL,
  seg INTEGER NOT NULL DEFAULT 0,
  -- crop rectangle and the part of it this crop "owns", normalized 0..1 to the photo
  x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
  own_x0 REAL NOT NULL, own_x1 REAL NOT NULL,
  px_w INTEGER, px_h INTEGER,                -- pixel size of the uploaded crop image
  key TEXT,
  status TEXT NOT NULL DEFAULT 'planned',    -- planned | uploaded | done | failed
  error TEXT
);

CREATE TABLE works (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  subtitle TEXT,
  language TEXT,                             -- ISO 639-1, e.g. 'es', 'en'
  authors TEXT NOT NULL DEFAULT '[]',        -- JSON array
  series TEXT,
  series_index REAL,
  isbn TEXT,
  cover_url TEXT,
  subjects TEXT NOT NULL DEFAULT '[]',
  publish_year INTEGER,
  page_count INTEGER,
  genre TEXT,
  fiction INTEGER,
  themes TEXT NOT NULL DEFAULT '[]',
  age_band TEXT,
  age_reason TEXT,
  size_class TEXT,                           -- board | picture | standard | oversized
  ol_key TEXT,
  gb_id TEXT,
  classified INTEGER NOT NULL DEFAULT 0,
  norm_key TEXT,                             -- normalized title|author for de-duplication
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX works_norm ON works(norm_key);
CREATE INDEX works_ol ON works(ol_key);

CREATE TABLE copies (
  id INTEGER PRIMARY KEY,
  work_id INTEGER NOT NULL REFERENCES works(id),
  read_status TEXT,                          -- unread | reading | read
  rating INTEGER,
  notes TEXT,
  tags TEXT NOT NULL DEFAULT '[]',
  owner TEXT,
  loaned_to TEXT,
  loaned_at TEXT,
  condition TEXT,
  est_value REAL,
  wishlist INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'on_shelf',   -- on_shelf | loaned | missing | given_away | wishlist
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX copies_work ON copies(work_id);

CREATE TABLE placements (
  id INTEGER PRIMARY KEY,
  copy_id INTEGER REFERENCES copies(id) ON DELETE SET NULL,
  shelf_id INTEGER NOT NULL REFERENCES shelves(id),
  photo_id INTEGER REFERENCES photos(id),
  crop_id INTEGER REFERENCES photo_crops(id),
  position INTEGER,                          -- 1 = leftmost on the shelf
  bbox TEXT,                                 -- JSON {x,y,w,h} normalized to the photo
  confidence TEXT,                           -- high | medium | low
  spine_text TEXT,
  read_title TEXT,
  read_author TEXT,
  read_language TEXT,
  read_notes TEXT,
  match_state TEXT NOT NULL DEFAULT 'pending', -- pending | matched | review | not_book
  current INTEGER NOT NULL DEFAULT 1,
  retired_by_photo INTEGER,                  -- the newer photo that replaced this sighting (undone if that photo is deleted)
  seen_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX placements_shelf ON placements(shelf_id, current);
CREATE INDEX placements_copy ON placements(copy_id, current);
CREATE INDEX placements_photo ON placements(photo_id);

CREATE TABLE review_items (
  id INTEGER PRIMARY KEY,
  photo_id INTEGER REFERENCES photos(id),
  placement_id INTEGER REFERENCES placements(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  candidates TEXT NOT NULL DEFAULT '[]',     -- JSON array of candidate books
  state TEXT NOT NULL DEFAULT 'open',        -- open | deeper | resolved
  resolution TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);
CREATE INDEX review_state ON review_items(state);

CREATE TABLE ai_usage (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  purpose TEXT NOT NULL,
  model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL
);
CREATE INDEX ai_usage_at ON ai_usage(at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE login_attempts (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX login_attempts_ip ON login_attempts(ip, at);
