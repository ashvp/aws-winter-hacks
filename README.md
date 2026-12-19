# Blanket Run

**Turn donated blankets and jackets into accurate, trackable winter deliveries.**

Built for **AWS Winter Hacks (WeMakeDevs × AWS Builder Center)**.

## Why Blanket Run?

| Real-World Pain Point | Solution |
|---|---|
| **Two volunteers claim the same bundle** | Atomic PostgreSQL row-level locking (`SELECT ... FOR UPDATE`) + optimistic `version` checks + `x-idempotency-key` deduplication. Losers get **HTTP 409 Conflict** with instant 1-tap alternative bundles. |
| **Abandoned / ghost pickups freeze stock** | Time-bounded claim **pickup leases** (default 30 min) with live countdowns; expired leases auto-release stock back to `AVAILABLE` via periodic sweeper / EventBridge schedule. |
| **Shelter needs change mid-route** | Reducing or cancelling a request automatically flags affected `IN_TRANSIT` runs as `REROUTE_NEEDED`. Volunteers get nearby shelters ranked from their **live phone GPS** with 1-tap **Redirect**, **Split Delivery**, or **Return to Hub**. |
| **Inventory drift & unverified handoffs** | **QR-tagged bundles** (`BR:BNDL-101`) + **Shelter Door QRs** (`BR:SHL-YAMUNA`) create an end-to-end chain of custody (`PACKED → CLAIMED → PICKUP_SCANNED → DELIVERY_SCANNED`). |
| **Volunteers are on phones, not laptops** | Mobile-first installable **PWA** hosted on **AWS Amplify** with bottom nav, camera QR scanner, printable QR labels, and battery-throttled live GPS tracking (`≥ 40m` or `15s`, auto-stops on delivery). |

## AWS Hybrid Architecture (Option A)

```mermaid
flowchart LR
  Phone["Volunteer / Hub / Shelter Phone (PWA)"] -->|HTTPS| Amplify["AWS Amplify Hosting"]
  Phone -->|REST + QR + GPS| APIGW["API Gateway (HTTP API)"]
  APIGW --> Lambda["AWS Lambda (Node.js 22)"]
  EB["EventBridge (5-min Lease Sweep)"] --> Lambda
  Lambda -->|"ACID Inventory, Atomic Claims, Custody Ledger"| RDS["Amazon RDS PostgreSQL (+ PostGIS)"]
  Lambda -->|"High-Frequency GPS Breadcrumbs + TTL"| DDB["Amazon DynamoDB"]
  Lambda -->|"Turn-by-Turn Geo Routes"| Loc["Amazon Location Service (Maps + Routes)"]
  Phone -->|"MapLibre GL Vector Tiles"| Loc
```

- **Amazon RDS PostgreSQL**: System of record for hubs, QR bundles, shelter requests, atomic claims, custody audit log, and geospatial distance ranking.
- **Amazon DynamoDB (TTL enabled)**: Absorbs frequent live volunteer GPS pings (`RUN#<claimId>` breadcrumbs with 24h TTL + `ACTIVE#RUNS` latest positions with 6h TTL).
- **Amazon Location Service (Maps + Geo Routes)**: Renders dark vector maps in MapLibre GL and computes street-following multi-stop turn-by-turn navigation (`Car` / `Scooter` / `Pedestrian`) with hands-free Web Speech voice guidance (gracefully falls back to our **Floyd-Warshall** road corridor navigator locally when no AWS key is set).
- **AWS Lambda + HTTP API Gateway + EventBridge**: Serverless compute handling API requests and scheduled lease-expiry sweeps.
- **AWS Amplify**: Hosts the mobile-first PWA over HTTPS (required for phone camera QR scanning and live geolocation).

## Project Structure

