# Multi-Tenant B2B SaaS Platform

Production-ready Multi-Tenant B2B SaaS built with **Node.js**, **Express**, **PostgreSQL** (`pg` Pool max 10, shared-schema `tenant_id` isolation via a single Data-Access Layer), **KafkaJS / Redpanda** (with Upstash/Aiven SASL support), **Vercel Serverless PDF Invoices** (`pdfkit`), and a **React** control-plane frontend.

---

## Architecture

```mermaid
flowchart LR
  Client["React / HTML Client & API Consumers"] -->|"JWT / x-tenant-id"| APIGW["Express API Gateway (src/app.js)"]
  APIGW -->|"TenantMiddleware -> TenantDAL"| PG[("PostgreSQL Shared DB (tenant_id scoped)")]
  APIGW -->|"POST /api/v1/orders -> 202 Accepted (key = tenant_id)"| Kafka[("Kafka / Redpanda (Topic: tenant.orders)")]
  Kafka -->|"Group: order-processors"| Consumer["Worker Consumer (consumer.js)"]
  Consumer -->|"TenantDAL.processOrderInventory()"| PG
  Client -->|"GET /api/invoice"| Serverless["Vercel Serverless Function (/api/invoice.js)"]
  Serverless -->|"Optional TenantDAL lookup"| PG
```

---

## Test Credentials

| Tenant | Tenant ID | Email | Password | Role |
| :--- | :--- | :--- | :--- | :--- |
| **Acme Corp (Tenant A)** | `tenant-a` | `alice@tenant-a.com` | `TenantA@123!` | `admin` |
| **Globex Inc (Tenant B)** | `tenant-b` | `bob@tenant-b.com` | `TenantB@123!` | `admin` |

---

## Folder Structure

```text
.
├── api/
│   ├── index.js                 # Vercel Serverless Express entrypoint
│   └── invoice.js               # Vercel Serverless PDFKit / mock-email invoice handler
├── docs/screenshots/            # Place EXPLAIN ANALYZE screenshots here
├── public/                      # React 18 control-plane UI
│   ├── index.html
│   ├── app.js
│   └── styles.css
├── scripts/
│   ├── benchmark.js             # Seeds 100k+ orders, runs EXPLAIN ANALYZE & N+1 vs JOIN latency
│   ├── benchmark.sql            # Raw SQL EXPLAIN ANALYZE before/after composite index
│   ├── seed.js                  # Seeds Tenant A & B, users, products, 60 orders each (+ --100k)
│   ├── test-api.ps1             # PowerShell end-to-end API & isolation verification
│   └── test-api.sh              # Bash curl end-to-end API & isolation verification
├── sql/
│   └── schema.sql               # PostgreSQL shared-schema DDL & composite index
├── src/
│   ├── config/env.js            # Environment configuration
│   ├── db/
│   │   ├── dal.js               # Single TenantDAL (every query strictly scoped by tenant_id)
│   │   ├── init.js              # Applies sql/schema.sql
│   │   └── pool.js              # pg Pool (max: 10)
│   ├── kafka/
│   │   ├── client.js            # KafkaJS factory (Redpanda local + Upstash/Aiven SASL/SSL)
│   │   └── producer.js          # Publishes OrderCreated to tenant.orders (key = tenant_id)
│   ├── middleware/
│   │   ├── errorHandler.js      # Centralized error & 404 handlers
│   │   └── tenant.js            # Extracts tenant from JWT or x-tenant-id; rejects spoofing (403)
│   ├── routes/
│   │   ├── auth.js              # POST /api/v1/auth/login, GET /api/v1/auth/me
│   │   ├── orders.js            # POST /api/v1/orders (202), GET /orders-slow, GET /orders-fast
│   │   └── products.js          # GET /api/v1/products
│   └── app.js                   # Express app factory
├── tests/
│   └── tenant-isolation.test.js # Automated tenant isolation & cold-start test suite
├── consumer.js                  # Standalone KafkaJS consumer (group: order-processors)
├── docker-compose.yml           # PostgreSQL 16 + Redpanda + Redpanda Console
├── postman_collection.json      # Postman v2.1 collection
├── server.js                    # Local HTTP server entry point
├── vercel.json                  # Vercel routing & serverless config
└── .env.example                 # Local + Upstash/Aiven env template
```

---

## Local Setup & Quickstart

### 1. Start PostgreSQL & Redpanda (Kafka)
```bash
cp .env.example .env
docker-compose up -d
```
- PostgreSQL runs on `localhost:5432`
- Redpanda Kafka broker runs on `localhost:9092`
- Redpanda Console UI runs on `http://localhost:8080`

### 2. Install Dependencies, Initialize Schema & Seed Data
```bash
npm install
npm run db:init
npm run seed
```
This seeds **Tenant A** and **Tenant B**, each with a test user, 5 products, and **60 orders** (120+ order items per tenant).

### 3. Start API Gateway & Kafka Consumer
In terminal 1 (API + React UI):
```bash
npm start
```
Open `http://localhost:3000` in your browser.

In terminal 2 (Kafka consumer worker `order-processors`):
```bash
npm run consumer
```

