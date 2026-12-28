-- Apply with the schema owner before starting tenant-bound PostgreSQL runtimes.
-- Existing invoices retain an empty snapshot and use legacy live branding.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS presentation_snapshot TEXT NOT NULL DEFAULT '';
