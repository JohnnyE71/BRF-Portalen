import { Controller, Get, Param, Query } from '@nestjs/common';
import { BrfService } from './brf.service';
import { ListBrfsDto } from './dto/list-brfs.dto';

@Controller('brfs')
export class BrfController {
  constructor(private readonly brfService: BrfService) {}

  @Get()
  list(@Query() query: ListBrfsDto) {
    return this.brfService.list(query);
  }

  @Get('municipalities')
  listMunicipalities() {
    return this.brfService.listMunicipalities();
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.brfService.findOne(id);
  }
}
