import { exec, query, withTransaction } from './pgClient.js';
import { putPing, resetLocalStore } from './gpsStore.js';
import { SEEDED_ACCOUNTS, hashPassword } from '../services/authService.js';

// Embedded SQL keeps the Lambda bundle self-contained without needing runtime file reads.
const SCHEMA_SQL = `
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
`;

let migrated = false;

async function ensureIdempotentUpgrades(): Promise<void> {
  // Safely upgrade existing live RDS PostgreSQL tables without losing any data.
  await exec(`
    ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('VOLUNTEER', 'HUB', 'SHELTER', 'COORDINATOR'));
    ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT TRUE;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_unique ON users(LOWER(username)) WHERE username IS NOT NULL;
    ALTER TABLE claims ADD COLUMN IF NOT EXISTS pickup_pin TEXT;
    ALTER TABLE claims ADD COLUMN IF NOT EXISTS delivery_pin TEXT;
    ALTER TABLE claims ADD COLUMN IF NOT EXISTS pin_attempts INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE claims ADD COLUMN IF NOT EXISTS proof_url TEXT;
  `);
}

async function ensureSeededAuthBackfill(): Promise<void> {
  for (const acct of SEEDED_ACCOUNTS) {
    const pwHash = hashPassword(acct.password);
    const existing = await query<{ id: string; password_hash: string | null }>(
      'SELECT id, password_hash FROM users WHERE id = $1',
      [acct.id]
    );
    if (existing.rows.length === 0) {
      await query(
        `
        INSERT INTO users
          (id, name, username, password_hash, totp_secret, totp_enabled, role, phone, zone, collection_point_id, shelter_id)
        VALUES
          ($1, $2, $3, $4, $5, TRUE, $6, $7, $8, $9, $10)
        ON CONFLICT (id) DO NOTHING
        `,
        [
          acct.id,
          acct.name,
          acct.username,
          pwHash,
          acct.totpSecret,
          acct.role,
          acct.phone,
          acct.zone,
          acct.collectionPointId,
          acct.shelterId,
        ]
      );
    } else if (!existing.rows[0].password_hash) {
      await query(
        `
        UPDATE users
        SET username = COALESCE(username, $1),
            password_hash = $2,
            totp_secret = COALESCE(totp_secret, $3),
            totp_enabled = TRUE
        WHERE id = $4
        `,
        [acct.username, pwHash, acct.totpSecret, acct.id]
      );
    }
  }
  await query(
    `UPDATE claims SET pickup_pin = COALESCE(pickup_pin, '4821'), delivery_pin = COALESCE(delivery_pin, '7394') WHERE id = 'clm-demo-1'`
  );
}

export async function runMigrations(): Promise<void> {
  if (migrated) return;
  await exec(SCHEMA_SQL);
  await ensureIdempotentUpgrades();
  await ensureSeededAuthBackfill();
  migrated = true;
}

