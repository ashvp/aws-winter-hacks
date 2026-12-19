import http from 'node:http';
import { getConfig } from './config.js';
import { getGpsStoreMode } from './db/gpsStore.js';
import { seedDatabase } from './db/migrate.js';
import { getDbMode } from './db/pgClient.js';
import { handleRequest } from './routes/router.js';
import { sweepExpiredLeases } from './services/claimService.js';

async function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function main() {
  const cfg = getConfig();
  await seedDatabase(false);
  const dbMode = await getDbMode();
  const gpsMode = getGpsStoreMode();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://localhost:${cfg.port}`);
    const query: Record<string, string | undefined> = {};
    for (const [k, v] of url.searchParams.entries()) {
      query[k] = v;
    }
    const headers: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      headers[k] = Array.isArray(v) ? v[0] : v;
    }

    const body =
      req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS'
        ? undefined
        : await readJsonBody(req);

    const out = await handleRequest({
      method: req.method || 'GET',
      path: url.pathname,
      query,
      headers,
      body,
    });

    res.writeHead(out.statusCode, out.headers);
    res.end(out.body);
  });

  server.listen(cfg.port, '0.0.0.0', () => {
    console.log(`[Blanket Run API] listening on http://localhost:${cfg.port}`);
    console.log(`[Blanket Run API] PostgreSQL mode : ${dbMode}`);
    console.log(`[Blanket Run API] GPS store mode  : ${gpsMode}`);
  });

  // Periodic lease expiry sweeper (mirrors EventBridge schedule in AWS)
  const interval = setInterval(() => {
    sweepExpiredLeases(false)
      .then((res) => {
        if (res.expiredCount > 0) {
          console.log(`[Lease Sweeper] Auto-released ${res.expiredCount} expired claim(s).`);
        }
      })
      .catch((err) => console.error('[Lease Sweeper] error:', err));
  }, 15_000);

  const shutdown = () => {
    clearInterval(interval);
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Failed to start local API server:', err);
  process.exit(1);
});
