# File Storage Cloudflare Worker

Cloudflare Worker file gateway with pluggable storage adapters.

## Implemented storage types

- `r2`
- `s3`
- `wasabi`
- `tebi`
- `filebase`
- `backblaze`
- `d1`
- `kv`

## S3-compatible providers

The Worker now uses a reusable base class for AWS SigV4-compatible object stores in [src/services/storage/s3_compatible.js](src/services/storage/s3_compatible.js). These storage types all share the same behavior:

- path-style requests
- optional per-user credential persistence
- optional custom `endpoint_url`
- upload, download, range download, and delete

### Important: use the S3 API endpoint, not the dashboard URL

Dashboard URLs like `https://console.wasabisys.com/`, `https://client.tebi.io/`, or `https://console.filebase.com/` are for account management. For the storage API, use the provider's S3-compatible endpoint instead.

Default API endpoints used by the presets:

- `s3`: `https://s3.<region>.amazonaws.com`
- `wasabi`: `https://s3.<region>.wasabisys.com`
- `tebi`: `https://s3.tebi.io`
- `filebase`: `https://s3.filebase.com`

You can override any of these with `*_ENDPOINT_URL` or the matching request field/header.

## Provider configuration

Each S3-compatible provider supports the same config keys:

- `access_key_id`
- `secret_access_key`
- `region`
- `bucket_name`
- `endpoint_url` (optional when the preset already has a default endpoint)

### Environment variables

AWS S3:

- `S3_ACCESS_KEY_ID`
- `S3_SECRET_ACCESS_KEY`
- `S3_REGION`
- `S3_BUCKET_NAME`
- `S3_ENDPOINT_URL`

Wasabi:

- `WASABI_ACCESS_KEY_ID`
- `WASABI_SECRET_ACCESS_KEY`
- `WASABI_REGION`
- `WASABI_BUCKET_NAME`
- `WASABI_ENDPOINT_URL`

Tebi:

- `TEBI_ACCESS_KEY_ID`
- `TEBI_SECRET_ACCESS_KEY`
- `TEBI_REGION`
- `TEBI_BUCKET_NAME`
- `TEBI_ENDPOINT_URL`

Filebase:

- `FILEBASE_ACCESS_KEY_ID`
- `FILEBASE_SECRET_ACCESS_KEY`
- `FILEBASE_REGION`
- `FILEBASE_BUCKET_NAME`
- `FILEBASE_ENDPOINT_URL`

### Multipart form fields

AWS S3:

- `s3_access_key_id`
- `s3_secret_access_key`
- `s3_region`
- `s3_bucket_name`
- `s3_endpoint_url`

Wasabi:

- `wasabi_access_key_id`
- `wasabi_secret_access_key`
- `wasabi_region`
- `wasabi_bucket_name`
- `wasabi_endpoint_url`

Tebi:

- `tebi_access_key_id`
- `tebi_secret_access_key`
- `tebi_region`
- `tebi_bucket_name`
- `tebi_endpoint_url`

Filebase:

- `filebase_access_key_id`
- `filebase_secret_access_key`
- `filebase_region`
- `filebase_bucket_name`
- `filebase_endpoint_url`

### HTTP headers

AWS S3:

- `x-s3-access-key-id`
- `x-s3-secret-access-key`
- `x-s3-region`
- `x-s3-bucket-name`
- `x-s3-endpoint-url`

Wasabi:

- `x-wasabi-access-key-id`
- `x-wasabi-secret-access-key`
- `x-wasabi-region`
- `x-wasabi-bucket-name`
- `x-wasabi-endpoint-url`

Tebi:

- `x-tebi-access-key-id`
- `x-tebi-secret-access-key`
- `x-tebi-region`
- `x-tebi-bucket-name`
- `x-tebi-endpoint-url`

Filebase:

- `x-filebase-access-key-id`
- `x-filebase-secret-access-key`
- `x-filebase-region`
- `x-filebase-bucket-name`
- `x-filebase-endpoint-url`

## Examples

### Upload to Wasabi with request headers

```bash
curl -X POST "http://localhost:8787/files?storage_type=wasabi" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: text/plain" \
  -H "x-filename: hello.txt" \
  -H "x-wasabi-access-key-id: YOUR_KEY" \
  -H "x-wasabi-secret-access-key: YOUR_SECRET" \
  -H "x-wasabi-region: us-east-1" \
  -H "x-wasabi-bucket-name: your-bucket" \
  --data-binary "hello wasabi"
```

### Upload to Tebi with a custom endpoint override

```bash
curl -X POST "http://localhost:8787/files?storage_type=tebi" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: text/plain" \
  -H "x-filename: hello.txt" \
  -H "x-tebi-access-key-id: YOUR_KEY" \
  -H "x-tebi-secret-access-key: YOUR_SECRET" \
  -H "x-tebi-region: global" \
  -H "x-tebi-bucket-name: your-bucket" \
  -H "x-tebi-endpoint-url: https://s3.tebi.io" \
  --data-binary "hello tebi"
```

### Upload to Filebase with multipart form fields

```bash
curl -X POST "http://localhost:8787/files" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -F "storage_type=filebase" \
  -F "file=@./hello.txt;type=text/plain" \
  -F "filebase_access_key_id=YOUR_KEY" \
  -F "filebase_secret_access_key=YOUR_SECRET" \
  -F "filebase_region=us-east-1" \
  -F "filebase_bucket_name=your-bucket"
```

## Extending to another S3-compatible provider

Create a thin preset next to [src/services/storage/s3.js](src/services/storage/s3.js):

```js
import { S3CompatibleStorageAdapter } from './s3_compatible.js';

class ExampleAdapter extends S3CompatibleStorageAdapter {
  constructor() {
    super({
      name: 'example',
      env_prefix: 'EXAMPLE',
      request_prefix: 'example',
      header_prefix: 'x-example',
      default_endpoint_url: 'https://s3.example.com',
    });
  }
}

export default new ExampleAdapter();
```

Then register it in [src/services/storage/registry.js](src/services/storage/registry.js) and add the storage type to `IMPLEMENTED`.