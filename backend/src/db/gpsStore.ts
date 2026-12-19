import fs from 'node:fs';
import path from 'node:path';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  DeleteCommand,
} from '@aws-sdk/lib-dynamodb';
import type { GpsPing } from '@blanket-run/shared';
import { getConfig } from '../config.js';

export type GpsStoreMode = 'dynamodb' | 'local-dynamodb-mock';

interface GpsDdbItem extends GpsPing {
  pk: string;
  sk: string;
  ttl: number;
}

interface LocalStoreFile {
  items: Record<string, GpsDdbItem>;
}

const TRAIL_TTL_SECONDS = 24 * 60 * 60; // 24 hours
const ACTIVE_TTL_SECONDS = 6 * 60 * 60; // 6 hours

let ddbDocClient: DynamoDBDocumentClient | null = null;
let memoryItems: Record<string, GpsDdbItem> = {};
let loadedLocal = false;

function getDdbClient(): DynamoDBDocumentClient | null {
  const cfg = getConfig();
  if (!cfg.gpsTableName) return null;
  if (!ddbDocClient) {
    const raw = new DynamoDBClient({
      region: cfg.awsRegion,
      ...(cfg.dynamodbEndpoint ? { endpoint: cfg.dynamodbEndpoint } : {}),
    });
    ddbDocClient = DynamoDBDocumentClient.from(raw, {
      marshallOptions: { removeUndefinedValues: true },
    });
  }
  return ddbDocClient;
}

function keyOf(pk: string, sk: string): string {
  return `${pk}||${sk}`;
}

function loadLocalItems(): Record<string, GpsDdbItem> {
  const cfg = getConfig();
  if (cfg.useMemoryStores) {
    return memoryItems;
  }
  if (loadedLocal) return memoryItems;
  try {
    if (fs.existsSync(cfg.localGpsStorePath)) {
      const parsed = JSON.parse(fs.readFileSync(cfg.localGpsStorePath, 'utf8')) as LocalStoreFile;
      memoryItems = parsed.items ?? {};
    }
  } catch {
    memoryItems = {};
  }
  loadedLocal = true;
  return memoryItems;
}

function persistLocalItems(): void {
  const cfg = getConfig();
  if (cfg.useMemoryStores) return;
  try {
    fs.mkdirSync(path.dirname(cfg.localGpsStorePath), { recursive: true });
    fs.writeFileSync(
      cfg.localGpsStorePath,
      JSON.stringify({ items: memoryItems }, null, 2),
      'utf8'
    );
  } catch {
    // Non-fatal in read-only environments
  }
}

function stripMeta(item: GpsDdbItem): GpsPing {
  return {
    claimId: item.claimId,
    volunteerId: item.volunteerId,
    lat: item.lat,
    lng: item.lng,
    accuracyM: item.accuracyM,
    speedKmh: item.speedKmh,
    source: item.source,
    timestamp: item.timestamp,
  };
}

export function getGpsStoreMode(): GpsStoreMode {
  return getConfig().gpsTableName ? 'dynamodb' : 'local-dynamodb-mock';
}

export async function putPing(ping: GpsPing): Promise<GpsPing> {
  const nowSec = Math.floor(Date.now() / 1000);
  const trailItem: GpsDdbItem = {
    ...ping,
    pk: `RUN#${ping.claimId}`,
    sk: `TS#${ping.timestamp}`,
    ttl: nowSec + TRAIL_TTL_SECONDS,
  };
  const activeItem: GpsDdbItem = {
    ...ping,
    pk: 'ACTIVE#RUNS',
    sk: `RUN#${ping.claimId}`,
    ttl: nowSec + ACTIVE_TTL_SECONDS,
  };

  const client = getDdbClient();
  const tableName = getConfig().gpsTableName;
  if (client && tableName) {
    await Promise.all([
      client.send(new PutCommand({ TableName: tableName, Item: trailItem })),
      client.send(new PutCommand({ TableName: tableName, Item: activeItem })),
    ]);
    return ping;
  }

  const store = loadLocalItems();
  store[keyOf(trailItem.pk, trailItem.sk)] = trailItem;
  store[keyOf(activeItem.pk, activeItem.sk)] = activeItem;
  persistLocalItems();
  return ping;
}

export async function getTrailByRun(claimId: string): Promise<GpsPing[]> {
  const client = getDdbClient();
  const tableName = getConfig().gpsTableName;
  const nowSec = Math.floor(Date.now() / 1000);

  if (client && tableName) {
    const res = await client.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'pk = :pk AND begins_with(sk, :prefix)',
        ExpressionAttributeValues: {
          ':pk': `RUN#${claimId}`,
          ':prefix': 'TS#',
        },
        ScanIndexForward: true,
      })
    );
    return ((res.Items ?? []) as GpsDdbItem[])
      .filter((i) => !i.ttl || i.ttl > nowSec)
      .map(stripMeta);
  }

  const store = loadLocalItems();
  const pk = `RUN#${claimId}`;
  return Object.values(store)
    .filter((i) => i.pk === pk && i.sk.startsWith('TS#') && (!i.ttl || i.ttl > nowSec))
    .sort((a, b) => a.sk.localeCompare(b.sk))
    .map(stripMeta);
}

export async function getLatestByRun(claimId: string): Promise<GpsPing | null> {
  const client = getDdbClient();
  const tableName = getConfig().gpsTableName;
  const nowSec = Math.floor(Date.now() / 1000);

  if (client && tableName) {
    const res = await client.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'pk = :pk AND sk = :sk',
        ExpressionAttributeValues: {
          ':pk': 'ACTIVE#RUNS',
          ':sk': `RUN#${claimId}`,
        },
      })
    );
    const first = (res.Items?.[0] as GpsDdbItem | undefined) ?? null;
    if (!first || (first.ttl && first.ttl <= nowSec)) return null;
    return stripMeta(first);
  }

  const store = loadLocalItems();
  const found = store[keyOf('ACTIVE#RUNS', `RUN#${claimId}`)];
  if (!found || (found.ttl && found.ttl <= nowSec)) return null;
  return stripMeta(found);
}

export async function getAllActiveLocations(): Promise<GpsPing[]> {
  const client = getDdbClient();
  const tableName = getConfig().gpsTableName;
  const nowSec = Math.floor(Date.now() / 1000);

  if (client && tableName) {
    const res = await client.send(
      new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: {
          ':pk': 'ACTIVE#RUNS',
        },
      })
    );
    return ((res.Items ?? []) as GpsDdbItem[])
      .filter((i) => !i.ttl || i.ttl > nowSec)
      .map(stripMeta);
  }

  const store = loadLocalItems();
  return Object.values(store)
    .filter((i) => i.pk === 'ACTIVE#RUNS' && (!i.ttl || i.ttl > nowSec))
    .map(stripMeta);
}

export async function clearActiveLocation(claimId: string): Promise<void> {
  const client = getDdbClient();
  const tableName = getConfig().gpsTableName;
  if (client && tableName) {
    await client.send(
      new DeleteCommand({
        TableName: tableName,
        Key: { pk: 'ACTIVE#RUNS', sk: `RUN#${claimId}` },
      })
    );
    return;
  }

  const store = loadLocalItems();
  delete store[keyOf('ACTIVE#RUNS', `RUN#${claimId}`)];
  persistLocalItems();
}

export async function resetLocalStore(): Promise<void> {
  memoryItems = {};
  loadedLocal = true;
  persistLocalItems();
}