### 4. Run Tenant Isolation Tests & API Scripts
Automated test suite (`node:test`):
```bash
npm test
```
End-to-end curl / PowerShell verification against a running server:
```bash
# Bash / Git Bash / WSL
bash scripts/test-api.sh

# Windows PowerShell
powershell -ExecutionPolicy Bypass -File scripts/test-api.ps1
```
You can also import `postman_collection.json` directly into Postman.

---

## 100k+ Row Benchmark (`EXPLAIN ANALYZE` & N+1 vs JOIN)

Seed 100,000+ orders and run the automated benchmark (drops composite index -> measures `EXPLAIN ANALYZE` & `/orders-slow` vs `/orders-fast` -> recreates `idx_orders_tenant_created_at (tenant_id, created_at DESC)` -> re-measures):
```bash
npm run benchmark
```
Or run the SQL script directly in `psql`:
```bash
psql "$DATABASE_URL" -f scripts/benchmark.sql
```

### `EXPLAIN ANALYZE` Before vs After Composite Index `(tenant_id, created_at DESC)`

| Metric / Observation | Before Composite Index | After Composite Index `(tenant_id, created_at DESC)` |
| :--- | :--- | :--- |
| **Scan Strategy** | `Seq Scan on orders` + `Sort (top-N heapsort)` | `Index Scan using idx_orders_tenant_created_at` |
| **Planning Time (ms)** | _Record from `npm run benchmark`_ | _Record from `npm run benchmark`_ |
| **Execution Time (ms)** | _Record from `npm run benchmark`_ | _Record from `npm run benchmark`_ |
| **`/orders-slow` (N+1, 200 rows)** | _Record latency (201 queries)_ | _Record latency (201 queries)_ |
| **`/orders-fast` (JOIN `json_agg`, 200 rows)** | _Record latency (1 query)_ | _Record latency (1 query)_ |
| **Screenshot** | ![EXPLAIN ANALYZE Before Index](./docs/screenshots/explain-before.png) | ![EXPLAIN ANALYZE After Index](./docs/screenshots/explain-after.png) |

---

## Serverless Invoice Telemetry (`/api/invoice.js`)

Invoke `/api/invoice` twice to observe the module-level `isColdStart` flag transition from `true` to `false`:
```bash
# 1st invocation (Cold Start)
curl -i "http://localhost:3000/api/invoice?tenantId=tenant-a&mode=email"

# 2nd invocation (Warm Start)
curl -i "http://localhost:3000/api/invoice?tenantId=tenant-a&mode=email"

# Binary PDF Download
curl -o invoice.pdf "http://localhost:3000/api/invoice?tenantId=tenant-a"
```

### Cold Start vs Warm Start Table

| Invocation # | `X-Cold-Start` Flag | Execution Time (`X-Execution-Ms`) | Notes |
| :--- | :--- | :--- | :--- |
| **1 (Cold)** | `true` | _Record from console / header_ | Module initialization + `pdfkit` font load |
| **2 (Warm)** | `false` | _Record from console / header_ | Reuses warm container & loaded `pdfkit` module |
| **3 (Warm)** | `false` | _Record from console / header_ | Steady-state warm execution |

---

## Production Deployment Guide

### A. Deploy API Gateway & `/api/invoice.js` to Vercel
1. Provision managed PostgreSQL (Neon, Supabase, or Render Postgres) and run `sql/schema.sql` + `npm run seed`.
2. Provision managed Kafka (Upstash Kafka or Aiven for Apache Kafka) and create topic `tenant.orders`.
3. Install Vercel CLI and deploy:
   ```bash
   npx vercel --prod
   ```
4. Configure Environment Variables in **Vercel Project Settings -> Environment Variables**:
   - `DATABASE_URL` (with `?sslmode=require`)
   - `PG_POOL_MAX=10`
   - `PG_SSL=true`
   - `PG_SSL_REJECT_UNAUTHORIZED=false`
   - `JWT_SECRET=<strong-random-secret>`
   - `ALLOW_HEADER_TENANT=false` (recommended in strict production)
   - `KAFKA_BROKERS=<upstash-or-aiven-broker:9092>`
   - `KAFKA_SSL=true`
   - `KAFKA_SASL_MECHANISM=scram-sha-256`
   - `KAFKA_SASL_USERNAME=<username>`
   - `KAFKA_SASL_PASSWORD=<password>`
   - `KAFKA_ORDERS_TOPIC=tenant.orders`

### B. Deploy Kafka Consumer (`consumer.js`) to Render or Railway
Vercel Serverless Functions are request-driven and cannot host long-lived Kafka consumers. Deploy `consumer.js` as a dedicated **Background Worker**:

- **Render**:
  1. Create a new **Background Worker** connected to this repository.
  2. **Build Command**: `npm install`
  3. **Start Command**: `npm run consumer`
  4. Add the exact same `DATABASE_URL`, `PG_SSL`, and `KAFKA_*` SASL/SSL environment variables.

- **Railway**:
  1. Create a new Service from the repository.
  2. Set **Start Command** to `npm run consumer`.
  3. Add `DATABASE_URL`, `PG_SSL`, and `KAFKA_*` SASL/SSL environment variables.
