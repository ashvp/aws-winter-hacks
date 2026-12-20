import crypto from 'node:crypto';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { ProofUploadResponse, UserProfile } from '@blanket-run/shared';
import { query, withTransaction } from '../db/pgClient.js';
import { AppError } from '../errors.js';

let s3Client: S3Client | null = null;

function getS3Client(): S3Client {
  if (!s3Client) {
    s3Client = new S3Client({ region: process.env.AWS_REGION || 'ap-south-1' });
  }
  return s3Client;
}

export function getProofMode(): 's3' | 'local-inline' {
  return process.env.PROOF_BUCKET_NAME ? 's3' : 'local-inline';
}

export async function createProofUploadUrl(input: {
  claimId: string;
  kind: 'PICKUP' | 'DELIVERY';
  contentType?: string;
}): Promise<ProofUploadResponse> {
  const bucket = process.env.PROOF_BUCKET_NAME;
  const safeType =
    input.contentType && input.contentType.startsWith('image/')
      ? input.contentType
      : 'image/jpeg';
  const ext = safeType.includes('png') ? 'png' : safeType.includes('webp') ? 'webp' : 'jpg';
  const storageKey = `proofs/${input.claimId}/${input.kind.toLowerCase()}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.${ext}`;

  if (!bucket) {
    return {
      uploadUrl: null,
      storageKey,
      mode: 'local-inline',
    };
  }

  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: storageKey,
    ContentType: safeType,
  });
  const uploadUrl = await getSignedUrl(getS3Client(), command, { expiresIn: 300 });
  return {
    uploadUrl,
    storageKey,
    mode: 's3',
  };
}

export async function recordClaimProof(input: {
  claimId: string;
  kind: 'PICKUP' | 'DELIVERY';
  storageKey: string;
  contentType?: string;
  actor: UserProfile;
}): Promise<{ id: string; claimId: string; storageKey: string; proofUrl: string }> {
  const bucket = process.env.PROOF_BUCKET_NAME;
  const proofUrl = bucket
    ? `s3://${bucket}/${input.storageKey}`
    : `local://${input.storageKey}`;

  return withTransaction(async (tx) => {
    const claimRes = await tx.query('SELECT id, bundle_id, target_request_id FROM claims WHERE id = $1', [
      input.claimId,
    ]);
    if (claimRes.rows.length === 0) {
      throw new AppError(404, 'Claim not found.');
    }
    const row = claimRes.rows[0];
    const id = `prf-${crypto.randomUUID().slice(0, 8)}`;

    await tx.query(
      `
      INSERT INTO delivery_proofs (id, claim_id, actor_id, kind, storage_key, content_type)
      VALUES ($1, $2, $3, $4, $5, $6)
      `,
      [id, input.claimId, input.actor.id, input.kind, input.storageKey, input.contentType || 'image/jpeg']
    );
    await tx.query('UPDATE claims SET proof_url = $1, updated_at = NOW() WHERE id = $2', [
      proofUrl,
      input.claimId,
    ]);
    await tx.query(
      `
      INSERT INTO custody_events
        (id, bundle_id, claim_id, request_id, event_type, actor_id, message, metadata)
      VALUES
        ($1, $2, $3, $4, 'PICKUP_SCANNED', $5, $6, $7::jsonb)
      `,
      [
        `evt-${crypto.randomUUID().slice(0, 8)}`,
        String(row.bundle_id),
        input.claimId,
        String(row.target_request_id),
        input.actor.id,
        `${input.actor.name} attached ${input.kind.toLowerCase()} photo proof (${input.storageKey}).`,
        JSON.stringify({ proofId: id, kind: input.kind, storageKey: input.storageKey }),
      ]
    );

    return { id, claimId: input.claimId, storageKey: input.storageKey, proofUrl };
  });
}
