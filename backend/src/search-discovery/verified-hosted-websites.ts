import { isSameWebsite } from './website-url-identity';

/**
 * BRF-072B DEL 3/6/7: "OFFICIAL_HOSTED_WEBSITE" - en förenings egen,
 * dedikerade sida på en delad plattformsdomän (t.ex. hsb.se) som ändå ska
 * kunna räknas som en legitim `Brf.website`, trots att domänen som helhet
 * är en känd katalog/aggregator (`isKnownDirectoryHost()`).
 *
 * VIKTIGT (DEL 6): detta är INTE en ändring av `isKnownDirectoryHost()` -
 * hsb.se (och andra delade plattformar) förblir en känd katalogdomän
 * generellt. En NY, ännu ej granskad hsb.se-kandidat ska alltså även
 * fortsättningsvis klassificeras LEGACY_CONFLICT/DIRECTORY och vänta på
 * mänsklig granskning - "samma host" innebär ALDRIG automatiskt "samma
 * roll" (DEL 2). Denna lista är i stället en smal, EXPLICIT, manuellt
 * verifierad undantagslista: varje post kräver att en människa (eller en
 * agent under en uttrycklig, avgränsad sprint) faktiskt har besökt sidan
 * och bekräftat att den är en dedikerad, förenings-specifik sida - inte en
 * generell HSB-marknadsförings-/sök-/listningssida.
 *
 * VIKTIGT (DEL 7): matchning sker på HOST+PATH (hela URL:en, via
 * `isSameWebsite()` - samma försiktiga normalisering som resten av
 * BRF-072A/B) OCH organisationsnummer tillsammans - aldrig på enbart
 * hostname. Två föreningar på samma hsb.se-host men olika paths ska
 * ALDRIG kunna förväxlas med varandra.
 */
export interface VerifiedHostedWebsiteEntry {
  /** Exakt kandidat-URL vid verifieringstillfället (BRF-072B, 2026-09-01). */
  candidateUrl: string;
  /** BRF:ens organisationsnummer - dubbelnyckel tillsammans med URL:en, skydd mot en av misstag återanvänd/felkopierad URL. */
  organisationNumber: string;
  brfName: string;
  /** Kort sammanfattning av den mänskliga/agent-granskningen som låg till grund för verifieringen (DEL 4/5). */
  evidenceSummary: string;
}

/**
 * BRF-072B DEL 5: samtliga 12 LEGACY_CONFLICT-kandidater (hsb.se) granskades
 * manuellt. 10 var nåbara, dedikerade förenings-sidor med stark identitet
 * (namn + adress som lägsta gemensamma nämnare, 2 även med organisationsnummer
 * på sidan, 2 med direkta dokumentlänkar) - klassificerade OFFICIAL_HOSTED och
 * listade här. 2 gav HTTP 404 (matchar redan lagrad CRAWL_FAILED-status) -
 * klassificerade UNREACHABLE, MEDVETET UTESLUTNA härifrån (kvarstår
 * LEGACY_CONFLICT, väntar på ett separat mänskligt beslut - se DEL 9).
 */
