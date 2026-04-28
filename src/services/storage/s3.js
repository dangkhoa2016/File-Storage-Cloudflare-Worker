// AWS preset for the reusable S3-compatible storage base class.

import { S3CompatibleStorageAdapter } from './s3_compatible.js';

class S3Adapter extends S3CompatibleStorageAdapter {
  constructor() {
    super({
      name: 's3',
      env_prefix: 'S3',
      request_prefix: 's3',
      header_prefix: 'x-s3',
      default_endpoint_url: (region) => `https://s3.${region}.amazonaws.com`,
    });
  }
}

export { S3Adapter };
export default new S3Adapter();
