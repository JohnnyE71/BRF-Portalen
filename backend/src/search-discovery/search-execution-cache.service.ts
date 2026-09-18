import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma } from '../../generated/prisma/client';
import type { SearchResponse } from './search-provider.interface';

/**
 * BRF-060: kostnads-idempotens för externa (Brave) sökningar. Se
 * schema.prisma:s filkommentar ovanför `SearchExecutionCache` samt
 * DOKUMENTATION.md/ARCHITECTURE.md för den fulla rotorsaksanalysen (BRF-059:s
 * testbatch körd två gånger gjorde IDENTISKA Brave-anrop båda gångerna).
 *
 * DEL 3 (freshness): ett SUCCESS/NO_RESULT-resultat återanvänds i
 * `FRESHNESS_MS` (24 timmar) - tillräckligt för att en enrichment-run som
 * körs om (t.ex. efter ett tekniskt fel, eller en avsiktlig omkörning samma
 * dag/arbetspass) inte spenderar budget igen, men kort nog för att en
 * genuint ny sökning (nästa dag, efter att en BRF fått en ny webbplats)
 * fortfarande sker. Detta är MEDVETET ingen evig cache (sprintkravet DEL 3:
 * "Kostnads-idempotens får INTE innebära evig cache").
 *
 * DEL 4 (atomic claim): `tryClaim()` använder samma etablerade
 * "villkorad UPDATE, kolla count"-idiom som redan används i
 * `WorkQueueExecutorService.execute()`/`DocumentDiscoveryService` för att
 * garantera att endast EN process/anrop kan vinna en claim åt gången - även
 * över en backend-omstart, eftersom claim-status lever i databasen, inte i
 * processminnet.
 */

const FRESHNESS_MS = 24 * 60 * 60 * 1000; // DEL 3
const STALE_CLAIM_MS = 10 * 60 * 1000; // DEL 4: en RUNNING-claim äldre än detta anses övergiven

export type ClaimResult = 'CLAIMED' | 'ALREADY_CLAIMED';

export interface CachedSearchResult {
  reused: true;
  response: SearchResponse;
}

export interface ExecutionRequired {
  reused: false;
}

@Injectable()
export class SearchExecutionCacheService {
  private readonly logger = new Logger(SearchExecutionCacheService.name);

  constructor(private readonly prisma: PrismaService) {}

  static buildFingerprint(
    provider: string,
    brfId: string,
    intent: string,
    query: string,
  ): string {
    return `${provider}:${brfId}:${intent}:${query}`;
  }

  /**
   * DEL 3: returnerar ett cachat, fortfarande FÄRSKT SUCCESS/NO_RESULT-
   * resultat om ett sådant finns - annars `null` (anroparen ska då gå vidare
   * till `tryClaim()` + en riktig sökning). Kastar aldrig.
   */
  async tryReuse(fingerprint: string): Promise<SearchResponse | null> {
    const existing = await this.prisma.searchExecutionCache.findUnique({
      where: { fingerprint },
    });
    if (!existing) return null;
    if (existing.status !== 'SUCCESS' && existing.status !== 'NO_RESULT') {
      return null;
    }
    const ageMs = Date.now() - existing.updatedAt.getTime();
    if (ageMs >= FRESHNESS_MS) return null;
    if (!existing.resultData) return null;

    this.logger.debug(
      `Återanvänder cachad sökning (${fingerprint}), ${Math.round(ageMs / 60000)} min gammal.`,
    );
    const cached = existing.resultData as unknown as {
      provider: string;
      results: SearchResponse['results'];
      searchedAt: string;
    };
    return {
      provider: cached.provider,
      results: cached.results,
      searchedAt: new Date(cached.searchedAt),
    };
  }

