import {
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { BrfService } from './brf.service';
import { ListBrfsDto } from './dto/list-brfs.dto';
import { BrfCompletenessService } from './brf-completeness.service';
import { BrfRegisterDataService } from './brf-register-data.service';

@Controller('brfs')
export class BrfController {
  constructor(
    private readonly brfService: BrfService,
    private readonly completenessService: BrfCompletenessService,
    private readonly registerDataService: BrfRegisterDataService,
  ) {}

  @Get()
  list(@Query() query: ListBrfsDto) {
    return this.brfService.list(query);
  }

  @Get('municipalities')
  listMunicipalities() {
    return this.brfService.listMunicipalities();
  }

  // BRF-021D DEL 15: fristående, lätt endpoint - samma beräkning som
  // GET /brfs/:id (som redan inkluderar `completeness`), men utan resten av
  // BRF-payloaden. Read-only, startar aldrig något arbetssteg.
  @Get(':id/completeness')
  async getCompleteness(@Param('id') id: string) {
    const completeness = await this.completenessService.computeForBrfId(id);
    if (!completeness) {
      throw new NotFoundException(`BRF med id ${id} hittades inte.`);
    }
    return completeness;
  }

  // BRF-141: ren läsvy av redan lagrad Bolagsverket/SCB/Lantmäteriet-data.
  // Ingen mutation, inget externt anrop - se brf-register-data.service.ts.
  @Get(':id/register-data')
  getRegisterData(@Param('id') id: string) {
    return this.registerDataService.getRegisterData(id);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.brfService.findOne(id);
  }
}
