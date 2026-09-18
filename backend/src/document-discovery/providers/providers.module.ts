import { Module } from '@nestjs/common';
import { SafeFetchModule } from '../safe-fetch/safe-fetch.module';
import { BrfWebsiteProvider } from './brf-website.provider';
import { SbcWebsiteProvider } from './sbc-website.provider';
import { HsbProvider } from './hsb.provider';
import { RiksbyggenProvider } from './riksbyggen.provider';
import { SearchProvider } from './search.provider';
import { SvenskBrfDocumentProvider } from './svenskbrf-document.provider';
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
    SvenskBrfDocumentProvider,
    BolagsverketDocumentListProvider,
    {
      provide: DISCOVERY_PROVIDERS,
      useFactory: (
        brfWebsite: BrfWebsiteProvider,
        sbcWebsite: SbcWebsiteProvider,
        hsb: HsbProvider,
        riksbyggen: RiksbyggenProvider,
        search: SearchProvider,
        svenskBrf: SvenskBrfDocumentProvider,
        bolagsverket: BolagsverketDocumentListProvider,
      ): DiscoveryProvider[] => [
        brfWebsite,
        sbcWebsite,
        hsb,
        riksbyggen,
        // BRF-059 DEL 15: SvenskBRF FÖRE Bolagsverket-stubben (som ändå
        // alltid returnerar []) - kostar 1-2 egna HTTP-anrop men INGEN
        // Brave-query, se enrichment-job.service.ts för den faktiska
        // early-stop-logiken gentemot Steg 4 (extern Brave-sökning).
        svenskBrf,
        search,
        bolagsverket,
      ],
      inject: [
        BrfWebsiteProvider,
        SbcWebsiteProvider,
        HsbProvider,
        RiksbyggenProvider,
        SearchProvider,
        SvenskBrfDocumentProvider,
        BolagsverketDocumentListProvider,
      ],
    },
  ],
  // BRF-101: Deep Checks webbplatssteg kör ENBART BrfWebsiteProvider och
  // behöver den direkt, inte hela DISCOVERY_PROVIDERS-listan.
  // BRF-109: SvenskBRF exporteras nu också - källkedjan kör den som en
  // egen, riktad källa före bred websökning (aldrig via providerlistan).
  exports: [DISCOVERY_PROVIDERS, BrfWebsiteProvider, SvenskBrfDocumentProvider],
})
export class DiscoveryProvidersModule {}
