-- Split shelves: a photo can show the whole width, or just the left or right part.
ALTER TABLE photos ADD COLUMN part TEXT NOT NULL DEFAULT 'whole';
-- Each sighting remembers which part's photo it came from (for ordering and part-only rescans).
ALTER TABLE placements ADD COLUMN part TEXT;
UPDATE placements SET part = 'whole' WHERE crop_id IS NOT NULL;
