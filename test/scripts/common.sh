#!/usr/bin/env bash
# common.sh — Shared variables and helper functions for all test scripts.
# Do not run directly. Source from child scripts:
#   source "$(dirname "$0")/common.sh"

# ── Server ────────────────────────────────────────────────────────────────────
BASE_URL="${BASE_URL:-http://localhost:8787}"
TOKEN="${TOKEN:-dev-token-user-1-change-me}"

# ── AWS S3 credentials ────────────────────────────────────────────────────────
S3_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:-AKIAIOSFODNN7EXAMPLE}"
S3_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:-wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY}"
S3_REGION="${S3_REGION:-us-east-1}"
S3_BUCKET_NAME="${S3_BUCKET_NAME:-my-test-bucket}"
S3_ENDPOINT_URL="${S3_ENDPOINT_URL:-}"

# ── Wasabi credentials ───────────────────────────────────────────────────────
WASABI_ACCESS_KEY_ID="${WASABI_ACCESS_KEY_ID:-replace-with-wasabi-access-key-id}"
WASABI_SECRET_ACCESS_KEY="${WASABI_SECRET_ACCESS_KEY:-replace-with-wasabi-secret-access-key}"
WASABI_REGION="${WASABI_REGION:-ap-southeast-1}"
WASABI_BUCKET_NAME="${WASABI_BUCKET_NAME:-my-wasabi-test-bucket}"
WASABI_ENDPOINT_URL="${WASABI_ENDPOINT_URL:-}"

# ── Tebi credentials ─────────────────────────────────────────────────────────
TEBI_ACCESS_KEY_ID="${TEBI_ACCESS_KEY_ID:-replace-with-tebi-access-key-id}"
TEBI_SECRET_ACCESS_KEY="${TEBI_SECRET_ACCESS_KEY:-replace-with-tebi-secret-access-key}"
TEBI_REGION="${TEBI_REGION:-global}"
TEBI_BUCKET_NAME="${TEBI_BUCKET_NAME:-replace-with-tebi-bucket-name}"
TEBI_ENDPOINT_URL="${TEBI_ENDPOINT_URL:-https://s3.tebi.io}"

# ── Backblaze B2 credentials ──────────────────────────────────────────────────
B2_APP_KEY_ID="${B2_APP_KEY_ID:-000yourKeyId00000000000001}"
B2_APP_KEY="${B2_APP_KEY:-K000yourApplicationKey00000000000000}"
B2_BUCKET_ID="${B2_BUCKET_ID:-e73ede9969c84cb682f906}"

# ── Terminal colors ───────────────────────────────────────────────────────────
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
RED='\033[0;31m'
NC='\033[0m'

# ── Helper functions ──────────────────────────────────────────────────────────
header() { echo -e "\n${CYAN}══ $1 ══${NC}"; }
note()   { echo -e "${YELLOW}# $1${NC}"; }
ok()     { echo -e "${GREEN}✓ $1${NC}"; }
fail()   { echo -e "${RED}✗ $1${NC}"; }

# extract_id <json_string>
# Extract file id from JSON response: {"data":{"id":"<uuid>",...}}
extract_id() {
  echo "$1" | grep -o '"id":"[^"]*"' | head -1 | cut -d'"' -f4
}
