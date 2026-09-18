import { Logger, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { BelagenhetsadressClient } from '../lantmateriet/belagenhetsadress/belagenhetsadress-client.service';
import { ByggnadClient } from '../lantmateriet/byggnad/byggnad-client.service';
import { FastighetsindelningClient } from '../lantmateriet/fastighetsindelning/fastighetsindelning-client.service';
import { LantmaterietAuthService } from '../lantmateriet/auth/lantmateriet-auth.service';
import {
  LantmaterietConfig,
  loadLantmaterietConfig,
} from '../lantmateriet/config/lantmateriet-config';
import { LantmaterietHttpClient } from '../lantmateriet/http/lantmateriet-http-client';
import {
  BelagenhetsadressLantmaterietLookup,
  LantmaterietAddressLookup,
  NoopLantmaterietAddressLookup,
} from './lantmateriet-address-lookup';
import {
  LantmaterietPropertyChainLookup,
  LantmaterietPropertyLookup,
  NoopLantmaterietPropertyLookup,
} from './lantmateriet-property-lookup';
import { PhysicalAddressController } from './physical-address.controller';
import {
  PhysicalAddressService,
  PrismaPhysicalAddressReader,
} from './physical-address.service';
import { PhysicalIdentityService } from './physical-identity.service';
import { PhysicalIdentityPersistenceService } from './physical-identity-persistence.service';
import {
  LANTMATERIET_ADDRESS_LOOKUP,
  LANTMATERIET_PROPERTY_LOOKUP,
} from './physical-address.tokens';

/**
 * BRF-117A. Lantmäteriet-porten binds till Noop om inte BÅDE
 * `LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED=true` OCH en komplett
 * Lantmäteriet-konfiguration finns. Så länge prenumerationen saknas (403)
 * ska flaggan förbli osatt - då gör portalen noll Lantmäteriet-anrop.
 */
export function createLantmaterietAddressLookup(
  env: NodeJS.ProcessEnv = process.env,
  logger: Pick<Logger, 'log' | 'warn'> = new Logger('PhysicalAddressModule'),
): LantmaterietAddressLookup {
  if (
    env.LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED?.trim().toLowerCase() !==
    'true'
  ) {
    return new NoopLantmaterietAddressLookup();
  }
  const config = loadLantmaterietConfig(env);
  if (!config) {
    logger.warn(
      'LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED=true men Lantmäteriet-konfigurationen är ofullständig - Noop används.',
    );
    return new NoopLantmaterietAddressLookup(
      'Lantmäteriet-konfigurationen är ofullständig.',
    );
  }
  const auth = new LantmaterietAuthService(config);
  const http = new LantmaterietHttpClient(config, auth);
  logger.log(
    'Lantmäteriet-uppslag för fysisk adress AKTIVERAT (Belägenhetsadress Direkt v4.2, GET /referens/fritext).',
  );
  return BelagenhetsadressLantmaterietLookup.fromConfig(
    new BelagenhetsadressClient(config, http),
    config,
  );
}

/**
 * BRF-117B: fastighets-/byggnadskedjan. Aktiveras av SAMMA flagga som
 * adressuppslaget (`LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED`) - det
 * finns ingen mening i att slå på kedjan utan adressuppslaget, eftersom
 * kedjan alltid startar från en VERIFIED adress. Byggnad Direkt/
 * Fastighetsindelning Direkt kan ändå sakna EGEN prenumeration (BRF-103A:
 * ett giltigt token bevisar aldrig produktåtkomst för en annan produkt) -
 * `LantmaterietPropertyChainLookup` hanterar det per källa, inte genom att
 * hela kedjan blir Noop.
 */
export function createLantmaterietPropertyLookup(
  env: NodeJS.ProcessEnv = process.env,
  logger: Pick<Logger, 'log' | 'warn'> = new Logger('PhysicalAddressModule'),
): LantmaterietPropertyLookup {
  if (
    env.LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED?.trim().toLowerCase() !==
    'true'
  ) {
    return new NoopLantmaterietPropertyLookup();
  }
  const config: LantmaterietConfig | null = loadLantmaterietConfig(env);
  if (!config) {
    logger.warn(
      'LANTMATERIET_PHYSICAL_ADDRESS_LOOKUP_ENABLED=true men Lantmäteriet-konfigurationen är ofullständig - Noop används för fastighets-/byggnadskedjan.',
    );
    return new NoopLantmaterietPropertyLookup();
  }
  const auth = new LantmaterietAuthService(config);
  const http = new LantmaterietHttpClient(config, auth);
  logger.log(
    'Lantmäteriet fastighets-/byggnadskedja AKTIVERAD (Byggnad Direkt v3, Fastighetsindelning Direkt).',
  );
  return new LantmaterietPropertyChainLookup(
    new BelagenhetsadressClient(config, http),
    new ByggnadClient(config, http),
    new FastighetsindelningClient(config, http),
    [config.consumerKey, config.consumerSecret],
  );
}

@Module({
  imports: [PrismaModule],
  controllers: [PhysicalAddressController],
  providers: [
    PrismaPhysicalAddressReader,
    PhysicalAddressService,
    PhysicalIdentityService,
    PhysicalIdentityPersistenceService,
    {
      provide: LANTMATERIET_ADDRESS_LOOKUP,
      useFactory: () => createLantmaterietAddressLookup(),
    },
    {
      provide: LANTMATERIET_PROPERTY_LOOKUP,
      useFactory: () => createLantmaterietPropertyLookup(),
    },
  ],
  exports: [
    PhysicalAddressService,
    PhysicalIdentityService,
    PhysicalIdentityPersistenceService,
    // BRF-132: exporterad så en syskonmodul (register-unit-reverification/)
    // kan injicera fastighets-/byggnadskedjan direkt (`resolveChainFromRegisterenhet()`)
    // utan att duplicera `createLantmaterietPropertyLookup()`-provideringen.
    LANTMATERIET_PROPERTY_LOOKUP,
  ],
})
export class PhysicalAddressModule {}
