import crypto from 'node:crypto';
import type {
  AuthSession,
  Claim,
  GpsPing,
  TotpSetupPayload,
  UserProfile,
  UserRole,
} from '@blanket-run/shared';
import { query } from '../db/pgClient.js';
import { AppError } from '../errors.js';
import { mapUserRow } from './mappers.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const JWT_TTL_MS = 12 * 60 * 60 * 1000;
const TOTP_STEP_SECONDS = 30;
const TOTP_ISSUER = 'BlanketRun';

export interface SeededAccountSpec {
  id: string;
  name: string;
  username: string;
  password: string;
  role: UserRole;
  phone: string;
  zone: string;
  collectionPointId: string | null;
  shelterId: string | null;
  totpSecret: string;
}

// Deterministic demo credentials for judges & local testing (all require password + TOTP MFA).
export const SEEDED_ACCOUNTS: SeededAccountSpec[] = [
  {
    id: 'coord-ananya',
    name: 'Ananya Rao',
    username: 'coordinator',
    password: 'WinterCoord#2026',
    role: 'COORDINATOR',
    phone: '+91 98100 11220',
    zone: 'Delhi NCR',
    collectionPointId: null,
    shelterId: null,
    totpSecret: 'JBSWY3DPEHPK3PXP',
  },
  {
    id: 'vol-aarav',
    name: 'Aarav Sharma',
    username: 'aarav',
    password: 'BlanketVol#2026',
    role: 'VOLUNTEER',
    phone: '+91 98101 22410',
    zone: 'Central Delhi',
    collectionPointId: null,
    shelterId: null,
    totpSecret: 'KRSXG5CTMVRXEZLU',
  },
  {
    id: 'vol-priya',
    name: 'Priya Nair',
    username: 'priya',
    password: 'BlanketVol#2026',
    role: 'VOLUNTEER',
    phone: '+91 98102 33981',
    zone: 'South Delhi',
    collectionPointId: null,
    shelterId: null,
    totpSecret: 'MFRGGZDFMZTWQ2LK',
  },
  {
    id: 'hub-meera',
    name: 'Meera Joshi',
    username: 'hub',
    password: 'BlanketHub#2026',
    role: 'HUB',
    phone: '+91 98103 44215',
    zone: 'Central Delhi',
    collectionPointId: 'cp-cp',
    shelterId: null,
    totpSecret: 'NBSWY3DPFQQHO33S',
  },
  {
    id: 'shl-kabir',
    name: 'Kabir Verma',
    username: 'shelter',
    password: 'BlanketShl#2026',
    role: 'SHELTER',
    phone: '+91 98104 55109',
    zone: 'East Delhi',
    collectionPointId: null,
    shelterId: 'shl-yamuna',
    totpSecret: 'ONXW2ZJAMRQXIYJ2',
  },
];

function getJwtSecret(): string {
  return process.env.AUTH_JWT_SECRET || 'blanket-run-local-dev-jwt-secret';
}

