# Blanket Run

**Turn donated blankets and jackets into accurate, equitable, trackable winter deliveries.**

Built for **AWS Winter Hacks 2026 (WeMakeDevs × AWS Builder Center)**.

## Live Deployment

| Service | Live URL |
|---|---|
| **Mobile-First PWA (AWS Amplify Gen 3)** | https://aws-winter-hacks-0kkmur.amplify.app |
| **Public Impact Dashboard** | https://aws-winter-hacks-0kkmur.amplify.app/#/impact |
| **API Health Check** | https://pz3xz2rpj9.execute-api.ap-south-1.amazonaws.com/api/health |
| **Live Data Integrity Proof** | https://pz3xz2rpj9.execute-api.ap-south-1.amazonaws.com/api/integrity |

## Why Blanket Run?

| Real-World Pain Point | Solution |
|---|---|
| **Multiple volunteers claim the same bundle** | Atomic PostgreSQL row-level locking (`SELECT ... FOR UPDATE`) + optimistic `version` checks + `x-idempotency-key` deduplication. Built-in **20-way race simulator** proves **1 winner, 19 HTTP 409 blocks, 0 oversold**. |
| **Abandoned pickups freeze winter stock** | Time-bounded pickup **leases** (default 30 min) with live countdowns; expired leases auto-release stock to `AVAILABLE` via **EventBridge** (5-min sweep). |
| **Shelter needs change mid-route** | Reducing or cancelling a request auto-flags active runs `REROUTE_NEEDED`. **Floyd-Warshall APSP (`O(V³)`) + 2-opt** routing ranks alternatives from **live phone GPS** with `0 km detour` detection and **FairShare equity weighting** so underserved shelters (`0%` covered) aren't starved. |
| **Stuck or unresponsive deliveries** | Shelters and hubs can tap **Report overdue** inside the Update Need modal to reopen unmet demand, release the bundle cleanly, and log an immutable `OVERDUE_REPORTED` custody event. |
| **Inventory drift & unverified handoffs** | **QR-tagged bundles** (`BR:BNDL-101` / `B101`) + **Shelter Door QRs** (`BR:SHL-YAMUNA`) verify pickups (with variance reconciliation), full/split drops, batch stop drops, and celebratory **Delivery Confirmed** receipts. |
| **Field usability, language & weak signal** | Calm minimalist **Rule-of-4** mobile PWA with **5-tab bottom nav**, **distance filter** (`All / ≤ 5 km / ≤ 10 km`), **English / Tamil (`தமிழ்`) / Hindi (`हिन्दी`)**, WCAG AA accessibility, **Service Worker + IndexedDB offline action queue** (auto-syncs with SHA-256 idempotency), and **S3 photo proof**. |
| **Security, RBAC & unforgeable handoffs** | Salted `scrypt` password auth + **RFC 6238 TOTP MFA** + HS256 Bearer JWTs + server-enforced **RBAC** (`COORDINATOR` / `VOLUNTEER` / `HUB` / `SHELTER`), privacy-filtered GPS & PINs, **4-digit owner-only PIN fallback** (5-strike lockout), and **per-volunteer hoarding cap** (4 bundles max). |
| **Weather-aware urgency & dispatch** | Live **Open-Meteo** overnight low temperatures (`°C tonight`), **FairShare Dispatch Planner** (`GET /api/dispatch/plan`), **5-bucket conservation check**, and **Amazon SNS** urgent/reroute/overdue alerts. |

## AWS Hybrid Architecture

```mermaid
flowchart LR
  Phone["Volunteer / Hub / Shelter Phone (PWA)"] -->|HTTPS| Amplify["AWS Amplify Gen 3 Hosting"]
  Phone -->|REST + QR + GPS| APIGW["API Gateway (HTTP API)"]
  APIGW --> Lambda["AWS Lambda (Node.js 22 · Blue-Green)"]
  CD["CodeDeploy + PreTraffic Hook + CloudWatch Alarms"] -.-> Lambda
  EB["EventBridge (5-min Lease Sweep)"] --> Lambda
  Lambda -->|"ACID Inventory, Atomic Claims, Custody Ledger"| RDS["Amazon RDS PostgreSQL"]
  Lambda -->|"High-Frequency GPS Breadcrumbs + TTL"| DDB["Amazon DynamoDB"]
  Lambda -->|"Turn-by-Turn Geo Routes"| Loc["Amazon Location Service (Maps + Routes)"]
  Phone -->|"MapLibre GL Vector Tiles"| Loc
```

- **Amazon RDS PostgreSQL**: System of record for hubs, QR bundles, shelter requests, atomic claims, custody audit log, and invariant checks (`/api/integrity`).
- **Amazon DynamoDB (TTL enabled)**: Absorbs high-frequency live volunteer GPS pings (`RUN#<claimId>` breadcrumbs with 24h TTL + `ACTIVE#RUNS` latest positions with 6h TTL).
- **Amazon Location Service (v2 Maps + Geo Routes)**: Renders dark vector maps in **MapLibre GL** and computes street-following multi-stop turn-by-turn navigation (`Car` / `Scooter` / `Walking`) with hands-free Web Speech voice guidance (gracefully falls back to **Floyd-Warshall** corridor routing locally when no AWS key is set).
- **AWS Lambda + HTTP API Gateway + CodeDeploy + CloudWatch Alarms**: Blue-Green/canary deployments gated by `PreTrafficSmokeFunction` with automated CloudWatch error & latency alarms.
- **AWS EventBridge**: Scheduled 5-minute lease-expiry sweep releasing abandoned pickups back to `AVAILABLE`.
- **AWS Amplify Gen 3 (`amplify.jsonc`)**: Hosts the mobile-first PWA over HTTPS (required for phone camera QR scanning and live geolocation).

