-- When the app last searched the book databases for a cover for a book that had none
-- (by ISBN, other editions, and title + author). NULL = not searched yet; 'searching' = in progress.
ALTER TABLE works ADD COLUMN cover_searched_at TEXT;