export function hashPassword(password: string, saltHex?: string): string {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function decodeBase32(input: string): Buffer {
  const cleaned = input.toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return encodeBase32(crypto.randomBytes(20));
}

export function generateTotpCode(secret: string, nowMs = Date.now()): string {
  const key = decodeBase32(secret);
  const counter = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  const buf = Buffer.alloc(8);
  buf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  buf.writeUInt32BE(counter >>> 0, 4);
  const hmac = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secret: string, code: string, window = 1, nowMs = Date.now()): boolean {
  const clean = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  const cleanBuf = Buffer.from(clean);
  for (let w = -window; w <= window; w++) {
    const candidate = generateTotpCode(secret, nowMs + w * TOTP_STEP_SECONDS * 1000);
    const candBuf = Buffer.from(candidate);
    if (candBuf.length === cleanBuf.length && crypto.timingSafeEqual(candBuf, cleanBuf)) {
      return true;
    }
  }
  return false;
}

export function buildOtpAuthUri(username: string, secret: string): string {
  const label = encodeURIComponent(`${TOTP_ISSUER}:${username}`);
  const issuer = encodeURIComponent(TOTP_ISSUER);
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${issuer}&algorithm=SHA1&digits=6&period=${TOTP_STEP_SECONDS}`;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(normalized.length + ((4 - (normalized.length % 4)) % 4), '=');
  return Buffer.from(padded, 'base64').toString('utf8');
}

interface JwtPayload {
  sub: string;
  username?: string;
  role: UserRole;
  mfa: boolean;
  iat: number;
  exp: number;
}

export function signAuthToken(user: UserProfile, mfaVerified: boolean): { token: string; expiresAt: string } {
  const iatSec = Math.floor(Date.now() / 1000);
  const expSec = Math.floor((Date.now() + JWT_TTL_MS) / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: user.id,
      username: user.username,
      role: user.role,
      mfa: mfaVerified,
      iat: iatSec,
      exp: expSec,
    } satisfies JwtPayload)
  );
  const signingInput = `${header}.${payload}`;
  const sig = base64UrlEncode(crypto.createHmac('sha256', getJwtSecret()).update(signingInput).digest());
  return {
    token: `${signingInput}.${sig}`,
    expiresAt: new Date(expSec * 1000).toISOString(),
  };
}

export function verifyAuthToken(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, sig] = parts;
  const signingInput = `${header}.${payload}`;
  const expectedSig = base64UrlEncode(
    crypto.createHmac('sha256', getJwtSecret()).update(signingInput).digest()
  );
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(base64UrlDecode(payload)) as JwtPayload;
    if (!parsed.sub || !parsed.exp || parsed.exp * 1000 < Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function loginUser(
  username: string,
  password: string,
  totpCode?: string
): Promise<AuthSession> {
  const norm = username.trim().toLowerCase();
  if (!norm || !password) {
    throw new AppError(400, 'Username and password are required.');
  }

  const res = await query(
    `SELECT * FROM users WHERE LOWER(username) = $1 LIMIT 1`,
    [norm]
  );
  if (res.rows.length === 0) {
    throw new AppError(401, 'Invalid username or password.');
  }

  const row = res.rows[0];
  const storedHash = row.password_hash ? String(row.password_hash) : '';
  if (!storedHash || !verifyPassword(password, storedHash)) {
    throw new AppError(401, 'Invalid username or password.');
  }

  const totpEnabled = Boolean(row.totp_enabled);
  const totpSecret = row.totp_secret ? String(row.totp_secret) : '';
  let mfaVerified = !totpEnabled;

  if (totpEnabled) {
    if (!totpCode?.trim()) {
      throw new AppError(401, 'Enter your 6-digit authenticator code (TOTP).', {
        code: 'TOTP_REQUIRED',
      });
    }
    if (!totpSecret || !verifyTotpCode(totpSecret, totpCode)) {
      throw new AppError(401, 'Invalid or expired 6-digit TOTP code.', {
        code: 'INVALID_TOTP',
      });
    }
    mfaVerified = true;
  }

  const user = mapUserRow(row);
  const { token, expiresAt } = signAuthToken(user, mfaVerified);
  return { token, user, mfaVerified, expiresAt };
}

export async function registerUser(input: {
  name: string;
  username: string;
  password: string;
  role: UserRole;
  phone?: string;
  zone?: string;
}): Promise<{ session: AuthSession; totp: TotpSetupPayload }> {
  const norm = input.username.trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,32}$/.test(norm)) {
    throw new AppError(400, 'Username must be 3-32 characters (letters, numbers, ., _, -).');
  }
  if (input.password.length < 8) {
    throw new AppError(400, 'Password must be at least 8 characters.');
  }

  const existing = await query('SELECT id FROM users WHERE LOWER(username) = $1 LIMIT 1', [norm]);
  if (existing.rows.length > 0) {
    throw new AppError(409, `Username "${norm}" is already taken.`);
  }

  const id = `usr-${crypto.randomUUID().slice(0, 8)}`;
  const passwordHash = hashPassword(input.password);
  const totpSecret = generateTotpSecret();
  const safeRole: UserRole =
    input.role === 'COORDINATOR' ? 'VOLUNTEER' : input.role; // Prevent self-promoting to COORDINATOR

  await query(
    `
    INSERT INTO users (id, name, username, password_hash, totp_secret, totp_enabled, role, phone, zone, collection_point_id, shelter_id)
    VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7, $8, NULL, NULL)
    `,
    [
      id,
      input.name.trim(),
      norm,
      passwordHash,
      totpSecret,
      safeRole,
      input.phone?.trim() || '',
      input.zone?.trim() || 'Delhi NCR',
    ]
  );

  const userRes = await query('SELECT * FROM users WHERE id = $1', [id]);
  const user = mapUserRow(userRes.rows[0]);
  const { token, expiresAt } = signAuthToken(user, false);
  return {
    session: { token, user, mfaVerified: false, expiresAt },
    totp: {
      secret: totpSecret,
      otpAuthUri: buildOtpAuthUri(norm, totpSecret),
      username: norm,
    },
  };
}

export async function getTotpSetupForUser(userId: string): Promise<TotpSetupPayload> {
  const res = await query('SELECT id, username, totp_secret FROM users WHERE id = $1 LIMIT 1', [userId]);
  if (res.rows.length === 0) throw new AppError(404, 'User not found.');
  const row = res.rows[0];
  let secret = row.totp_secret ? String(row.totp_secret) : '';
  if (!secret) {
    secret = generateTotpSecret();
    await query('UPDATE users SET totp_secret = $1 WHERE id = $2', [secret, userId]);
  }
  const username = row.username ? String(row.username) : String(row.id);
  return {
    secret,
    otpAuthUri: buildOtpAuthUri(username, secret),
    username,
  };
}

export async function verifyTotpEnrollment(userId: string, code: string): Promise<AuthSession> {
  const res = await query('SELECT * FROM users WHERE id = $1 LIMIT 1', [userId]);
  if (res.rows.length === 0) throw new AppError(404, 'User not found.');
  const row = res.rows[0];
  const secret = row.totp_secret ? String(row.totp_secret) : '';
  if (!secret || !verifyTotpCode(secret, code)) {
    throw new AppError(400, 'Invalid 6-digit TOTP code. Check your authenticator clock and try again.');
  }
  await query('UPDATE users SET totp_enabled = TRUE WHERE id = $1', [userId]);
  const updated = await query('SELECT * FROM users WHERE id = $1', [userId]);
  const user = mapUserRow(updated.rows[0]);
  const { token, expiresAt } = signAuthToken(user, true);
  return { token, user, mfaVerified: true, expiresAt };
}

function readHeader(headers: Record<string, string | undefined>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export async function resolveActorFromHeaders(headers: Record<string, string | undefined>): Promise<{
  user: UserProfile | null;
  authMethod: 'jwt' | 'dev-header' | 'anonymous';
}> {
  const authHeader = readHeader(headers, 'authorization');
  if (authHeader?.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    const payload = verifyAuthToken(token);
    if (!payload) {
      return { user: null, authMethod: 'anonymous' };
    }
    const res = await query('SELECT * FROM users WHERE id = $1 LIMIT 1', [payload.sub]);
    if (res.rows.length === 0) return { user: null, authMethod: 'anonymous' };
    return { user: mapUserRow(res.rows[0]), authMethod: 'jwt' };
  }

  // Dev/test convenience header disabled whenever AUTH_STRICT=true (enabled on AWS Lambda).
  if (process.env.AUTH_STRICT !== 'true') {
    const devUserId = readHeader(headers, 'x-user-id');
    if (devUserId?.trim()) {
      const res = await query('SELECT * FROM users WHERE id = $1 LIMIT 1', [devUserId.trim()]);
      if (res.rows.length > 0) {
        return { user: mapUserRow(res.rows[0]), authMethod: 'dev-header' };
      }
    }
  }

  return { user: null, authMethod: 'anonymous' };
}

export async function requireAuth(headers: Record<string, string | undefined>): Promise<UserProfile> {
  const { user } = await resolveActorFromHeaders(headers);
  if (!user) {
    throw new AppError(401, 'Sign in required. Authenticate with username, password, and TOTP code.', {
      code: 'AUTH_REQUIRED',
    });
  }
  return user;
}

export function requireRole(actor: UserProfile, allowed: UserRole[]): void {
  if (!allowed.includes(actor.role)) {
    throw new AppError(
      403,
      `Role ${actor.role} is not permitted for this action (requires: ${allowed.join(' or ')}).`,
      { code: 'FORBIDDEN_ROLE' }
    );
  }
}

export function filterClaimsForActor(claims: Claim[], actor: UserProfile | null): Claim[] {
  return claims.map((c) => {
    const canSeePickupPin = Boolean(
      actor &&
        (actor.role === 'COORDINATOR' ||
          (actor.role === 'HUB' && (!actor.collectionPointId || actor.collectionPointId === c.collectionPointId)))
    );
    const canSeeDeliveryPin = Boolean(
      actor &&
        (actor.role === 'COORDINATOR' ||
          (actor.role === 'SHELTER' && (!actor.shelterId || actor.shelterId === c.targetShelterId)))
    );
    return {
      ...c,
      pickupPin: canSeePickupPin ? c.pickupPin ?? null : null,
      deliveryPin: canSeeDeliveryPin ? c.deliveryPin ?? null : null,
    };
  });
}

export function filterLocationsForActor(
  locations: GpsPing[],
  claims: Claim[],
  actor: UserProfile | null
): GpsPing[] {
  if (!actor) return [];
  if (actor.role === 'COORDINATOR') return locations;
  const allowedIds = new Set(
    claims
      .filter((c) => {
        if (actor.role === 'VOLUNTEER') return c.volunteerId === actor.id;
        if (actor.role === 'HUB') return !actor.collectionPointId || c.collectionPointId === actor.collectionPointId;
        if (actor.role === 'SHELTER') return !actor.shelterId || c.targetShelterId === actor.shelterId;
        return false;
      })
      .map((c) => c.id)
  );
  return locations.filter((l) => allowedIds.has(l.claimId));
}
