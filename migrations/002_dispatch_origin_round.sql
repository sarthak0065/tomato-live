ALTER TABLE actors ADD COLUMN pickup_position geography(Point,4326),
  ADD CONSTRAINT restaurant_pickup_only CHECK (pickup_position IS NULL OR role='restaurant');
ALTER TABLE offers ADD COLUMN dispatch_round integer NOT NULL DEFAULT 0 CHECK (dispatch_round >= 0);
ALTER TABLE dispatch_jobs ADD COLUMN dispatch_round integer NOT NULL DEFAULT 0 CHECK (dispatch_round >= 0);