```
packages/shared/   # Shared TypeScript types & geo helpers (haversineKm, ETA)
backend/           # AWS Lambda handler, unified router, PostgreSQL & DynamoDB layers
  src/db/          # pgClient (RDS pg.Pool or local PGlite), gpsStore (DynamoDB or local mock)
  src/services/    # Atomic claiming, mid-route rerouting, QR lookup, Demo Lab helpers
  src/__tests__/   # Vitest integration tests covering races, QR variance, GPS & reroutes
frontend/          # Mobile-first React + Vite + Tailwind PWA (Leaflet map, QR gen & scanner)
infra/             # AWS SAM template (template.yaml) & Amplify spec (amplify.yml)
docker-compose.yml # Optional local PostGIS 16 + DynamoDB Local
```

## Quick Start (Zero Docker Required)

By default, running locally uses **embedded real PostgreSQL (`@electric-sql/pglite`)** persisted in `.data/pgdata` and a **DynamoDB-compatible local GPS store** persisted in `.data/gps-store.json`.

```bash
npm install
npm run dev
```

- **Mobile-first PWA**: `http://localhost:5173`
- **API Server**: `http://localhost:4000` (health check: `GET /api/health`)

### Optional: Run with Real Local Postgres (PostGIS) + DynamoDB Local

```bash
docker compose up -d
```

Then set environment variables before running the backend:

```powershell
$env:DATABASE_URL="postgresql://postgres:postgrespassword@localhost:5432/blanketrun"
$env:GPS_TABLE_NAME="blanket-run-gps"
$env:DYNAMODB_ENDPOINT="http://localhost:8000"
npm run dev
```

## Running Tests & Production Build

```bash
npm test         # Runs concurrency, QR variance, lease expiry, GPS & reroute integration tests
npm run build    # Builds @blanket-run/shared, backend Lambda bundle, and frontend PWA dist
```

## Demo Lab (Built Into the App)

Tap **Demo Lab** in the top bar to demonstrate every hard problem in under 2 minutes:
1. **Simulate Simultaneous Double-Claim** — fires Aarav & Priya claiming the exact same bundle simultaneously → 1 succeeds (`201`), 1 is blocked (`409 Conflict`) with suggested alternatives.
2. **Trigger Mid-Route Shelter Cut** — cuts Yamuna Pushta's remaining need below what Aarav is carrying → triggers `REROUTE_NEEDED` alert with GPS-ranked redirect & split options.
3. **Move Active Volunteer GPS (+30%)** — writes a real GPS ping into the DynamoDB telemetry store and moves the pin/trail on the live map.
4. **Expire Pending Claim Leases Now** — releases `RESERVED` claims back to `AVAILABLE`.
5. **Reset Demo Scenario** — restores clean seeded Delhi NCR state anytime.

## Deploy to AWS

1. **Provision RDS PostgreSQL** (e.g., `db.t4g.micro` Free Tier eligible) and note its connection URL.
2. **Build the Lambda bundle**:
   ```bash
   npm run build
   ```
3. **Deploy SAM stack** (`DynamoDB` + `Lambda` + `API Gateway` + `EventBridge` + `Amazon Location` IAM policy):
   ```bash
   cd infra
   sam deploy --guided --parameter-overrides DatabaseUrl="postgresql://..." AwsLocationApiKey="your-location-api-key"
   ```
   *(To create an API key, open **Amazon Location Service → API keys** in the AWS Console and allow `geo-maps:GetTile`, `geo-maps:GetStyleDescriptor`, and `geo-routes:CalculateRoutes`.)*
4. **Connect repo to AWS Amplify Hosting** using `infra/amplify.yml`, set `VITE_API_BASE_URL` to the `ApiUrl` output from SAM, and deploy!

## Verification Checklist

- [x] Double-claim race condition strictly yields 1 winner + 1 HTTP `409 Conflict`
- [x] Idempotent claim retries return original claim without duplicating
- [x] QR pickup scan supports physical count variance reconciliation
- [x] Mid-route shelter need reductions flag active runs `REROUTE_NEEDED`
- [x] Reroute options rank nearby open shelters from live GPS coordinates
- [x] Full & split delivery via either Bundle QR or Shelter Door QR
- [x] Expired pickup leases auto-release stock back to `AVAILABLE`
