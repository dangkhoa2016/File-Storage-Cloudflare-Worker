import { S3CompatibleStorageAdapter } from './s3_compatible.js';

class TebiAdapter extends S3CompatibleStorageAdapter {
  constructor() {
    super({
      name: 'tebi',
      env_prefix: 'TEBI',
      request_prefix: 'tebi',
      header_prefix: 'x-tebi',
      default_endpoint_url: 'https://s3.tebi.io',
    });
  }
}

export { TebiAdapter };
export default new TebiAdapter();
