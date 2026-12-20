import type {
  Bundle,
  Claim,
  CollectionPoint,
  CustodyEvent,
  Shelter,
  ShelterRequest,
  UserProfile,
} from '@blanket-run/shared';

export function toIso(val: unknown): string {
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'string') return val;
  return new Date().toISOString();
}

export function mapUserRow(r: Record<string, unknown>): UserProfile {
  return {
    id: String(r.id),
    name: String(r.name),
    username: r.username ? String(r.username) : undefined,
    role: r.role as UserProfile['role'],
    phone: String(r.phone),
    zone: String(r.zone),
    collectionPointId: r.collection_point_id ? String(r.collection_point_id) : null,
    shelterId: r.shelter_id ? String(r.shelter_id) : null,
    totpEnabled: r.totp_enabled != null ? Boolean(r.totp_enabled) : undefined,
  };
}

export function mapCollectionPointRow(r: Record<string, unknown>): CollectionPoint {
  return {
    id: String(r.id),
    name: String(r.name),
    address: String(r.address),
    zone: String(r.zone),
    lat: Number(r.lat),
    lng: Number(r.lng),
    contactName: String(r.contact_name),
    contactPhone: String(r.contact_phone),
    hours: String(r.hours),
  };
}

export function mapShelterRow(r: Record<string, unknown>): Shelter {
  return {
    id: String(r.id),
    name: String(r.name),
    address: String(r.address),
    zone: String(r.zone),
    lat: Number(r.lat),
    lng: Number(r.lng),
    doorQrCode: String(r.door_qr_code),
    contactName: String(r.contact_name),
    contactPhone: String(r.contact_phone),
    capacity: Number(r.capacity),
  };
}

export function mapBundleRow(r: Record<string, unknown>): Bundle {
  return {
    id: String(r.id),
    qrCode: String(r.qr_code),
    shortCode: String(r.short_code),
    collectionPointId: String(r.collection_point_id),
    collectionPointName: r.collection_point_name ? String(r.collection_point_name) : undefined,
    collectionPointZone: r.collection_point_zone ? String(r.collection_point_zone) : undefined,
    collectionPointLat: r.collection_point_lat != null ? Number(r.collection_point_lat) : undefined,
    collectionPointLng: r.collection_point_lng != null ? Number(r.collection_point_lng) : undefined,
    items: {
      blankets: Number(r.blankets),
      adultJackets: Number(r.adult_jackets),
      kidsJackets: Number(r.kids_jackets),
    },
    status: r.status as Bundle['status'],
    conditionNote: String(r.condition_note ?? ''),
    version: Number(r.version),
    packedBy: String(r.packed_by),
    packedAt: toIso(r.packed_at),
    updatedAt: toIso(r.updated_at),
    activeClaimId: r.active_claim_id ? String(r.active_claim_id) : null,
  };
}

