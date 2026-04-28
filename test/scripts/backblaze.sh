#!/usr/bin/env bash
# backblaze.sh — Test upload / download / delete with Backblaze B2 adapter.
# Usage: bash test/scripts/backblaze.sh
# Override credentials:
#   B2_APP_KEY_ID=... B2_APP_KEY=... B2_BUCKET_ID=... bash test/scripts/backblaze.sh
set -euo pipefail
source "$(dirname "$0")/common.sh"

mask_value() {
	local value="$1"

	if [ -z "$value" ]; then
		printf '<empty>'
		return
	fi

	if [ "${#value}" -le 8 ]; then
		printf '%s' "$value"
		return
	fi

	printf '%s...%s' "${value:0:4}" "${value: -4}"
}

ensure_backblaze_credentials() {
	local missing=0

	if [ "${B2_APP_KEY_ID}" = "000yourKeyId00000000000001" ]; then
		fail "B2_APP_KEY_ID is still the placeholder value."
		missing=1
	fi

	if [ "${B2_APP_KEY}" = "K000yourApplicationKey00000000000000" ]; then
		fail "B2_APP_KEY is still the placeholder value."
		missing=1
	fi

	if [ "${B2_BUCKET_ID}" = "e73ede9969c84cb682f906" ]; then
		fail "B2_BUCKET_ID is still the placeholder value."
		missing=1
	fi

	if [ "$missing" -eq 1 ]; then
		note "Provide real Backblaze credentials via environment variables before running this script."
		note "Example: B2_APP_KEY_ID=... B2_APP_KEY=... B2_BUCKET_ID=... bash test/scripts/backblaze.sh"
		exit 1
	fi
}

ensure_backblaze_credentials

echo -e "${CYAN}▶ Backblaze Adapter Tests${NC}"
note "Current credentials:"
note "  B2_APP_KEY_ID = $(mask_value "${B2_APP_KEY_ID}")"
note "  B2_BUCKET_ID  = ${B2_BUCKET_ID}"
note "  (override via environment variables before running the script)"

# ─────────────────────────────────────────────────────────────────────────────
# 1. Upload — multipart/form-data, credentials via form fields
# ─────────────────────────────────────────────────────────────────────────────
header "1. Upload (Backblaze) — multipart + form-field credentials"

TMP=$(mktemp /tmp/backblaze_multipart_XXXXXX.txt)
echo "Backblaze multipart upload test at $(date)" > "$TMP"

RESP=$(curl -s \
	-X POST "${BASE_URL}/files?access_level=private" \
	-H "Authorization: Bearer ${TOKEN}" \
	-F "file=@${TMP};type=text/plain" \
	-F "storage_type=backblaze" \
	-F "b2_application_key_id=${B2_APP_KEY_ID}" \
	-F "b2_application_key=${B2_APP_KEY}" \
	-F "b2_bucket_id=${B2_BUCKET_ID}")
echo "$RESP"

FILE_ID=$(extract_id "$RESP")
ok "FILE_ID: ${FILE_ID}"
rm -f "$TMP"

# ─────────────────────────────────────────────────────────────────────────────
# 2. Upload — octet-stream, credentials via x-b2-* headers
# ─────────────────────────────────────────────────────────────────────────────
header "2. Upload (Backblaze) — octet-stream + header credentials"

TMP2=$(mktemp /tmp/backblaze_octet_XXXXXX.txt)
echo "Backblaze octet header test at $(date)" > "$TMP2"
SIZE=$(wc -c < "$TMP2" | tr -d ' ')

RESP2=$(curl -s \
	-X POST "${BASE_URL}/files?access_level=private&storage_type=backblaze" \
	-H "Authorization: Bearer ${TOKEN}" \
	-H "Content-Type: text/plain" \
	-H "x-filename: backblaze-header-test.txt" \
	-H "Content-Length: ${SIZE}" \
	-H "x-b2-application-key-id: ${B2_APP_KEY_ID}" \
	-H "x-b2-application-key: ${B2_APP_KEY}" \
	-H "x-b2-bucket-id: ${B2_BUCKET_ID}" \
	--data-binary "@${TMP2}")
echo "$RESP2"

FILE_ID2=$(extract_id "$RESP2")
ok "FILE_ID (octet): ${FILE_ID2}"
rm -f "$TMP2"

# ─────────────────────────────────────────────────────────────────────────────
# 3. Content — full inline stream
# ─────────────────────────────────────────────────────────────────────────────
header "3. Content (Backblaze) — full inline stream"

if [ -z "${FILE_ID:-}" ]; then
	note "Skipping: step 1 did not succeed"
else
	OUT=$(mktemp /tmp/backblaze_download_XXXXXX)
	curl -s -w "\nHTTP %{http_code}\n" \
		-H "Authorization: Bearer ${TOKEN}" \
		-H "x-b2-application-key-id: ${B2_APP_KEY_ID}" \
		-H "x-b2-application-key: ${B2_APP_KEY}" \
		-H "x-b2-bucket-id: ${B2_BUCKET_ID}" \
		-o "$OUT" \
		"${BASE_URL}/files/${FILE_ID}/content"
	echo "Downloaded content:"
	cat "$OUT"
	rm -f "$OUT"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 4. Content — Range header (expect 206)
# ─────────────────────────────────────────────────────────────────────────────
header "4. Content (Backblaze) — Range: bytes=0-9 (expect 206)"

if [ -z "${FILE_ID:-}" ]; then
	note "Skipping: step 1 did not succeed"
