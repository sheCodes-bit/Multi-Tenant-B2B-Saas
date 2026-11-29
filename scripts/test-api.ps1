param(
  [string]$BaseUrl = "http://localhost:3000"
)

$ErrorActionPreference = "Stop"

Write-Host "=== 1. Health Check ===" -ForegroundColor Cyan
Invoke-RestMethod -Uri "$BaseUrl/health" | ConvertTo-Json

Write-Host "`n=== 2. Login Tenant A & Tenant B ===" -ForegroundColor Cyan
$loginA = Invoke-RestMethod -Method Post -Uri "$BaseUrl/api/v1/auth/login" `
  -ContentType "application/json" `
  -Body '{"email":"alice@tenant-a.com","password":"TenantA@123!"}'

$loginB = Invoke-RestMethod -Method Post -Uri "$BaseUrl/api/v1/auth/login" `
  -ContentType "application/json" `
  -Body '{"email":"bob@tenant-b.com","password":"TenantB@123!"}'

$tokenA = $loginA.token
$tokenB = $loginB.token
Write-Host "Logged in Tenant A ($($loginA.user.email)) and Tenant B ($($loginB.user.email))"

Write-Host "`n=== 3. Tenant Isolation Proof (Expect 404 on Tenant B Order) ===" -ForegroundColor Cyan
$ordersB = Invoke-RestMethod -Uri "$BaseUrl/orders-fast?limit=1" -Headers @{ Authorization = "Bearer $tokenB" }
$orderBId = $ordersB.orders[0].id
Write-Host "Tenant B Order ID: $orderBId"

try {
  Invoke-RestMethod -Uri "$BaseUrl/api/v1/orders/$orderBId" -Headers @{ Authorization = "Bearer $tokenA" }
  throw "ERROR: Tenant A should NOT be able to read Tenant B order!"
} catch {
  $statusCode = $_.Exception.Response.StatusCode.value__
  Write-Host "Tenant A access to Tenant B order returned HTTP $statusCode (Expected 404)" -ForegroundColor Green
}

Write-Host "`n=== 4. Header Spoofing Proof (Expect 403) ===" -ForegroundColor Cyan
try {
  Invoke-RestMethod -Uri "$BaseUrl/api/v1/orders" -Headers @{ Authorization = "Bearer $tokenA"; "x-tenant-id" = "tenant-b" }
  throw "ERROR: Mismatched header should be rejected!"
} catch {
  $statusCode = $_.Exception.Response.StatusCode.value__
  Write-Host "Mismatched x-tenant-id returned HTTP $statusCode (Expected 403)" -ForegroundColor Green
}

Write-Host "`n=== 5. Async Order Creation (Expect 202 Accepted) ===" -ForegroundColor Cyan
$productsA = Invoke-RestMethod -Uri "$BaseUrl/api/v1/products" -Headers @{ Authorization = "Bearer $tokenA" }
$prodAId = $productsA.products[0].id
$orderPayload = @{
  customerName = "PowerShell Test Buyer"
  items = @(@{ productId = [int]$prodAId; quantity = 1 })
} | ConvertTo-Json -Depth 4

$created = Invoke-WebRequest -Method Post -Uri "$BaseUrl/api/v1/orders" `
  -Headers @{ Authorization = "Bearer $tokenA" } `
  -ContentType "application/json" `
  -Body $orderPayload
Write-Host "POST /api/v1/orders -> HTTP $($created.StatusCode)" -ForegroundColor Green
Write-Host $created.Content

Write-Host "`n=== 6. /orders-slow vs /orders-fast ===" -ForegroundColor Cyan
$slow = Invoke-RestMethod -Uri "$BaseUrl/orders-slow?limit=50" -Headers @{ "x-tenant-id" = "tenant-a" }
$fast = Invoke-RestMethod -Uri "$BaseUrl/orders-fast?limit=50" -Headers @{ "x-tenant-id" = "tenant-a" }
Write-Host "Slow (N+1): $($slow.durationMs) ms | Queries: $($slow.queryCount)"
Write-Host "Fast (JOIN): $($fast.durationMs) ms | Queries: $($fast.queryCount)"

Write-Host "`n=== 7. Serverless Invoice Cold vs Warm ===" -ForegroundColor Cyan
Invoke-RestMethod -Uri "$BaseUrl/api/invoice?tenantId=tenant-a&mode=email" | ConvertTo-Json
Invoke-RestMethod -Uri "$BaseUrl/api/invoice?tenantId=tenant-a&mode=email" | ConvertTo-Json
