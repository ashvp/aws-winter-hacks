-- Blanket Run — PostgreSQL Schema (compatible with Amazon RDS PostgreSQL / PostGIS & embedded PGlite)

CREATE OR REPLACE FUNCTION haversine_km(
  lat1 DOUBLE PRECISION,
  lng1 DOUBLE PRECISION,
  lat2 DOUBLE PRECISION,
  lng2 DOUBLE PRECISION
) RETURNS DOUBLE PRECISION
LANGUAGE SQL IMMUTABLE AS $$
  SELECT 6371.0 * 2.0 * ASIN(
    SQRT(
      LEAST(1.0, GREATEST(0.0,
        POWER(SIN(RADIANS(lat2 - lat1) / 2.0), 2) +
        COS(RADIANS(lat1)) * COS(RADIANS(lat2)) *
        POWER(SIN(RADIANS(lng2 - lng1) / 2.0), 2)
      ))
    )
  );
$$;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT UNIQUE,
  password_hash TEXT,
  totp_secret TEXT,
  totp_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  role TEXT NOT NULL CHECK (role IN ('VOLUNTEER', 'HUB', 'SHELTER', 'COORDINATOR')),
  phone TEXT NOT NULL,
  zone TEXT NOT NULL,
  collection_point_id TEXT,
  shelter_id TEXT
);

CREATE TABLE IF NOT EXISTS collection_points (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  zone TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  hours TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS shelters (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  address TEXT NOT NULL,
  zone TEXT NOT NULL,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  door_qr_code TEXT NOT NULL UNIQUE,
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  capacity INTEGER NOT NULL DEFAULT 100 CHECK (capacity > 0)
);

CREATE TABLE IF NOT EXISTS shelter_requests (
  id TEXT PRIMARY KEY,
  shelter_id TEXT NOT NULL REFERENCES shelters(id) ON DELETE CASCADE,
  urgency TEXT NOT NULL CHECK (urgency IN ('CRITICAL', 'HIGH', 'NORMAL')),
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'PARTIAL', 'FULFILLED', 'CANCELLED')) DEFAULT 'OPEN',
  needed_blankets INTEGER NOT NULL DEFAULT 0 CHECK (needed_blankets >= 0),
  needed_adult_jackets INTEGER NOT NULL DEFAULT 0 CHECK (needed_adult_jackets >= 0),
  needed_kids_jackets INTEGER NOT NULL DEFAULT 0 CHECK (needed_kids_jackets >= 0),
  delivered_blankets INTEGER NOT NULL DEFAULT 0 CHECK (delivered_blankets >= 0),
  delivered_adult_jackets INTEGER NOT NULL DEFAULT 0 CHECK (delivered_adult_jackets >= 0),
  delivered_kids_jackets INTEGER NOT NULL DEFAULT 0 CHECK (delivered_kids_jackets >= 0),
  note TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS bundles (
  id TEXT PRIMARY KEY,
  qr_code TEXT NOT NULL UNIQUE,
  short_code TEXT NOT NULL UNIQUE,
  collection_point_id TEXT NOT NULL REFERENCES collection_points(id) ON DELETE CASCADE,
  blankets INTEGER NOT NULL DEFAULT 0 CHECK (blankets >= 0),
  adult_jackets INTEGER NOT NULL DEFAULT 0 CHECK (adult_jackets >= 0),
  kids_jackets INTEGER NOT NULL DEFAULT 0 CHECK (kids_jackets >= 0),
  status TEXT NOT NULL CHECK (status IN ('AVAILABLE', 'RESERVED', 'IN_TRANSIT', 'DELIVERED')) DEFAULT 'AVAILABLE',
  condition_note TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  packed_by TEXT NOT NULL REFERENCES users(id),
  packed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY,
  bundle_id TEXT NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
  volunteer_id TEXT NOT NULL REFERENCES users(id),
  target_request_id TEXT NOT NULL REFERENCES shelter_requests(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (
    status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED', 'DELIVERED', 'EXPIRED', 'CANCELLED', 'RETURNED')
  ) DEFAULT 'RESERVED',
  carry_blankets INTEGER NOT NULL DEFAULT 0 CHECK (carry_blankets >= 0),
  carry_adult_jackets INTEGER NOT NULL DEFAULT 0 CHECK (carry_adult_jackets >= 0),
  carry_kids_jackets INTEGER NOT NULL DEFAULT 0 CHECK (carry_kids_jackets >= 0),
  lease_expires_at TIMESTAMPTZ,
  picked_up_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  reroute_reason TEXT,
  last_lat DOUBLE PRECISION,
  last_lng DOUBLE PRECISION,
  pickup_pin TEXT,
  delivery_pin TEXT,
  pin_attempts INTEGER NOT NULL DEFAULT 0,
  proof_url TEXT,
  idempotency_key TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS idempotency_receipts (
  idempotency_key TEXT PRIMARY KEY,
  actor_id TEXT,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  response_body JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS delivery_proofs (
  id TEXT PRIMARY KEY,
  claim_id TEXT NOT NULL REFERENCES claims(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('PICKUP', 'DELIVERY')),
  storage_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS custody_events (
  id TEXT PRIMARY KEY,
  bundle_id TEXT REFERENCES bundles(id) ON DELETE SET NULL,
  claim_id TEXT REFERENCES claims(id) ON DELETE SET NULL,
  request_id TEXT REFERENCES shelter_requests(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  message TEXT NOT NULL,
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bundles_status ON bundles(status);
CREATE INDEX IF NOT EXISTS idx_bundles_collection_point ON bundles(collection_point_id);
CREATE INDEX IF NOT EXISTS idx_shelter_requests_status ON shelter_requests(status);
CREATE INDEX IF NOT EXISTS idx_shelter_requests_shelter ON shelter_requests(shelter_id);
CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);
CREATE INDEX IF NOT EXISTS idx_claims_lease_expires ON claims(lease_expires_at) WHERE status = 'RESERVED';
CREATE INDEX IF NOT EXISTS idx_claims_bundle_id ON claims(bundle_id);
CREATE INDEX IF NOT EXISTS idx_claims_target_request_id ON claims(target_request_id);
CREATE INDEX IF NOT EXISTS idx_custody_events_created ON custody_events(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_custody_events_bundle ON custody_events(bundle_id);