else
	curl -s -w "\nHTTP %{http_code}\n" \
		-H "Authorization: Bearer ${TOKEN}" \
		-H "Range: bytes=0-9" \
		-H "x-b2-application-key-id: ${B2_APP_KEY_ID}" \
		-H "x-b2-application-key: ${B2_APP_KEY}" \
		-H "x-b2-bucket-id: ${B2_BUCKET_ID}" \
		"${BASE_URL}/files/${FILE_ID}/content"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 5. Download — /download returns attachment
# ─────────────────────────────────────────────────────────────────────────────
header "5. Download (Backblaze) — /download returns Content-Disposition: attachment"

if [ -z "${FILE_ID:-}" ]; then
	note "Skipping: step 1 did not succeed"
else
	curl -s -I \
		-H "Authorization: Bearer ${TOKEN}" \
		-H "x-b2-application-key-id: ${B2_APP_KEY_ID}" \
		-H "x-b2-application-key: ${B2_APP_KEY}" \
		-H "x-b2-bucket-id: ${B2_BUCKET_ID}" \
		"${BASE_URL}/files/${FILE_ID}/download" \
		| grep -i "content-disposition: attachment;"
fi

# ─────────────────────────────────────────────────────────────────────────────
# 6. Delete
# ─────────────────────────────────────────────────────────────────────────────
header "6. Delete (Backblaze) — DELETE /files/:id"

if [ -z "${FILE_ID:-}" ] && [ -z "${FILE_ID2:-}" ]; then
	note "Skipping: upload steps did not succeed"
else
	if [ -n "${FILE_ID:-}" ]; then
		curl -s -w "\nHTTP %{http_code}\n" \
			-X DELETE \
			-H "Authorization: Bearer ${TOKEN}" \
			-H "x-b2-application-key-id: ${B2_APP_KEY_ID}" \
			-H "x-b2-application-key: ${B2_APP_KEY}" \
			-H "x-b2-bucket-id: ${B2_BUCKET_ID}" \
			"${BASE_URL}/files/${FILE_ID}"
	else
		note "Skipping delete for step 1: upload did not succeed"
	fi

	if [ -n "${FILE_ID2:-}" ] && [ "${FILE_ID2}" != "${FILE_ID:-}" ]; then
		curl -s -w "\nHTTP %{http_code}\n" \
			-X DELETE \
			-H "Authorization: Bearer ${TOKEN}" \
			-H "x-b2-application-key-id: ${B2_APP_KEY_ID}" \
			-H "x-b2-application-key: ${B2_APP_KEY}" \
			-H "x-b2-bucket-id: ${B2_BUCKET_ID}" \
			"${BASE_URL}/files/${FILE_ID2}"
	else
		note "Skipping delete for step 2: upload did not succeed"
	fi
fi

# ─────────────────────────────────────────────────────────────────────────────
# 7. Validation — missing per-request credentials
# ─────────────────────────────────────────────────────────────────────────────
header "7. Validation — missing per-request Backblaze credentials"

note "This may still succeed if the owner already has stored Backblaze config in user_storage_settings."

TMP3=$(mktemp /tmp/backblaze_bad_XXXXXX.txt)
RESP3_BODY=$(mktemp /tmp/backblaze_bad_resp_XXXXXX.json)
echo "bad test" > "$TMP3"

STATUS3=$(curl -s \
	-o "$RESP3_BODY" \
	-w '%{http_code}' \
	-X POST "${BASE_URL}/files?storage_type=backblaze" \
	-H "Authorization: Bearer ${TOKEN}" \
	-F "file=@${TMP3};type=text/plain" \
	-F "b2_application_key_id=${B2_APP_KEY_ID}")

cat "$RESP3_BODY"
echo
echo "HTTP ${STATUS3}"
# Missing application_key and bucket_id.
# Expect 400 only when no stored Backblaze config fallback exists for this owner.

VALIDATION_FILE_ID=$(extract_id "$(cat "$RESP3_BODY")")
if [[ "$STATUS3" =~ ^20[0-6]$ ]] && [ -n "$VALIDATION_FILE_ID" ]; then
	note "Cleaning up validation upload: ${VALIDATION_FILE_ID}"
	curl -s -w "\nHTTP %{http_code}\n" \
		-X DELETE \
		-H "Authorization: Bearer ${TOKEN}" \
		-H "x-b2-application-key-id: ${B2_APP_KEY_ID}" \
		-H "x-b2-application-key: ${B2_APP_KEY}" \
		-H "x-b2-bucket-id: ${B2_BUCKET_ID}" \
		"${BASE_URL}/files/${VALIDATION_FILE_ID}"
fi

rm -f "$TMP3"
rm -f "$RESP3_BODY"

# ─────────────────────────────────────────────────────────────────────────────
# 8. Validation — malformed B2 credentials (expect 400)
# ─────────────────────────────────────────────────────────────────────────────
header "8. Validation — malformed B2 credentials (expect 400)"

TMP4=$(mktemp /tmp/backblaze_bad_fmt_XXXXXX.txt)
echo "format test" > "$TMP4"

curl -s -w "\nHTTP %{http_code}\n" \
	-X POST "${BASE_URL}/files?storage_type=backblaze" \
	-H "Authorization: Bearer ${TOKEN}" \
	-F "file=@${TMP4};type=text/plain" \
	-F "b2_application_key_id=short" \
	-F "b2_application_key=tooshort" \
	-F "b2_bucket_id=bad"

rm -f "$TMP4"

echo -e "\n${GREEN}✓ backblaze.sh done.${NC}\n"
