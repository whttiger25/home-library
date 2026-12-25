-- Set when a photo saw a book that was marked given away, missing or loaned, or was on the wishlist:
-- what it was marked as until then. Shown under Changes ("Back again"); a deleted photo's given-away
-- and wishlist marks are put back from it.
ALTER TABLE placements ADD COLUMN back_from TEXT; -- NULL | 'given_away' | 'missing' | 'loaned' | 'wishlist'

-- The phone's own id for a photo, so sending it again (the reply was lost, or the app was closed
-- while it was being sent) finds the photo already here instead of adding it twice.
ALTER TABLE photos ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX photos_client ON photos(client_id);
