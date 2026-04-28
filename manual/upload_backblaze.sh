#!/usr/bin/env bash

set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8787}"
TOKEN="${TOKEN:-dev-token-user-1-change-me}"

# Optional access level for the uploaded file.
ACCESS_LEVEL="${ACCESS_LEVEL:-private}"
# Support both adapter-style and test-script-style env var names.
B2_APPLICATION_KEY_ID="${B2_APPLICATION_KEY_ID:-${B2_APP_KEY_ID:-replace-with-b2-application-key-id}}"
B2_APPLICATION_KEY="${B2_APPLICATION_KEY:-${B2_APP_KEY:-replace-with-b2-application-key}}"
B2_BUCKET_ID="${B2_BUCKET_ID:-replace-with-b2-bucket-id}"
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
	FILE_PATH="$(mktemp /tmp/backblaze_manual_upload_XXXXXX.txt)"
	printf 'Manual Backblaze upload test at %s\n' "$(date)" > "$FILE_PATH"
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

echo "Testing manual upload with Backblaze storage type..."
echo "BASE_URL=${BASE_URL}"
echo "ACCESS_LEVEL=${ACCESS_LEVEL}"
echo "FILE_PATH=${FILE_PATH}"
echo "FILE_NAME=${FILE_NAME}"
echo "CONTENT_TYPE=${CONTENT_TYPE}"
echo "B2_APPLICATION_KEY_ID=${B2_APPLICATION_KEY_ID}"
echo "B2_BUCKET_ID=${B2_BUCKET_ID}"

CURL_ARGS=(
	-s
	-X POST "${BASE_URL}/files?access_level=${ACCESS_LEVEL}"
	-H "Authorization: Bearer ${TOKEN}"
	-F "file=@${FILE_PATH};filename=${FILE_NAME};type=${CONTENT_TYPE}"
	-F "storage_type=backblaze"
	-F "b2_application_key_id=${B2_APPLICATION_KEY_ID}"
	-F "b2_application_key=${B2_APPLICATION_KEY}"
	-F "b2_bucket_id=${B2_BUCKET_ID}"
)

curl "${CURL_ARGS[@]}"
echo


# output like this
# {
#   "data": {
#     "id": "a5fb6e36-xxxx-xxxx-xxxx-fe0a2f0f2237",
#     "name": "backblaze_manual_upload_9wW4j7.txt",
#     "size": 61,
#     "mime_type": "text/plain",
#     "extension": "txt",
#     "status": "ready",
#     "storage_type": "backblaze",
#     "access_level": "private",
#     "owner_id": 1,
#     "checksum": null,
#     "external_id": "4_zBucketFileIdHere:files/a5fb6e36-xxxx-xxxx-xxxx-fe0a2f0f2237",
#     "created_at": "2026-04-28 03:10:00",
#     "updated_at": "2026-04-28 03:10:00",
#     "deleted_at": null
#   }
# }
