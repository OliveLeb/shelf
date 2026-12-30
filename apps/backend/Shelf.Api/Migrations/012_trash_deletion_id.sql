-- Restoring and deleting the same element again reuses its id, even with a frozen clock.
ALTER TABLE trash_entries ADD COLUMN deletion_id uuid NOT NULL DEFAULT gen_random_uuid();
