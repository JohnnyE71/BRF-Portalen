import { Module } from '@nestjs/common';
import { ManagingAgentController } from './managing-agent.controller';
import { ManagingAgentService } from './managing-agent.service';

@Module({
  controllers: [ManagingAgentController],
  providers: [ManagingAgentService],
})
export class ManagingAgentModule {}
