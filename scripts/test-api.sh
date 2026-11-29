#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:3000}"

echo "=== 1. Health Check ==="
curl -sS "$BASE_URL/health" | cat
echo ""

echo "=== 2. Login Tenant A & Tenant B ==="
TOKEN_A=$(curl -sS -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"alice@tenant-a.com","password":"TenantA@123!"}' | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.parse(d).token))")

TOKEN_B=$(curl -sS -X POST "$BASE_URL/api/v1/auth/login" \
  -H "Content-Type: application/json" \
  -d '{"email":"bob@tenant-b.com","password":"TenantB@123!"}' | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.parse(d).token))")

echo "Tenant A JWT acquired (${#TOKEN_A} chars)"
echo "Tenant B JWT acquired (${#TOKEN_B} chars)"

echo "=== 3. Fetch Tenant B First Order ID ==="
ORDER_B_ID=$(curl -sS "$BASE_URL/orders-fast?limit=1" \
  -H "Authorization: Bearer $TOKEN_B" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.parse(d).orders[0].id))")
echo "Tenant B Order ID: $ORDER_B_ID"

echo "=== 4. Tenant Isolation Proof (Tenant A requesting Tenant B Order -> Expect 404) ==="
curl -i -sS "$BASE_URL/api/v1/orders/$ORDER_B_ID" \
  -H "Authorization: Bearer $TOKEN_A" | head -n 12
echo ""

echo "=== 5. Header Spoofing Proof (Tenant A JWT + x-tenant-id: tenant-b -> Expect 403) ==="
curl -i -sS "$BASE_URL/api/v1/orders" \
  -H "Authorization: Bearer $TOKEN_A" \
  -H "x-tenant-id: tenant-b" | head -n 12
echo ""

echo "=== 6. Create Async Order (202 Accepted -> Kafka topic tenant.orders) ==="
PROD_A_ID=$(curl -sS "$BASE_URL/api/v1/products" \
  -H "Authorization: Bearer $TOKEN_A" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>console.log(JSON.parse(d).products[0].id))")

curl -i -sS -X POST "$BASE_URL/api/v1/orders" \
  -H "Authorization: Bearer $TOKEN_A" \
  -H "Content-Type: application/json" \
  -d "{\"customerName\":\"Curl Verification Buyer\",\"items\":[{\"productId\":$PROD_A_ID,\"quantity\":1}]}"
echo ""

echo "=== 7. Performance Endpoints (/orders-slow vs /orders-fast) ==="
echo "--- /orders-slow ---"
curl -sS "$BASE_URL/orders-slow?limit=50" -H "x-tenant-id: tenant-a" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{const j=JSON.parse(d);console.log({strategy:j.strategy,count:j.count,queryCount:j.queryCount,durationMs:j.durationMs})})"
echo "--- /orders-fast ---"
curl -sS "$BASE_URL/orders-fast?limit=50" -H "x-tenant-id: tenant-a" | node -e "let d='';process.stdin.on('data',c=>d+=c);process.stdin.on('end',()=>{const j=JSON.parse(d);console.log({strategy:j.strategy,count:j.count,queryCount:j.queryCount,durationMs:j.durationMs})})"

echo "=== 8. Serverless Invoice Cold vs Warm Check ==="
curl -sS "$BASE_URL/api/invoice?tenantId=tenant-a&mode=email"
echo ""
curl -sS "$BASE_URL/api/invoice?tenantId=tenant-a&mode=email"
echo ""
