import { Global, Module } from '@nestjs/common';
import { STORAGE_PROVIDER } from './storage-provider.interface';
import { LocalFilesystemStorageProvider } from './local-filesystem-storage.provider';

@Global()
@Module({
  providers: [
    { provide: STORAGE_PROVIDER, useClass: LocalFilesystemStorageProvider },
  ],
  exports: [STORAGE_PROVIDER],
})
export class StorageModule {}
