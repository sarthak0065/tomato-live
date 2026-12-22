CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE actors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('customer', 'restaurant', 'rider', 'admin')),
  auth_identity text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (id, role)
);

CREATE TABLE riders (
  actor_id uuid PRIMARY KEY,
  actor_role text GENERATED ALWAYS AS ('rider'::text) STORED,
  capacity integer NOT NULL CHECK (capacity > 0),
  FOREIGN KEY (actor_id, actor_role) REFERENCES actors(id, role)
);

CREATE TABLE rider_positions (
  rider_id uuid PRIMARY KEY REFERENCES riders(actor_id),
  position geography(Point, 4326) NOT NULL,
  last_seen timestamptz NOT NULL DEFAULT clock_timestamp(),
  client_sequence bigint CHECK (client_sequence >= 0),
  client_timestamp timestamptz
);
CREATE INDEX rider_positions_geography_idx ON rider_positions USING gist (position);
CREATE INDEX rider_positions_last_seen_idx ON rider_positions (last_seen);

CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL,
  customer_role text GENERATED ALWAYS AS ('customer'::text) STORED,
  restaurant_id uuid NOT NULL,
  restaurant_role text GENERATED ALWAYS AS ('restaurant'::text) STORED,
  total numeric NOT NULL CHECK (total BETWEEN 0 AND 999999999999.99 AND scale(total) <= 2),
  status text NOT NULL DEFAULT 'PLACED' CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),
  payment_state text NOT NULL DEFAULT 'UNPAID' CHECK (payment_state IN ('UNPAID', 'PAID')),
  paid_event_id text,
  tracking_sequence bigint NOT NULL DEFAULT 0 CHECK (tracking_sequence >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (customer_id, customer_role) REFERENCES actors(id, role),
  FOREIGN KEY (restaurant_id, restaurant_role) REFERENCES actors(id, role),
  CHECK ((payment_state = 'PAID') = (paid_event_id IS NOT NULL)),
  CHECK (status IN ('PLACED', 'CANCELLED') OR payment_state = 'PAID')
);
CREATE INDEX orders_customer_idx ON orders (customer_id);
CREATE INDEX orders_restaurant_idx ON orders (restaurant_id);

CREATE TABLE order_idempotency (
  actor_id uuid NOT NULL REFERENCES actors(id),
  idempotency_key text NOT NULL CHECK (length(idempotency_key) > 0),
  request_digest text NOT NULL CHECK (length(request_digest) > 0),
  order_id uuid NOT NULL REFERENCES orders(id),
  response_status integer CHECK (response_status BETWEEN 100 AND 599),
  response_body jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_id, idempotency_key)
);

CREATE TABLE payment_events (
  provider_event_id text PRIMARY KEY CHECK (length(provider_event_id) > 0),
  order_id uuid NOT NULL UNIQUE REFERENCES orders(id),
  verified_at timestamptz NOT NULL,
  amount numeric NOT NULL CHECK (amount BETWEEN 0 AND 999999999999.99 AND scale(amount) <= 2),
  UNIQUE (provider_event_id, order_id)
);
ALTER TABLE orders ADD CONSTRAINT orders_paid_event_same_order_fk
  FOREIGN KEY (paid_event_id, id) REFERENCES payment_events(provider_event_id, order_id);

CREATE TABLE offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  rider_id uuid NOT NULL REFERENCES riders(actor_id),
  state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'ACCEPTED', 'EXPIRED', 'CANCELLED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > created_at),
  UNIQUE (id, order_id)
);
CREATE UNIQUE INDEX offers_one_pending_per_order_idx ON offers (order_id) WHERE state = 'PENDING';
CREATE INDEX offers_rider_pending_idx ON offers (rider_id, expires_at) WHERE state = 'PENDING';
CREATE INDEX offers_order_idx ON offers (order_id, created_at);

CREATE TABLE assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  rider_id uuid NOT NULL REFERENCES riders(actor_id),
  active boolean NOT NULL DEFAULT true,
  assigned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  CHECK (active = (released_at IS NULL)),
  CHECK (released_at IS NULL OR released_at >= assigned_at)
);
CREATE UNIQUE INDEX assignments_one_active_per_order_idx ON assignments (order_id) WHERE active;
CREATE INDEX assignments_active_rider_idx ON assignments (rider_id) WHERE active;

CREATE TABLE dispatch_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  logical_key text NOT NULL UNIQUE CHECK (length(logical_key) > 0),
  kind text NOT NULL CHECK (kind IN ('DISPATCH', 'EXPIRE_OFFER')),
  order_id uuid NOT NULL REFERENCES orders(id),
  offer_id uuid,
  due_at timestamptz NOT NULL,
  lease_token uuid,
  lease_expires_at timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  state text NOT NULL DEFAULT 'QUEUED' CHECK (state IN ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (offer_id, order_id) REFERENCES offers(id, order_id),
  CHECK ((kind = 'EXPIRE_OFFER') = (offer_id IS NOT NULL)),
  CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL)),
  CHECK ((state = 'RUNNING') = (lease_token IS NOT NULL))
);
CREATE UNIQUE INDEX dispatch_jobs_one_expiry_per_offer_idx ON dispatch_jobs (offer_id) WHERE kind = 'EXPIRE_OFFER';
CREATE INDEX dispatch_jobs_due_idx ON dispatch_jobs (due_at, id) WHERE state = 'QUEUED';
CREATE INDEX dispatch_jobs_lease_idx ON dispatch_jobs (lease_expires_at, id) WHERE state = 'RUNNING';
CREATE INDEX dispatch_jobs_order_idx ON dispatch_jobs (order_id);

CREATE TABLE tracking_events (
  order_id uuid NOT NULL REFERENCES orders(id),
  sequence bigint NOT NULL CHECK (sequence > 0),
  event_type text NOT NULL CHECK (event_type IN ('status', 'assignment', 'location')),
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (order_id, sequence)
);

CREATE TABLE eval_rate_limits (
  source_ip inet NOT NULL,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0),
  PRIMARY KEY (source_ip, window_start)
);
CREATE INDEX eval_rate_limits_window_idx ON eval_rate_limits (window_start);
