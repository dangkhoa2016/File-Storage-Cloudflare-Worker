#!/usr/bin/env bash

set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8787}"
TOKEN="${TOKEN:-dev-token-user-1-change-me}"

# Optional access level for the uploaded file.
ACCESS_LEVEL="${ACCESS_LEVEL:-private}"
WASABI_ACCESS_KEY_ID="${WASABI_ACCESS_KEY_ID:-replace-with-wasabi-access-key-id}"
WASABI_SECRET_ACCESS_KEY="${WASABI_SECRET_ACCESS_KEY:-replace-with-wasabi-secret-access-key}"
WASABI_REGION="${WASABI_REGION:-ap-southeast-1}"
WASABI_BUCKET_NAME="${WASABI_BUCKET_NAME:-my-wasabi-test-bucket}"
WASABI_ENDPOINT_URL="${WASABI_ENDPOINT_URL:-}"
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
	FILE_PATH="$(mktemp /tmp/wasabi_manual_upload_XXXXXX.txt)"
	printf 'Manual Wasabi upload test at %s\n' "$(date)" > "$FILE_PATH"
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

echo "Testing manual upload with Wasabi storage type..."
echo "BASE_URL=${BASE_URL}"
echo "ACCESS_LEVEL=${ACCESS_LEVEL}"
echo "FILE_PATH=${FILE_PATH}"
echo "FILE_NAME=${FILE_NAME}"
echo "CONTENT_TYPE=${CONTENT_TYPE}"
echo "WASABI_REGION=${WASABI_REGION}"
echo "WASABI_BUCKET_NAME=${WASABI_BUCKET_NAME}"
echo "WASABI_ENDPOINT_URL=${WASABI_ENDPOINT_URL:-<default Wasabi endpoint>}"

CURL_ARGS=(
	-s
	-X POST "${BASE_URL}/files?access_level=${ACCESS_LEVEL}"
	-H "Authorization: Bearer ${TOKEN}"
	-F "file=@${FILE_PATH};filename=${FILE_NAME};type=${CONTENT_TYPE}"
	-F "storage_type=wasabi"
	-F "wasabi_access_key_id=${WASABI_ACCESS_KEY_ID}"
	-F "wasabi_secret_access_key=${WASABI_SECRET_ACCESS_KEY}"
	-F "wasabi_region=${WASABI_REGION}"
	-F "wasabi_bucket_name=${WASABI_BUCKET_NAME}"
)

if [ -n "${WASABI_ENDPOINT_URL}" ]; then
	CURL_ARGS+=( -F "wasabi_endpoint_url=${WASABI_ENDPOINT_URL}" )
fi

curl "${CURL_ARGS[@]}"
echo


# output like this
# {
#   "data": {
#     "id": "a5fb6e36-xxxx-xxxx-xxxx-fe0a2f0f2237",
#     "name": "wasabi_manual_upload_9wW4j7.txt",
#     "size": 58,
#     "mime_type": "text/plain",
#     "extension": "txt",
#     "status": "ready",
#     "storage_type": "wasabi",
#     "access_level": "private",
#     "owner_id": 1,
#     "checksum": null,
#     "external_id": "fsad/files/a5fb6e36-xxxx-xxxx-xxxx-fe0a2f0f2237",
#     "created_at": "2026-04-28 02:23:09",
#     "updated_at": "2026-04-28 02:23:09",
#     "deleted_at": null
#   }
# }
