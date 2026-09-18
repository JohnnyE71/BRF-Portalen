import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { IsIn, IsOptional, IsString } from 'class-validator';
import { BrfResetPlanService } from './brf-reset-plan.service';
import type { ResetMode } from './brf-reset-plan.service';
import { BrfResetService, ResetResult } from './brf-reset.service';

const MODES: ResetMode[] = ['RESET_DATA', 'DELETE_BRF'];

export class ExecuteResetDto {
  @IsIn(MODES)
  mode!: ResetMode;

  /**
   * Bekräftelsetexten. Valideras ALLTID mot BRF:ens faktiska
   * organisationsnummer i tjänstelagret - `@IsOptional()` här betyder bara
   * att ett saknat värde ger ett kontrollerat CONFIRMATION_MISMATCH-svar i
   * stället för ett 400-fel, så att ett kringgånget frontend beter sig
   * likadant som ett tomt formulär.
   */
  @IsOptional()
  @IsString()
  confirmation?: string;
}

/**
 * BRF-104 - administrativ Single-BRF Reset.
 *
 * Ligger medvetet under `/admin/`, skilt från de vanliga BRF-endpointsen,
 * så att en destruktiv operation aldrig kan nås av misstag från en vanlig
 * listnings- eller detaljvy.
 */
@Controller('admin/brfs')
export class BrfResetController {
  constructor(
    private readonly planService: BrfResetPlanService,
    private readonly resetService: BrfResetService,
  ) {}

  /**
   * READ-ONLY preview. Gör inga skrivningar och inga externa anrop.
   * Obligatorisk att titta på innan en sharp operation körs.
   */
  @Get(':id/reset-preview')
  async preview(@Param('id') id: string, @Query('mode') mode?: string) {
    const resolvedMode = this.parseMode(mode);
    const plan = await this.planService.buildPlan(id, resolvedMode);
    if (!plan) {
      throw new NotFoundException('Föreningen finns inte.');
    }
    return plan;
  }

  /**
   * Sharp operation. Kräver korrekt bekräftelsetext, verifierad i
   * tjänstelagret mot databasens faktiska organisationsnummer.
   *
   * Svarar 200 även för avvisade utfall (CONFIRMATION_MISMATCH,
   * RESET_BLOCKED_ACTIVE_PROCESS) - de är förväntade, informationsbärande
   * resultat som UI:t ska kunna visa, inte fel. Undantaget är NOT_FOUND,
   * som är ett äkta 404.
   */
  @Post(':id/reset')
  @HttpCode(200)
  async execute(
    @Param('id') id: string,
    @Body() dto: ExecuteResetDto,
  ): Promise<ResetResult> {
    const result = await this.resetService.execute(
      id,
      dto.mode,
      dto.confirmation,
    );
    if (result.outcome === 'NOT_FOUND') {
      throw new NotFoundException('Föreningen finns inte.');
    }
    return result;
  }

  private parseMode(mode: string | undefined): ResetMode {
    if (!mode) return 'RESET_DATA';
    if (!MODES.includes(mode as ResetMode)) {
      throw new BadRequestException(
        `Okänt läge "${mode}". Tillåtna: ${MODES.join(', ')}.`,
      );
    }
    return mode as ResetMode;
  }
}
