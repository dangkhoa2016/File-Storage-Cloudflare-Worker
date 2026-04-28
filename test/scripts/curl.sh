#!/usr/bin/env bash
# run_all.sh — Run the full test suite in order.
# Sub-scripts use R2 by default. Credential-based providers are skipped if credentials are placeholders.
#
# Usage:
#   bash manual/curl.sh
#   # Or with real credentials:
#   TOKEN=abc S3_ACCESS_KEY_ID=AKIA... WASABI_ACCESS_KEY_ID=... bash manual/curl.sh
set -euo pipefail

DIR="$(dirname "$0")"

run() {
  local script="$1"
  echo -e "\n\033[1;35m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\033[0m"
  echo -e "\033[1;35m  → $script\033[0m"
  echo -e "\033[1;35m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\033[0m"
  bash "${DIR}/${script}"
}

run health.sh
run auth.sh
run r2.sh
run d1.sh
run kv.sh

# S3-compatible providers and Backblaze only run if real credential values are provided.
if [[ "${S3_ACCESS_KEY_ID:-AKIAIOSFODNN7EXAMPLE}" != "AKIAIOSFODNN7EXAMPLE" ]]; then
  run s3.sh
else
  echo -e "\n\033[1;33m# Skipping s3.sh — set a real S3_ACCESS_KEY_ID to run.\033[0m"
fi

if [[ "${TEBI_ACCESS_KEY_ID:-replace-with-tebi-access-key-id}" != "replace-with-tebi-access-key-id" ]]; then
  run tebi.sh
else
  echo -e "\033[1;33m# Skipping tebi.sh — set a real TEBI_ACCESS_KEY_ID to run.\033[0m"
fi

if [[ "${WASABI_ACCESS_KEY_ID:-replace-with-wasabi-access-key-id}" != "replace-with-wasabi-access-key-id" ]]; then
  run wasabi.sh
else
  echo -e "\033[1;33m# Skipping wasabi.sh — set a real WASABI_ACCESS_KEY_ID to run.\033[0m"
fi

if [[ "${B2_APP_KEY_ID:-000yourKeyId00000000000001}" != "000yourKeyId00000000000001" ]]; then
  run backblaze.sh
else
  echo -e "\033[1;33m# Skipping backblaze.sh — set a real B2_APP_KEY_ID to run.\033[0m"
fi

echo -e "\n\033[0;32m✓ All scripts completed.\033[0m\n"
