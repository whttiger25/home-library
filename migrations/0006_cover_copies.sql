-- Our own copies of book covers in R2, so covers don't depend on outside services, plus covers
-- taken from your own cover photos (Deeper look) for books the databases have no cover for.
--
-- cover_key:       NULL       = not copied yet (the copy job will pick it up)
--                  'pending'  = being copied right now
--                  'retry'    = the source was unreachable; tried again by the weekly job
--                  'none'     = the source has no usable image
--                  'covers/…' = the R2 key of the cover shown in lists (and in the grid if no large one)
-- cover_large_key: R2 key of a larger version for the cover grid, when the source has one
-- cover_from:      'openlibrary' | 'googlebooks' | 'photo' | other source name
ALTER TABLE works ADD COLUMN cover_key TEXT;
ALTER TABLE works ADD COLUMN cover_large_key TEXT;
ALTER TABLE works ADD COLUMN cover_from TEXT;
