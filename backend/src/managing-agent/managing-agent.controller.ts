import { Controller, Get } from '@nestjs/common';
import { ManagingAgentService } from './managing-agent.service';

@Controller('managing-agents')
export class ManagingAgentController {
  constructor(private readonly managingAgentService: ManagingAgentService) {}

  @Get()
  list() {
    return this.managingAgentService.list();
  }
}