  /**
   * DEL 4: atomisk claim - vinner ENTINGEN genom att skapa en helt ny rad,
   * ELLER genom en villkorad UPDATE som bara träffar en rad vars
   * status=FAILED eller vars RUNNING-claim är övergiven (stale). Returnerar
   * 'ALREADY_CLAIMED' om en annan process just nu genuint arbetar på EXAKT
   * samma fingerprint - anroparen väntar/kör ändå enligt egen säker policy
   * (DEL 4: aldrig ett permanent dödläge).
   */
  async tryClaim(
    fingerprint: string,
    provider: string,
    brfId: string,
    intent: string,
  ): Promise<ClaimResult> {
    try {
      await this.prisma.searchExecutionCache.create({
        data: {
          fingerprint,
          provider,
          brfId,
          intent,
          status: 'RUNNING',
          claimedAt: new Date(),
        },
      });
      return 'CLAIMED';
    } catch (err) {
      if (
        !(err instanceof Prisma.PrismaClientKnownRequestError) ||
        err.code !== 'P2002'
      ) {
        throw err;
      }
      // Raden finns redan - försök återta den ATOMISKT, ENDAST om den är
      // FAILED (får alltid göras om) eller en övergiven (stale) RUNNING-claim.
      const staleThreshold = new Date(Date.now() - STALE_CLAIM_MS);
      const claim = await this.prisma.searchExecutionCache.updateMany({
        where: {
          fingerprint,
          OR: [
            { status: 'FAILED' },
            { status: 'RUNNING', claimedAt: { lt: staleThreshold } },
          ],
        },
        data: { status: 'RUNNING', claimedAt: new Date() },
      });
      return claim.count > 0 ? 'CLAIMED' : 'ALREADY_CLAIMED';
    }
  }

  async recordSuccess(
    fingerprint: string,
    response: SearchResponse,
  ): Promise<void> {
    await this.prisma.searchExecutionCache.update({
      where: { fingerprint },
      data: {
        status: response.results.length > 0 ? 'SUCCESS' : 'NO_RESULT',
        requestsUsed: 1,
        resultData: {
          provider: response.provider,
          results: response.results,
          searchedAt: response.searchedAt.toISOString(),
        } as unknown as Prisma.InputJsonValue,
        completedAt: new Date(),
      },
    });
  }

  async recordFailure(fingerprint: string, message: string): Promise<void> {
    await this.prisma.searchExecutionCache.update({
      where: { fingerprint },
      data: {
        status: 'FAILED',
        requestsUsed: 1,
        errorMessage: message.slice(0, 500),
        completedAt: new Date(),
      },
    });
  }

  /**
   * DEL 2/5: den huvudsakliga, återanvändbara ingången - slår upp ett
   * färskt resultat, annars claimar och kör `executor()` (det faktiska
   * `SearchProvider.search()`-anropet). `executor` anropas ALDRIG om ett
   * färskt resultat redan finns. En `ALREADY_CLAIMED`-konflikt (en annan
   * process arbetar just nu på EXAKT samma fingerprint) hanteras
   * konservativt: kör ändå (korrekthet/tillgänglighet före perfekt
   * deduplicering, DEL 4 - aldrig ett dödläge).
   */
  async execute(
    fingerprint: string,
    provider: string,
    brfId: string,
    intent: string,
    executor: () => Promise<SearchResponse>,
  ): Promise<{ response: SearchResponse; reused: boolean }> {
    const cached = await this.tryReuse(fingerprint);
    if (cached) return { response: cached, reused: true };

    const claim = await this.tryClaim(fingerprint, provider, brfId, intent);
    if (claim === 'ALREADY_CLAIMED') {
      this.logger.warn(
        `Fingerprint ${fingerprint} claimad av en annan pågående process - kör ändå (DEL 4: aldrig dödläge).`,
      );
    }

    try {
      const response = await executor();
      await this.recordSuccess(fingerprint, response);
      return { response, reused: false };
    } catch (err) {
      await this.recordFailure(fingerprint, (err as Error).message);
      throw err;
    }
  }
}
