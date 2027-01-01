ALTER TABLE dispatch ADD COLUMN IF NOT EXISTS trace varchar;
ALTER TABLE bulletin ADD COLUMN IF NOT EXISTS trace varchar;
