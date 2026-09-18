import { Injectable } from '@nestjs/common';
import { SearchProviderError } from '../search-provider.interface';
import type {
  SearchProvider,
  SearchResponse,
} from '../search-provider.interface';

/**
 * BRF-024D DEL 7: medveten STUB, samma mönster som
 * document-discovery/providers/search.provider.ts (BRF-004D) och
 * bolagsverket-document-list.provider.ts. Ingen riktig sök-API-leverantör
 * finns konfigurerad i detta projekt (verifierat DEL 3: ingen credential i
 * .env/.env.example/package.json). Denna provider GISSAR ALDRIG en URL och
 * SKRAPAR ALDRIG en sökmotors resultatsida som genväg - den kastar bara ett
 * tydligt, typat fel så att anropande kod (SearchDiscoveryService) kan
 * rapportera PROVIDER_NOT_CONFIGURED istället för att krascha eller ge ett
 * missvisande "0 träffar"-resultat (0 träffar är ett annat, giltigt utfall -
 * se SearchProviderErrorCode-kommentaren).
 *
 * Aktiveras genom att registrera en RIKTIG SearchProvider-implementation
 * (t.ex. mot en legitim, licensierad sök-API-leverantör) i
 * search-discovery.module.ts:s registry när ett sådant beslut/avtal finns -
 * se SEARCH_PROVIDER_NOT_CONFIGURED i slutrapporten för vad som krävs.
 */
@Injectable()
export class DisabledSearchProvider implements SearchProvider {
  readonly name = 'disabled';

  isConfigured(): boolean {
    return false;
  }

  search(): Promise<SearchResponse> {
    return Promise.reject(
      new SearchProviderError(
        'PROVIDER_NOT_CONFIGURED',
        'Ingen SearchProvider är konfigurerad (SEARCH_PROVIDER saknas/=disabled, eller SEARCH_API_KEY saknas). Se backend/.env.example.',
      ),
    );
  }
}
