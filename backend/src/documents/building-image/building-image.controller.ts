import {
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  StreamableFile,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import {
  STORAGE_PROVIDER,
  type StorageProvider,
} from '../../storage/storage-provider.interface';
import { BuildingImageDiscoveryService } from './building-image-discovery.service';
import { BuildingImageReviewService } from './building-image-review.service';
import {
  ApproveBuildingImageDto,
  RejectBuildingImageDto,
  DeferBuildingImageDto,
} from './dto/building-image-decision.dto';

/**
 * BRF-140 - Building Image Discovery.
 *
 *   POST /documents/:id/building-image-candidates/run   extraktion -> BuildingImageCandidate (aldrig canonical direkt)
 *   GET  /documents/:id/building-image-candidates        kandidater för exakt detta dokument
 *   GET  /brfs/:brfId/building-image-review               granskningskö för en förening
 *   POST /building-image-candidates/:id/approve|reject|defer
 *   GET  /brfs/:brfId/building-image                      canonical, godkänd bild (metadata) - null om ingen finns
 *   GET  /building-image-candidates/:id/file               PNG-fil (granskning + canonical visning)
 */
@Controller()
export class BuildingImageController {
  constructor(
    private readonly discoveryService: BuildingImageDiscoveryService,
    private readonly reviewService: BuildingImageReviewService,
    private readonly prisma: PrismaService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
  ) {}

  @Post('documents/:documentId/building-image-candidates/run')
  run(@Param('documentId') documentId: string) {
    return this.discoveryService.runForDocument(documentId);
  }

  @Get('documents/:documentId/building-image-candidates')
  forDocument(@Param('documentId') documentId: string) {
    return this.reviewService.getCandidatesForDocument(documentId);
  }

  @Get('brfs/:brfId/building-image-review')
  reviewQueue(@Param('brfId') brfId: string) {
    return this.reviewService.getReviewQueueForBrf(brfId);
  }

  @Post('building-image-candidates/:id/approve')
  approve(@Param('id') id: string, @Body() dto: ApproveBuildingImageDto) {
    return this.reviewService.approve(id, dto);
  }

  @Post('building-image-candidates/:id/reject')
  reject(@Param('id') id: string, @Body() dto: RejectBuildingImageDto) {
    return this.reviewService.reject(id, dto);
  }

  @Post('building-image-candidates/:id/defer')
  defer(@Param('id') id: string, @Body() dto: DeferBuildingImageDto) {
    return this.reviewService.defer(id, dto);
  }

  @Get('brfs/:brfId/building-image')
  async approvedImage(@Param('brfId') brfId: string) {
    const image = await this.reviewService.getApprovedImage(brfId);
    return { image };
  }

  @Get('building-image-candidates/:id/file')
  async getFile(@Param('id') id: string) {
    const candidate = await this.prisma.buildingImageCandidate.findUnique({
      where: { id },
      select: { storagePath: true },
    });
    if (!candidate) throw new NotFoundException();
    const stream = this.storage.createReadStream(candidate.storagePath);
    return new StreamableFile(stream, { type: 'image/png' });
  }
}
