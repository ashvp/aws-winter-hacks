import { seedDatabase } from './db/migrate.js';
import { handleRequest } from './routes/router.js';
import { sweepExpiredLeases } from './services/claimService.js';

interface ApiGatewayHttpV2Event {
  rawPath?: string;
  rawQueryString?: string;
  queryStringParameters?: Record<string, string | undefined>;
  headers?: Record<string, string | undefined>;
  body?: string | null;
  isBase64Encoded?: boolean;
  requestContext?: {
    http?: {
      method?: string;
      path?: string;
    };
  };
  source?: string;
  'detail-type'?: string;
}

let initialized = false;

export async function handler(event: ApiGatewayHttpV2Event) {
  if (!initialized) {
    await seedDatabase(false);
    initialized = true;
  }

  // EventBridge scheduled event to auto-release expired claim leases
  if (event.source === 'aws.events' || event['detail-type'] === 'Scheduled Event') {
    const res = await sweepExpiredLeases(false);
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'sweepExpiredLeases', ...res }),
    };
  }

  const method = event.requestContext?.http?.method ?? 'GET';
  const path = event.rawPath ?? event.requestContext?.http?.path ?? '/';
  let body: unknown = undefined;

  if (event.body) {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, 'base64').toString('utf8')
      : event.body;
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
  }

  return handleRequest({
    method,
    path,
    query: event.queryStringParameters ?? {},
    headers: event.headers ?? {},
    body,
  });
}
