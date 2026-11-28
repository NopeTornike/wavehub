import { Module } from '@nestjs/common';
import { StorageService } from './storage.service';
import { VideoCompressor } from './video-compressor';
import { VirusScanner } from './virus-scanner';

@Module({
  providers: [StorageService, VideoCompressor, VirusScanner],
  exports: [StorageService, VideoCompressor],
})
export class StorageModule {}
