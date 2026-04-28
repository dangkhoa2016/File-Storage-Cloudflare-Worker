#!/usr/bin/env bash
# health.sh — Check server is running and basic routes.
# Usage: bash manual/health.sh
set -euo pipefail
source "$(dirname "$0")/common.sh"

echo -e "${CYAN}▶ Health & Routing Tests${NC}"

# ─────────────────────────────────────────────────────────────────────────────
# 1. GET /health (expect 200 + {"status":"ok"})
# ─────────────────────────────────────────────────────────────────────────────
header "1. GET /health (expect 200)"

curl -s -w "\nHTTP %{http_code}\n" "${BASE_URL}/health"

# ─────────────────────────────────────────────────────────────────────────────
# 2. Route not found (expect 404)
# ─────────────────────────────────────────────────────────────────────────────
header "2. GET /not-a-route (expect 404)"

curl -s -w "\nHTTP %{http_code}\n" "${BASE_URL}/not-a-route"

# ─────────────────────────────────────────────────────────────────────────────
# 3. Invalid HTTP method (expect 404 or 405)
# ─────────────────────────────────────────────────────────────────────────────
header "3. DELETE /health (expect 404 / 405)"

curl -s -w "\nHTTP %{http_code}\n" \
  -X DELETE "${BASE_URL}/health"

# ─────────────────────────────────────────────────────────────────────────────
# 4. Security headers — verify security headers are present in response
# ─────────────────────────────────────────────────────────────────────────────
header "4. Security headers (X-Content-Type-Options, X-Frame-Options...)"

curl -s -I "${BASE_URL}/health" | grep -iE \
  "x-content-type-options|x-frame-options|strict-transport-security|referrer-policy"

# ─────────────────────────────────────────────────────────────────────────────
# 5. X-Request-Id header — each request has a unique ID
# ─────────────────────────────────────────────────────────────────────────────
header "5. X-Request-Id header"

curl -s -I "${BASE_URL}/health" | grep -i "x-request-id"

# ─────────────────────────────────────────────────────────────────────────────
# 6. CORS preflight (OPTIONS)
# ─────────────────────────────────────────────────────────────────────────────
header "6. CORS preflight — OPTIONS /files (expect 204)"

curl -s -w "\nHTTP %{http_code}\n" \
  -X OPTIONS "${BASE_URL}/files" \
  -H "Origin: http://localhost:3000" \
  -H "Access-Control-Request-Method: POST" \
  -H "Access-Control-Request-Headers: Content-Type, Authorization"

echo -e "\n${GREEN}✓ health.sh done.${NC}\n"
