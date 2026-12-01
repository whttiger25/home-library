-- "No, I have two": the household confirmed this copy is a separate copy of a book that's also
-- elsewhere, so the Changes screen stops asking whether it moved.
ALTER TABLE copies ADD COLUMN separate_copy INTEGER NOT NULL DEFAULT 0;
