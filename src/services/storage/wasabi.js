import { S3CompatibleStorageAdapter } from './s3_compatible.js';

class WasabiAdapter extends S3CompatibleStorageAdapter {
  constructor() {
    super({
      name: 'wasabi',
      env_prefix: 'WASABI',
      request_prefix: 'wasabi',
      header_prefix: 'x-wasabi',
      default_endpoint_url: (region) => `https://s3.${region}.wasabisys.com`,
    });
  }
}

export { WasabiAdapter };
export default new WasabiAdapter();
