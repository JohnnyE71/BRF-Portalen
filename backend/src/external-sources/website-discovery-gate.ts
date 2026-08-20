import { IdentityConfidence } from '../../generated/prisma/client';

/**
 * BRF-020A DEL 3: den GATE som avgör om en identitetsverifierad webbkälla är
 * tillräckligt säker för att crawlas efter dokumentlänkar. Ren funktion,
 * ingen databas-/nätverksåtkomst - samma stil som
 * external-source-identity.ts's computeExternalSourceIdentityConfidence(),
 * som denna konsumerar (skapar INGEN egen, parallell
 * identitetsbedömningslogik).
 *
 * Detta är den PRODUKTIONSKOD som saknades i den befintliga arkitekturen
 * (se DEL 1 i sprintrapporten): `DocumentDiscoveryService` crawlar idag
 * `Brf.website` OVILLKORLIGT (det fältet är redan manuellt inlagt/betrott),
 * men det finns ingen motsvarande spärr för en NYUPPTÄCKT, ännu inte
 * mänskligt granskad `ExternalSourceCandidate`. `CONFLICT` blockerar alltid
 * (samma princip som `computeExternalSourceIdentityConfidence` - en konflikt
 * slår igenom oavsett andra positiva signaler); `MEDIUM`/`LOW` är för svaga
 * för att automatiskt lita på som crawl-startpunkt.
 */
export interface WebsiteVerificationGateResult {
  proceed: boolean;
  reason: string;
}

const SUFFICIENT_CONFIDENCE = new Set<IdentityConfidence>([
  IdentityConfidence.VERY_HIGH,
  IdentityConfidence.HIGH,
]);

export function shouldProceedToDocumentCrawl(
  identityConfidence: IdentityConfidence,
): WebsiteVerificationGateResult {
  if (identityConfidence === IdentityConfidence.CONFLICT) {
    return {
      proceed: false,
      reason:
        'Identitetskontrollen hittade en konflikt (ett annat organisationsnummer hittades på sidan) - dokumentcrawl stoppas oavsett övriga signaler.',
    };
  }
  if (SUFFICIENT_CONFIDENCE.has(identityConfidence)) {
    return {
      proceed: true,
      reason: `Webbplatsen är tillräckligt identitetsverifierad (identityConfidence=${identityConfidence}).`,
    };
  }
  return {
    proceed: false,
    reason: `Webbplatsen kunde inte verifieras tillräckligt säkert (identityConfidence=${identityConfidence}, kräver HIGH eller VERY_HIGH) - dokumentcrawl stoppas.`,
  };
}
