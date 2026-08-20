import { Module } from '@nestjs/common';
import { BrfController } from './brf.controller';
import { BrfService } from './brf.service';

@Module({
  controllers: [BrfController],
  providers: [BrfService],
})
export class BrfModule {}
