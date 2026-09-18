import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { DeepCheckService } from './deep-check.service';
import {
  DEEP_CHECK_STEPS,
  DEEP_CHECK_STEP_LABELS,
  TOTAL_DEEP_CHECK_STEPS,
} from './deep-check-steps';
import { PIPELINE_NODES } from './deep-check-events';

export class ResolveDeepCheckTargetDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  query!: string;
}

export class StartDeepCheckDto {
  /** Antingen en redan vald BRF... */
  @IsOptional()
  @IsString()
  brfId?: string;

  /** ...eller fritext (organisationsnummer eller namn). */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  query?: string;
}

/**
 * BRF-100: API för Deep Check.
 *
 * Notera att det INTE finns någon apply-endpoint här. Deep Check upptäcker,
 * jämför och presenterar (DEL 36); permanent data ändras uteslutande via de
 * redan befintliga, explicita apply-flödena i respektive domän.
 */
@Controller('deep-check')
export class DeepCheckController {
  constructor(private readonly service: DeepCheckService) {}

  /** Stegmodellen, så att UI:t kan visa "Steg X av 12" utan att duplicera listan. */
  @Get('steps')
  getSteps() {
    return {
      totalSteps: TOTAL_DEEP_CHECK_STEPS,
      steps: DEEP_CHECK_STEPS.map((step, index) => ({
        step,
        number: index + 1,
        label: DEEP_CHECK_STEP_LABELS[step],
      })),
      // BRF-101 DEL 35: den DETERMINISTISKA grupperingen av de tolv tekniska
      // stegen till pipelinens visuella noder. Bor i backend så att en nods
      // status alltid kan härledas entydigt ur den verkliga körningen - och
      // så att frontend aldrig hittar på sin egen gruppering.
      pipeline: PIPELINE_NODES.map((n) => ({
        node: n.node,
        label: n.label,
        steps: n.steps,
      })),
    };
  }

  /**
   * DEL 2/3: tolkar indata UTAN att göra ett enda externt anrop. UI:t använder
   * detta för att visa en valjlista när namnet är tvetydigt.
   */
  @Post('resolve')
  async resolve(@Body() dto: ResolveDeepCheckTargetDto) {
    return this.service.resolveTarget(dto.query);
  }

  @Post('runs')
  async start(@Body() dto: StartDeepCheckDto) {
    return this.service.start({ brfId: dto.brfId, raw: dto.query });
  }

  @Get('runs/:runId')
  async getRun(@Param('runId') runId: string) {
    return this.service.getRun(runId);
  }

  @Get('brfs/:brfId/runs')
  async listForBrf(
    @Param('brfId') brfId: string,
    @Query('limit') limit?: string,
  ) {
    const parsed = limit ? Number.parseInt(limit, 10) : 10;
    return this.service.listRunsForBrf(
      brfId,
      Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 50) : 10,
    );
  }

  /** DEL 37/38: "Senast kontrollerad" + "Nya fynd" för lista och detaljsida. */
  @Get('brfs/:brfId/latest')
  async latestForBrf(@Param('brfId') brfId: string) {
    return this.service.getLatestCompletedForBrf(brfId);
  }
}
