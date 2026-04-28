import { S3CompatibleStorageAdapter } from './s3_compatible.js';

class FilebaseAdapter extends S3CompatibleStorageAdapter {
  constructor() {
    super({
      name: 'filebase',
      env_prefix: 'FILEBASE',
      request_prefix: 'filebase',
      header_prefix: 'x-filebase',
      default_endpoint_url: 'https://s3.filebase.com',
    });
  }
}

export { FilebaseAdapter };
export default new FilebaseAdapter();