## Seeded Demo Accounts (Password + RFC 6238 TOTP MFA)

All accounts enforce salted `scrypt` passwords + 6-digit TOTP codes (add the Base32 secret to Google Authenticator / Authy, or use the **Authenticator QR** inside the Account modal):

| Role | Username | Password | TOTP Base32 Secret |
|---|---|---|---|
| **Coordinator** | `coordinator` | `WinterCoord#2026` | `JBSWY3DPEHPK3PXP` |
| **Volunteer (Aarav)** | `aarav` | `BlanketVol#2026` | `KRSXG5CTMVRXEZLU` |
| **Volunteer (Priya)** | `priya` | `BlanketVol#2026` | `MFRGGZDFMZTWQ2LK` |
| **Hub Staff (Meera)** | `hub` | `BlanketHub#2026` | `NBSWY3DPFQQHO33S` |
| **Shelter Manager (Kabir)** | `shelter` | `BlanketShl#2026` | `ONXW2ZJAMRQXIYJ2` |

*(Seeded active run `clm-demo-1` PINs: Pickup `4821` · Delivery `7394` — visible only to authorized hub/shelter/coordinator roles.)*

## 2-Minute Judge Demo Script

1. **Public Impact & Integrity (`#/impact`):** Show live delivered count and `Integrity verified` badge (backed by SQL invariant checks at `/api/integrity`).
2. **20-Way Atomic Race (`Demo Lab` → button 1):** Fire 20 volunteers at the same bundle simultaneously → **1 WON (`201`), 19 BLOCKED (`409`), 0 oversold**.
3. **Live City Autopilot (`Demo Lab` → button 0):** Switch to the **Map** tab and watch autonomous volunteers glide along real Amazon Location roads, pack QR bundles, surge demand, and deliver (cost-safe, auto-stops after 3 min).
4. **Mid-Route Cut & FairShare Reroute (`Demo Lab` → button 2):** Cut a shelter's need mid-route → open **Reroute** to inspect **Floyd-Warshall** detour distances + **FairShare** equity priority, then tap **Auto-fix** or **Split Delivery**.
5. **QR Handoff & Multilingual Field UX:** Switch language (**EN / தமிழ் / हिन्दी**), open **Scan** to verify a bundle or Door QR (showing the **Delivery Confirmed** receipt), or tap **`?`** for the 3-step Quick Guide.

## Project Structure

```text
packages/shared/   # Shared TypeScript types & geo helpers (haversineKm, ETA)
backend/           # AWS Lambda handler, unified router, preTraffic hook, PostgreSQL & DynamoDB layers
  src/db/          # pgClient (RDS pg.Pool or local PGlite), gpsStore (DynamoDB or local mock)
  src/services/    # Atomic claims, FairShare + Floyd-Warshall routing, QR, weather, impact & autopilot
  src/__tests__/   # 19 Vitest integration tests (20-way race, overdue safety net, FairShare, integrity)
frontend/          # Mobile-first React + Vite + Tailwind PWA (MapLibre GL, QR gen & scanner, EN/TA/HI)
  src/__tests__/   # Vitest i18n parity & formatting tests
infra/             # AWS SAM template (template.yaml) with CodeDeploy Blue-Green & CloudWatch alarms
.github/workflows/ # GitHub Actions CI (test + build + zero-node_modules Lambda check) & deploy
amplify.jsonc      # AWS Amplify Gen 3 hosting configuration
```

## Quick Start (Zero Docker Required)

Locally, the backend runs **embedded real PostgreSQL (`@electric-sql/pglite`)** in `.data/pgdata` and a **DynamoDB-compatible local GPS store** in `.data/gps-store.json`.

```bash
npm install
npm run dev
```

- **Mobile-first PWA**: `http://localhost:5173`
- **API Server**: `http://localhost:4000` (health check: `GET /api/health`)

## Tests & Production Build

```bash
npm test         # Runs 19 backend integration tests + 2 frontend i18n tests
npm run build    # Builds @blanket-run/shared, backend Lambda bundles, and frontend PWA dist
```

## Deploy to AWS

1. **Provision RDS PostgreSQL** (e.g., `db.t4g.micro` Free Tier eligible).
2. **Build all packages & Lambda bundles**:
   ```bash
   npm run build
   ```
3. **Package & deploy the SAM/CloudFormation stack (`ap-south-1`)**:
   ```bash
   aws cloudformation package --template-file infra/template.yaml --s3-bucket <your-deploy-bucket> --output-template-file infra/packaged.yaml --region ap-south-1
   aws cloudformation deploy --template-file infra/packaged.yaml --stack-name blanket-run --region ap-south-1 --capabilities CAPABILITY_IAM --parameter-overrides DatabaseUrl="postgresql://..." AwsLocationApiKey="<key>"
   ```
4. **Host the PWA on AWS Amplify Gen 3** using the root `amplify.jsonc` (`output_directory: "frontend/dist"`, `spa_fallback: "/index.html"`) and set `VITE_API_BASE_URL` to the stack's `ApiUrl` output.

## AI Assistance Disclosure

This project was developed with assistance from an AI coding assistant (**Antigravity**) for architecture planning, code generation, automated testing, accessibility/translation audits, AWS deployment automation, and documentation. All design decisions, reviews, AWS account provisioning, and final verification were directed and approved by the project author.