export async function seedDatabase(forceReset = false): Promise<void> {
  await runMigrations();

  if (!forceReset) {
    const existing = await query<{ count: string }>('SELECT COUNT(*)::text AS count FROM collection_points');
    if (Number(existing.rows[0]?.count ?? 0) > 0) {
      return;
    }
  }

  await withTransaction(async (tx) => {
    if (forceReset) {
      await tx.query('DELETE FROM delivery_proofs');
      await tx.query('DELETE FROM idempotency_receipts');
      await tx.query('DELETE FROM custody_events');
      await tx.query('DELETE FROM claims');
      await tx.query('DELETE FROM bundles');
      await tx.query('DELETE FROM shelter_requests');
      await tx.query('DELETE FROM shelters');
      await tx.query('DELETE FROM collection_points');
      await tx.query('DELETE FROM users');
    }

    // 1. Seeded Users (Auth + TOTP MFA + RBAC personas)
    for (const acct of SEEDED_ACCOUNTS) {
      await tx.query(
        `
        INSERT INTO users
          (id, name, username, password_hash, totp_secret, totp_enabled, role, phone, zone, collection_point_id, shelter_id)
        VALUES
          ($1, $2, $3, $4, $5, TRUE, $6, $7, $8, $9, $10)
        ON CONFLICT (id) DO NOTHING
        `,
        [
          acct.id,
          acct.name,
          acct.username,
          hashPassword(acct.password),
          acct.totpSecret,
          acct.role,
          acct.phone,
          acct.zone,
          acct.collectionPointId,
          acct.shelterId,
        ]
      );
    }

    // 2. Collection Points (Delhi NCR Winter Drive Hubs)
    await tx.query(`
      INSERT INTO collection_points (id, name, address, zone, lat, lng, contact_name, contact_phone, hours) VALUES
        ('cp-cp', 'Connaught Place Hub', 'Block B Community Hall, Connaught Place', 'Central Delhi', 28.6315, 77.2167, 'Meera Joshi', '+91 98103 44215', '7 AM - 11 PM'),
        ('cp-hk', 'Hauz Khas Youth Center', 'Panchsheel Park Annex, Hauz Khas', 'South Delhi', 28.5494, 77.2001, 'Rohan Malik', '+91 98105 66301', '8 AM - 10 PM'),
        ('cp-roh', 'Rohini Sector 7 Drop-off', 'Pocket D-4 Gate, Rohini Sector 7', 'North Delhi', 28.7041, 77.1180, 'Sonia Kapoor', '+91 98106 77420', '9 AM - 9 PM')
    `);

    // 3. Shelters (with printable Door QR codes)
    await tx.query(`
      INSERT INTO shelters (id, name, address, zone, lat, lng, door_qr_code, contact_name, contact_phone, capacity) VALUES
        ('shl-yamuna', 'Yamuna Pushta Night Shelter', 'Geeta Colony Flyover Underpass, Ring Road', 'East Delhi', 28.6512, 77.2580, 'BR:SHL-YAMUNA', 'Kabir Verma', '+91 98104 55109', 140),
        ('shl-skk', 'Sarai Kale Khan Rain Basera', 'Near ISBT Gate 3, Sarai Kale Khan', 'South-East Delhi', 28.5889, 77.2562, 'BR:SHL-SKK', 'Farhan Ali', '+91 98107 88912', 120),
        ('shl-aiims', 'AIIMS Subway Shelter', 'Ring Road Gate 1 Subway, Ansari Nagar', 'South Delhi', 28.5672, 77.2100, 'BR:SHL-AIIMS', 'Neha Gupta', '+91 98108 11234', 95),
        ('shl-kgate', 'Kashmere Gate Transit Camp', 'ISBT Outer Ring Lot B, Kashmere Gate', 'North Delhi', 28.6675, 77.2282, 'BR:SHL-KGATE', 'Devender Singh', '+91 98109 22456', 160)
    `);

    const now = Date.now();
    const minAgo = (m: number) => new Date(now - m * 60_000).toISOString();

    // 4. Shelter Requests
    await tx.query(
      `
      INSERT INTO shelter_requests
        (id, shelter_id, urgency, status, needed_blankets, needed_adult_jackets, needed_kids_jackets, delivered_blankets, delivered_adult_jackets, delivered_kids_jackets, note, version, created_at, updated_at)
      VALUES
        ('req-yamuna', 'shl-yamuna', 'CRITICAL', 'PARTIAL', 20, 10, 8, 4, 2, 0, 'Cold wave advisory: 42 new arrivals sleeping near Gate 2.', 1, $1, $1),
        ('req-skk', 'shl-skk', 'HIGH', 'OPEN', 16, 8, 4, 0, 0, 0, 'Transit workers arriving on late trains need heavy blankets.', 1, $2, $2),
        ('req-aiims', 'shl-aiims', 'HIGH', 'OPEN', 12, 6, 6, 2, 0, 0, 'Patient attendants outdoors; kids jackets especially urgent.', 1, $3, $3),
        ('req-kgate', 'shl-kgate', 'NORMAL', 'OPEN', 15, 5, 2, 0, 0, 0, 'Backup stock requested for weekend temperature drop.', 1, $4, $4)
      `,
      [minAgo(180), minAgo(140), minAgo(95), minAgo(60)]
    );

    // 5. QR-Tagged Bundles (5 AVAILABLE, 1 IN_TRANSIT by Aarav to Yamuna Pushta)
    await tx.query(
      `
      INSERT INTO bundles
        (id, qr_code, short_code, collection_point_id, blankets, adult_jackets, kids_jackets, status, condition_note, version, packed_by, packed_at, updated_at)
      VALUES
        ('bndl-101', 'BR:BNDL-101', 'B101', 'cp-cp', 10, 4, 2, 'AVAILABLE', 'Vacuum-packed fleece blankets + cleaned wool jackets', 1, 'hub-meera', $1, $1),
        ('bndl-102', 'BR:BNDL-102', 'B102', 'cp-cp', 8, 5, 3, 'AVAILABLE', 'Sorted waterproof winter coats, ready at front desk', 1, 'hub-meera', $2, $2),
        ('bndl-103', 'BR:BNDL-103', 'B103', 'cp-hk', 12, 3, 4, 'AVAILABLE', 'Heavy quilted razais + toddler jackets (bagged)', 1, 'hub-meera', $3, $3),
        ('bndl-104', 'BR:BNDL-104', 'B104', 'cp-hk', 6, 6, 2, 'AVAILABLE', 'Freshly laundered adult parkas + thermal blankets', 1, 'hub-meera', $4, $4),
        ('bndl-105', 'BR:BNDL-105', 'B105', 'cp-roh', 14, 4, 0, 'AVAILABLE', 'Bulk double-blanket sack; hatchback recommended', 1, 'hub-meera', $5, $5),
        ('bndl-106', 'BR:BNDL-106', 'B106', 'cp-cp', 10, 4, 4, 'IN_TRANSIT', 'Urgent cold-wave dispatch (dispatched by Meera)', 3, 'hub-meera', $6, $7)
      `,
      [minAgo(120), minAgo(105), minAgo(90), minAgo(75), minAgo(55), minAgo(85), minAgo(12)]
    );

    // 6. Active IN_TRANSIT claim for Aarav -> Yamuna Pushta Night Shelter
    await tx.query(
      `
      INSERT INTO claims
        (id, bundle_id, volunteer_id, target_request_id, status, carry_blankets, carry_adult_jackets, carry_kids_jackets, lease_expires_at, picked_up_at, delivered_at, reroute_reason, last_lat, last_lng, pickup_pin, delivery_pin, pin_attempts, created_at, updated_at)
      VALUES
        ('clm-demo-1', 'bndl-106', 'vol-aarav', 'req-yamuna', 'IN_TRANSIT', 10, 4, 4, NULL, $1, NULL, NULL, 28.6410, 77.2365, '4821', '7394', 0, $2, $3)
      `,
      [minAgo(12), minAgo(20), minAgo(2)]
    );

    // 7. Initial Custody Timeline Events
    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, lat, lng, metadata, created_at)
      VALUES
        ('evt-seed-1', 'bndl-101', NULL, NULL, 'PACKED', 'hub-meera', 'Packed bundle B101 (10 blankets, 4 adult, 2 kids) at Connaught Place Hub.', 28.6315, 77.2167, '{"shortCode":"B101"}'::jsonb, $1),
        ('evt-seed-2', 'bndl-103', NULL, NULL, 'PACKED', 'hub-meera', 'Packed bundle B103 (12 blankets, 3 adult, 4 kids) at Hauz Khas Youth Center.', 28.5494, 77.2001, '{"shortCode":"B103"}'::jsonb, $2),
        ('evt-seed-3', 'bndl-106', NULL, NULL, 'PACKED', 'hub-meera', 'Packed bundle B106 (10 blankets, 4 adult, 4 kids) at Connaught Place Hub.', 28.6315, 77.2167, '{"shortCode":"B106"}'::jsonb, $3),
        ('evt-seed-4', 'bndl-106', 'clm-demo-1', 'req-yamuna', 'CLAIMED', 'vol-aarav', 'Aarav Sharma atomically claimed B106 for Yamuna Pushta Night Shelter.', 28.6315, 77.2167, '{"shortCode":"B106"}'::jsonb, $4),
        ('evt-seed-5', 'bndl-106', 'clm-demo-1', 'req-yamuna', 'PICKUP_SCANNED', 'vol-aarav', 'QR verified at Connaught Place Hub. B106 is IN_TRANSIT with live GPS enabled.', 28.6315, 77.2167, '{"qrCode":"BR:BNDL-106"}'::jsonb, $5)
      `,
      [minAgo(120), minAgo(90), minAgo(85), minAgo(20), minAgo(12)]
    );
  });

  // Seed DynamoDB GPS trail for Aarav's active run
  if (forceReset) {
    await resetLocalStore();
  }
  const now = Date.now();
  const waypoints = [
    { lat: 28.6315, lng: 77.2167, minsAgo: 12, speedKmh: 0 },
    { lat: 28.6346, lng: 77.2238, minsAgo: 9, speedKmh: 21 },
    { lat: 28.6378, lng: 77.2302, minsAgo: 6, speedKmh: 24 },
    { lat: 28.6410, lng: 77.2365, minsAgo: 2, speedKmh: 22 },
  ];
  for (const wp of waypoints) {
    await putPing({
      claimId: 'clm-demo-1',
      volunteerId: 'vol-aarav',
      lat: wp.lat,
      lng: wp.lng,
      accuracyM: 12,
      speedKmh: wp.speedKmh,
      source: 'DEMO_SIM',
      timestamp: new Date(now - wp.minsAgo * 60_000).toISOString(),
    });
  }
}

export async function resetAndSeed(): Promise<void> {
  await seedDatabase(true);
}
