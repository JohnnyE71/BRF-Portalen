import { Logger, Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PhysicalAddressModule } from '../physical-address.module';
import {
  loadLantmaterietConfig,
  LantmaterietConfig,
} from '../../lantmateriet/config/lantmateriet-config';
import { LantmaterietAuthService } from '../../lantmateriet/auth/lantmateriet-auth.service';
import { LantmaterietHttpClient } from '../../lantmateriet/http/lantmateriet-http-client';
import { FastighetsindelningClient } from '../../lantmateriet/fastighetsindelning/fastighetsindelning-client.service';
import { DesignationRecoveryService } from './designation-recovery.service';
import {
  FASTIGHETSINDELNING_DESIGNATION_LOOKUP,
  FastighetsindelningDesignationLookup,
} from '../../lantmateriet/fastighetsindelning/designation-recovery.tokens';

class NoopFastighetsindelningDesignationLookup implements FastighetsindelningDesignationLookup {
  readonly enabled = false;
  getParcelByDesignation(): Promise<never> {
    return Promise.reject(
      new Error(
        'Fastighetsindelning Direkt är inte aktiverad (LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED).',
      ),
    );
  }
}

/**
 * BRF-125 — samma aktiveringsflagga som `physical-address.module.ts` (BRF-
 * 117B): det finns ingen mening i att slå på beteckning-uppslaget separat
 * från resten av Lantmäteriet-kedjan. Placerad i
 * `physical-address/designation-recovery/` (se `designation-recovery.service.ts`s
 * moduldoc för varför inte direkt i `physical-address/` eller `lantmateriet/`).
 */
export function createFastighetsindelningDesignationLookup(
  env: NodeJS.ProcessEnv = process.env,
  logger: Pick<Logger, 'log' | 'warn'> = new Logger(
    'DesignationRecoveryModule',
  ),
): FastighetsindelningDesignationLookup {
  if (
    env.LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED?.trim().toLowerCase() !==
    'true'
  ) {
    return new NoopFastighetsindelningDesignationLookup();
  }
  const config: LantmaterietConfig | null = loadLantmaterietConfig(env);
  if (!config) {
    logger.warn(
      'LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED=true men Lantmäteriet-konfigurationen är ofullständig - Noop används för beteckning-uppslaget.',
    );
    return new NoopFastighetsindelningDesignationLookup();
  }
  const auth = new LantmaterietAuthService(config);
  const http = new LantmaterietHttpClient(config, auth);
  const client = new FastighetsindelningClient(config, http);
  logger.log(
    'Lantmäteriet fastighetsbeteckning-uppslag AKTIVERAT (Fastighetsindelning Direkt, getParcelByDesignation).',
  );
  return {
    enabled: true,
    getParcelByDesignation: (kommunnamn, trakt, enhet, block) =>
      client.getParcelByDesignation(kommunnamn, trakt, enhet, block),
  };
}

@Module({
  imports: [PrismaModule, PhysicalAddressModule],
  providers: [
    DesignationRecoveryService,
    {
      provide: FASTIGHETSINDELNING_DESIGNATION_LOOKUP,
      useFactory: () => createFastighetsindelningDesignationLookup(),
    },
  ],
  exports: [DesignationRecoveryService],
})
export class DesignationRecoveryModule {}
