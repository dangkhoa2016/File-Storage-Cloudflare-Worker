#!/usr/bin/env bash

set -euo pipefail

BASE_URL="${BASE_URL:-http://localhost:8787}"
TOKEN="${TOKEN:-dev-token-user-1-change-me}"


# Optional access level for the uploaded file.
ACCESS_LEVEL="${ACCESS_LEVEL:-private}"
S3_ACCESS_KEY_ID="${S3_ACCESS_KEY_ID:-replace-with-s3-access-key-id}"
S3_SECRET_ACCESS_KEY="${S3_SECRET_ACCESS_KEY:-replace-with-s3-secret-access-key}"
S3_REGION="${S3_REGION:-us-east-1}"
S3_BUCKET_NAME="${S3_BUCKET_NAME:-replace-with-s3-bucket-name}"
S3_ENDPOINT_URL="${S3_ENDPOINT_URL:-}"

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
	FILE_PATH="$(mktemp /tmp/s3_manual_upload_XXXXXX.txt)"
	printf 'Manual S3 upload test at %s\n' "$(date)" > "$FILE_PATH"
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

echo "Testing manual upload with S3 storage type..."
echo "BASE_URL=${BASE_URL}"
echo "ACCESS_LEVEL=${ACCESS_LEVEL}"
echo "FILE_PATH=${FILE_PATH}"
echo "FILE_NAME=${FILE_NAME}"
echo "CONTENT_TYPE=${CONTENT_TYPE}"
echo "S3_REGION=${S3_REGION}"
echo "S3_BUCKET_NAME=${S3_BUCKET_NAME}"
echo "S3_ENDPOINT_URL=${S3_ENDPOINT_URL:-<default AWS endpoint>}"

CURL_ARGS=(
	-s
	-X POST "${BASE_URL}/files?access_level=${ACCESS_LEVEL}"
	-H "Authorization: Bearer ${TOKEN}"
	-F "file=@${FILE_PATH};filename=${FILE_NAME};type=${CONTENT_TYPE}"
	-F "storage_type=s3"
	-F "s3_access_key_id=${S3_ACCESS_KEY_ID}"
	-F "s3_secret_access_key=${S3_SECRET_ACCESS_KEY}"
	-F "s3_region=${S3_REGION}"
	-F "s3_bucket_name=${S3_BUCKET_NAME}"
)

if [ -n "${S3_ENDPOINT_URL}" ]; then
	CURL_ARGS+=( -F "s3_endpoint_url=${S3_ENDPOINT_URL}" )
fi

curl "${CURL_ARGS[@]}"
echo


# output like this
# {
#   "data": {
#     "id": "a5fb6e36-xxxx-xxxx-xxxx-fe0a2f0f2237",
#     "name": "s3_manual_upload_9wW4j7.txt",
#     "size": 58,
#     "mime_type": "text/plain",
#     "extension": "txt",
#     "status": "ready",
#     "storage_type": "s3",
#     "access_level": "private",
#     "owner_id": 1,
#     "checksum": null,
#     "external_id": "my-s3-bucket/files/a5fb6e36-xxxx-xxxx-xxxx-fe0a2f0f2237",
#     "created_at": "2026-04-28 02:23:09",
#     "updated_at": "2026-04-28 02:23:09",
#     "deleted_at": null
#   }
# }
