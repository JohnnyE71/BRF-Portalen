import { Module } from '@nestjs/common';
import { SafeFetchModule } from '../safe-fetch/safe-fetch.module';
import { BrfWebsiteProvider } from './brf-website.provider';
import { SbcWebsiteProvider } from './sbc-website.provider';
import { HsbProvider } from './hsb.provider';
import { RiksbyggenProvider } from './riksbyggen.provider';
import { SearchProvider } from './search.provider';
import { BolagsverketDocumentListProvider } from '../../bolagsverket/documents/bolagsverket-document-list.provider';
import { DiscoveryProvider } from './discovery-provider.interface';

export const DISCOVERY_PROVIDERS = 'DISCOVERY_PROVIDERS';

@Module({
  imports: [SafeFetchModule],
  providers: [
    BrfWebsiteProvider,
    SbcWebsiteProvider,
    HsbProvider,
    RiksbyggenProvider,
    SearchProvider,
    BolagsverketDocumentListProvider,
    {
      provide: DISCOVERY_PROVIDERS,
      useFactory: (
        brfWebsite: BrfWebsiteProvider,
        sbcWebsite: SbcWebsiteProvider,
        hsb: HsbProvider,
        riksbyggen: RiksbyggenProvider,
        search: SearchProvider,
        bolagsverket: BolagsverketDocumentListProvider,
      ): DiscoveryProvider[] => [
        brfWebsite,
        sbcWebsite,
        hsb,
        riksbyggen,
        search,
        bolagsverket,
      ],
      inject: [
        BrfWebsiteProvider,
        SbcWebsiteProvider,
        HsbProvider,
        RiksbyggenProvider,
        SearchProvider,
        BolagsverketDocumentListProvider,
      ],
    },
  ],
  exports: [DISCOVERY_PROVIDERS],
})
export class DiscoveryProvidersModule {}