export const VERIFIED_HOSTED_WEBSITES: readonly VerifiedHostedWebsiteEntry[] = [
  {
    candidateUrl: 'http://www.hsb.se/goteborg/backebol',
    organisationNumber: '757202-7204',
    brfName: 'HSB Brf Bäckebol i Göteborg',
    evidenceSummary:
      'Namn+adress (Gösta Berlings gata 32) matchar, medlemsspecifikt innehåll (motioner, avgiftshöjning), dedikerad sida.',
  },
  {
    candidateUrl: 'http://www.hsb.se/goteborg/ekemarken',
    organisationNumber: '757200-9251',
    brfName: 'HSB Brf Ekemarken i Göteborg',
    evidenceSummary:
      'Namn+ORG.NR (757200-9251)+adress (Stavstigen 1) matchar exakt på sidan, styrelse-e-post, dedikerad sida.',
  },
  {
    candidateUrl: 'http://www.hsb.se/goteborg/grevegarden',
    organisationNumber: '757200-9244',
    brfName: 'HSB Brf Grevegården i Göteborg',
    evidenceSummary:
      'Namn+adress (Beryllgatan 42) matchar, kontakt-e-post, expeditionstider, dedikerad sida.',
  },
  {
    candidateUrl: 'http://www.hsb.se/goteborg/jasten',
    organisationNumber: '716447-6520',
    brfName: 'HSB Brf Jästen i Göteborg',
    evidenceSummary:
      'Namn+adress (Färgaregatan 5) matchar, medlemsträffstider, dedikerad sida (tunnare kontaktinfo men entydig identitet).',
  },
  {
    candidateUrl: 'http://www.hsb.se/goteborg/otterhallan/otterhallan',
    organisationNumber: '716409-4828',
    brfName: 'HSB Brf Otterhällan i Göteborg',
    evidenceSummary:
      'Namn+adress (Norra Liden 35) matchar, styrelse-e-post, fastighetsspecifika nyheter (ventilationskontroll), dedikerad sida.',
  },
  {
    candidateUrl: 'http://www.hsb.se/goteborg/ottnaren1938',
    organisationNumber: '757200-9004',
    brfName: 'HSB Brf Ottnaren 1938 i Göteborg',
    evidenceSummary:
      'Namn+adress (Eklandagatan 52/54/56) matchar, kontakt-e-post, dedikerad sida.',
  },
  {
    candidateUrl: 'http://www.hsb.se/goteborg/rodret',
    organisationNumber: '757200-9376',
    brfName: 'HSB Brf Rodret i Göteborg',
    evidenceSummary:
      'Namn+adress (Bangatan 54) matchar, LÄNKAR TILL DOKUMENT (årsstämmoprotokoll 2025, nyhetsbrev), dedikerad sida.',
  },
  {
    candidateUrl: 'http://www.hsb.se/goteborg/skorden',
    organisationNumber: '757200-9384',
    brfName: 'HSB Brf Skörden i Göteborg',
    evidenceSummary:
      'Namn+ORG.NR (757200-9384)+adress (Kapplandsgatan 134) matchar exakt, nämner uttryckligen "Årsredovisning för 2024 finns nu tillgänglig", styrelsekontakt.',
  },
  {
    candidateUrl: 'http://www.hsb.se/goteborg/slottsskogen',
    organisationNumber: '716408-6626',
    brfName: 'HSB Brf Slottsskogen i Göteborg',
    evidenceSummary:
      'Namn+adress (Övre Husargatan 39) matchar, förvaltare-/expeditionskontakt, dedikerad sida.',
  },
  {
    candidateUrl: 'https://www.hsb.se/goteborg/brf/tradgardsgardet',
    organisationNumber: '716460-2562',
    brfName: 'HSB Brf Trädgårdsgärdet i Göteborg',
    evidenceSummary:
      'Namn+adress (Trädgårdsgärdet 140) matchar, styrelseexpeditionstider, fastighetsspecifika underhållsnotiser, dedikerad sida.',
  },
] as const;

/**
 * DEL 7/8: true ENDAST om BÅDE URL (host+path, normaliserad via
 * `isSameWebsite()`) OCH organisationsnummer matchar en verifierad post.
 * Ett `null`/tomt organisationsnummer matchar ALDRIG - en ofullständig BRF-
 * identitet ska aldrig kunna kringgå dubbelnyckelkontrollen.
 *
 * `list` är injicerbar (default: den riktiga, produktions-`VERIFIED_HOSTED_
 * WEBSITES`) ENDAST för att enhetstester ska kunna verifiera matchnings-
 * logiken med syntetiska poster utan att röra/kollidera med riktiga BRF:ers
 * organisationsnummer - produktionskoden anropar alltid funktionen utan
 * detta argument.
 */
export function isVerifiedHostedWebsite(
  candidateUrl: string,
  brfOrganisationNumber: string | null,
  list: readonly VerifiedHostedWebsiteEntry[] = VERIFIED_HOSTED_WEBSITES,
): boolean {
  if (!brfOrganisationNumber) return false;
  return list.some(
    (entry) =>
      entry.organisationNumber === brfOrganisationNumber &&
      isSameWebsite(candidateUrl, entry.candidateUrl),
  );
}
