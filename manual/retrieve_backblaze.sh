#!/usr/bin/env bash

set -euo pipefail

# API base URL for manual download testing.
BASE_URL="${BASE_URL:-http://localhost:8787}"
# Bearer token of the file owner; private downloads require the owner token.
TOKEN="${TOKEN:-dev-token-user-1-change-me}"
# Set RESPONSE_MODE=attachment to save to a file. Defaults to inline streaming.
RESPONSE_MODE="${RESPONSE_MODE:-}"
# Optional first CLI argument: directory where the downloaded file will be saved when RESPONSE_MODE=attachment.
TARGET_DIR="${1:-.}"
# Required file id to download.
FILE_ID="${FILE_ID:-}"

extract_metadata_name() {
  local metadata_json
  metadata_json="$(curl -sS \
    -H "Authorization: Bearer ${TOKEN}" \
    "${BASE_URL}/files/${FILE_ID}" || true)"

  if command -v jq >/dev/null 2>&1; then
    printf '%s' "$metadata_json" | jq -r '.data.name // empty' 2>/dev/null || true
  else
    printf '%s' "$metadata_json" | sed -n 's/.*"name":[[:space:]]*"\([^"]*\)".*/\1/p' | head -1
  fi
}

[ -n "${FILE_ID}" ] || {
  echo "Missing FILE_ID. Set FILE_ID=..." >&2
  exit 1
}

RESPONSE_MODE="${RESPONSE_MODE:-inline}"

case "${RESPONSE_MODE}" in
  attachment|download)
    FILE_URL="${BASE_URL}/files/${FILE_ID}/download"
    RESPONSE_MODE="attachment"
    ;;
  inline|content)
    FILE_URL="${BASE_URL}/files/${FILE_ID}/content"
    RESPONSE_MODE="inline"
    ;;
  *)
    echo "Invalid RESPONSE_MODE: ${RESPONSE_MODE}. Use inline/content or attachment/download." >&2
    exit 1
    ;;
esac

if [ "${RESPONSE_MODE}" = "attachment" ]; then
  mkdir -p "${TARGET_DIR}"
  ABS_TARGET_DIR="$(cd "${TARGET_DIR}" && pwd)"
  FILE_NAME="${FILE_NAME:-}"

  if [ -z "${FILE_NAME}" ]; then
    FILE_NAME="$(extract_metadata_name)"
  fi

  FILE_NAME="${FILE_NAME:-${FILE_ID}.bin}"
  OUT_FILE="${ABS_TARGET_DIR}/${FILE_NAME}"
  TMP_OUT_FILE="$(mktemp /tmp/backblaze_dl_XXXXXX.tmp)"

  cleanup() {
    rm -f "$TMP_OUT_FILE"
  }
  trap cleanup EXIT

  echo "Downloading ${FILE_ID} as attachment..."

  STATUS_CODE=$(curl -sS \
    -o "$TMP_OUT_FILE" \
    -w '%{http_code}' \
    -H "Authorization: Bearer ${TOKEN}" \
    "${FILE_URL}")

  if [[ "$STATUS_CODE" =~ ^20[0-6]$ ]]; then
    mv -f "$TMP_OUT_FILE" "$OUT_FILE"
    echo "Saved to: ${OUT_FILE}"
  else
    cat "$TMP_OUT_FILE" >&2
    echo "Download failed (HTTP ${STATUS_CODE})" >&2
    exit 1
  fi
else
  echo "Downloading ${FILE_ID} inline..."
  curl -sS \
    -H "Authorization: Bearer ${TOKEN}" \
    "${FILE_URL}"
  echo
fi
