import { Module } from '@nestjs/common';
import { BuildingImageDiscoveryService } from './building-image-discovery.service';
import { BuildingImageReviewService } from './building-image-review.service';
import { BuildingImageController } from './building-image.controller';

@Module({
  controllers: [BuildingImageController],
  providers: [BuildingImageDiscoveryService, BuildingImageReviewService],
  exports: [BuildingImageDiscoveryService, BuildingImageReviewService],
})
export class BuildingImageModule {}