export function mapClaimRow(r: Record<string, unknown>): Claim {
  return {
    id: String(r.id),
    bundleId: String(r.bundle_id),
    bundleQrCode: r.bundle_qr_code ? String(r.bundle_qr_code) : undefined,
    bundleShortCode: r.bundle_short_code ? String(r.bundle_short_code) : undefined,
    collectionPointId: r.collection_point_id ? String(r.collection_point_id) : undefined,
    collectionPointName: r.collection_point_name ? String(r.collection_point_name) : undefined,
    collectionPointLat: r.collection_point_lat != null ? Number(r.collection_point_lat) : undefined,
    collectionPointLng: r.collection_point_lng != null ? Number(r.collection_point_lng) : undefined,
    volunteerId: String(r.volunteer_id),
    volunteerName: r.volunteer_name ? String(r.volunteer_name) : undefined,
    targetRequestId: String(r.target_request_id),
    targetShelterId: r.target_shelter_id ? String(r.target_shelter_id) : undefined,
    targetShelterName: r.target_shelter_name ? String(r.target_shelter_name) : undefined,
    targetShelterDoorQrCode: r.target_shelter_door_qr_code
      ? String(r.target_shelter_door_qr_code)
      : undefined,
    targetShelterLat: r.target_shelter_lat != null ? Number(r.target_shelter_lat) : undefined,
    targetShelterLng: r.target_shelter_lng != null ? Number(r.target_shelter_lng) : undefined,
    targetUrgency: r.target_urgency ? (r.target_urgency as Claim['targetUrgency']) : undefined,
    status: r.status as Claim['status'],
    carry: {
      blankets: Number(r.carry_blankets),
      adultJackets: Number(r.carry_adult_jackets),
      kidsJackets: Number(r.carry_kids_jackets),
    },
    leaseExpiresAt: r.lease_expires_at ? toIso(r.lease_expires_at) : null,
    pickedUpAt: r.picked_up_at ? toIso(r.picked_up_at) : null,
    deliveredAt: r.delivered_at ? toIso(r.delivered_at) : null,
    rerouteReason: r.reroute_reason ? String(r.reroute_reason) : null,
    lastLat: r.last_lat != null ? Number(r.last_lat) : null,
    lastLng: r.last_lng != null ? Number(r.last_lng) : null,
    pickupPin: r.pickup_pin ? String(r.pickup_pin) : null,
    deliveryPin: r.delivery_pin ? String(r.delivery_pin) : null,
    pinAttempts: r.pin_attempts != null ? Number(r.pin_attempts) : 0,
    proofUrl: r.proof_url ? String(r.proof_url) : null,
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function mapShelterRequestRow(r: Record<string, unknown>): ShelterRequest {
  const needed = {
    blankets: Number(r.needed_blankets),
    adultJackets: Number(r.needed_adult_jackets),
    kidsJackets: Number(r.needed_kids_jackets),
  };
  const delivered = {
    blankets: Number(r.delivered_blankets),
    adultJackets: Number(r.delivered_adult_jackets),
    kidsJackets: Number(r.delivered_kids_jackets),
  };
  const reserved = {
    blankets: Number(r.reserved_blankets ?? 0),
    adultJackets: Number(r.reserved_adult_jackets ?? 0),
    kidsJackets: Number(r.reserved_kids_jackets ?? 0),
  };
  const inTransit = {
    blankets: Number(r.in_transit_blankets ?? 0),
    adultJackets: Number(r.in_transit_adult_jackets ?? 0),
    kidsJackets: Number(r.in_transit_kids_jackets ?? 0),
  };
  return {
    id: String(r.id),
    shelterId: String(r.shelter_id),
    shelterName: r.shelter_name ? String(r.shelter_name) : undefined,
    shelterZone: r.shelter_zone ? String(r.shelter_zone) : undefined,
    shelterDoorQrCode: r.shelter_door_qr_code ? String(r.shelter_door_qr_code) : undefined,
    shelterLat: r.shelter_lat != null ? Number(r.shelter_lat) : undefined,
    shelterLng: r.shelter_lng != null ? Number(r.shelter_lng) : undefined,
    urgency: r.urgency as ShelterRequest['urgency'],
    status: r.status as ShelterRequest['status'],
    needed,
    delivered,
    reserved,
    inTransit,
    remaining: {
      blankets: Math.max(0, needed.blankets - delivered.blankets),
      adultJackets: Math.max(0, needed.adultJackets - delivered.adultJackets),
      kidsJackets: Math.max(0, needed.kidsJackets - delivered.kidsJackets),
    },
    note: String(r.note ?? ''),
    version: Number(r.version),
    createdAt: toIso(r.created_at),
    updatedAt: toIso(r.updated_at),
  };
}

export function mapCustodyEventRow(r: Record<string, unknown>): CustodyEvent {
  let metadata: Record<string, unknown> = {};
  if (r.metadata && typeof r.metadata === 'object') {
    metadata = r.metadata as Record<string, unknown>;
  } else if (typeof r.metadata === 'string') {
    try {
      metadata = JSON.parse(r.metadata) as Record<string, unknown>;
    } catch {
      metadata = {};
    }
  }
  return {
    id: String(r.id),
    bundleId: r.bundle_id ? String(r.bundle_id) : null,
    bundleShortCode: r.bundle_short_code ? String(r.bundle_short_code) : null,
    claimId: r.claim_id ? String(r.claim_id) : null,
    requestId: r.request_id ? String(r.request_id) : null,
    eventType: r.event_type as CustodyEvent['eventType'],
    actorId: r.actor_id ? String(r.actor_id) : null,
    actorName: r.actor_name ? String(r.actor_name) : null,
    message: String(r.message),
    lat: r.lat != null ? Number(r.lat) : null,
    lng: r.lng != null ? Number(r.lng) : null,
    metadata,
    createdAt: toIso(r.created_at),
  };
}
