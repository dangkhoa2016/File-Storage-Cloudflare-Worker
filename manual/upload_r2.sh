#!/usr/bin/env bash

set -euo pipefail

# API base URL for manual upload testing.
BASE_URL="${BASE_URL:-http://localhost:8787}"
# Bearer token of the file owner.
TOKEN="${TOKEN:-dev-token-user-1-change-me}"
# Optional access level for the uploaded file.
ACCESS_LEVEL="${ACCESS_LEVEL:-private}"
# Optional explicit input path. First CLI arg overrides this.
FILE_PATH="${FILE_PATH:-}"
# Optional metadata filename override. Defaults to the uploaded file basename.
FILE_NAME="${FILE_NAME:-}"
# Optional content type override.
CONTENT_TYPE="${CONTENT_TYPE:-}"

if [ $# -gt 0 ]; then
	FILE_PATH="$1"
fi

CREATED_TEMP_FILE=false
if [ -z "${FILE_PATH}" ]; then
	FILE_PATH="$(mktemp /tmp/r2_manual_upload_XXXXXX.txt)"
	printf 'Manual R2 upload test at %s\n' "$(date)" > "$FILE_PATH"
	CREATED_TEMP_FILE=true
fi

[ -f "${FILE_PATH}" ] || {
	echo "Missing FILE_PATH: ${FILE_PATH}" >&2
	exit 1
}

if [ -z "${FILE_NAME}" ]; then
	FILE_NAME="$(basename "$FILE_PATH")"
fi

if [ -z "${CONTENT_TYPE}" ]; then
	if [ "$CREATED_TEMP_FILE" = true ]; then
		CONTENT_TYPE='text/plain'
	else
		CONTENT_TYPE='application/octet-stream'
	fi
fi

cleanup() {
	if [ "$CREATED_TEMP_FILE" = true ]; then
		rm -f "$FILE_PATH"
	fi
}
trap cleanup EXIT

echo "Uploading to R2..."
echo "BASE_URL=${BASE_URL}"
echo "ACCESS_LEVEL=${ACCESS_LEVEL}"
echo "FILE_PATH=${FILE_PATH}"
echo "FILE_NAME=${FILE_NAME}"
echo "CONTENT_TYPE=${CONTENT_TYPE}"

curl -s \
	-X POST "${BASE_URL}/files?access_level=${ACCESS_LEVEL}" \
	-H "Authorization: Bearer ${TOKEN}" \
	-F "file=@${FILE_PATH};filename=${FILE_NAME};type=${CONTENT_TYPE}" \
	-F "storage_type=r2"

echo
