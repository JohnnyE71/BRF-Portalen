import { PdfIdentityInspector } from '../document-discovery/providers/pdf-identity-inspector';
import { SafeFetchError } from '../document-discovery/safe-fetch/safe-http-client';
import type { SafeHttpClient } from '../document-discovery/safe-fetch/safe-http-client';
import { verifyDocumentResource } from './document-resource-verification';
import { createTestPdfBufferWithText } from '../../test/fixtures/create-test-pdf';

/**
 * BRF-024E2 DEL 12: unit-/integrationstester för `verifyDocumentResource()`
 * - den nya gaten mellan en rå SearchProvider-träff och en `DocumentCandidate`.
 * Ingen live Brave-sökning (DEL 13) - allt kört mot en lokal
 * FakeSafeHttpClient med fasta, redan kända HTML-/PDF-svar. Fixturerna för
 * booli.se/krafman.se/bolagsfakta.se återger MEDVETET strukturen (vanlig
 * HTML-sida, ingen PDF-länk) från de tre verkliga falska fynden i
 * BRF-024E1:s FAS C-livepilot (2026-08-24).
 */

interface FakeResponse {
  status: number;
  contentType: string;
  body: Buffer;
}

class FakeSafeHttpClient {
  private readonly responses = new Map<string, FakeResponse>();
  private readonly redirects = new Map<string, string>();
  /** BRF-140 STEG 8: loggar varje URL som faktiskt begärdes - används för att bevisa dedup/candidate-tak i tester. */
  readonly requestedUrls: string[] = [];

  configureHtml(url: string, html: string) {
    this.responses.set(url, {
      status: 200,
      contentType: 'text/html',
      body: Buffer.from(html, 'utf-8'),
    });
  }

  configurePdf(url: string, body: Buffer) {
    this.responses.set(url, {
      status: 200,
      contentType: 'application/pdf',
      body,
    });
  }

  /** BRF-140 STEG 5/11: simulerar EN redirect-hopp (samma sätt riktiga SafeHttpClient löser en 3xx->Location, men utan en egen ny redirect-stack i testet). */
  configureRedirect(fromUrl: string, toUrl: string) {
    this.redirects.set(fromUrl, toUrl);
  }

  fetch(
    url: string,
    options?: { allowedContentTypePrefixes?: string[] },
  ): Promise<{
    finalUrl: string;
    statusCode: number;
    headers: Record<string, string>;
    body: Buffer;
    redirectCount: number;
  }> {
    this.requestedUrls.push(url);
    let current = url;
    let redirectCount = 0;
    while (this.redirects.has(current)) {
      current = this.redirects.get(current)!;
      redirectCount += 1;
      if (redirectCount > 10) {
        return Promise.reject(
          new Error('FakeSafeHttpClient: för många redirects i testfixturen'),
        );
      }
    }
    const configured = this.responses.get(current);
    if (!configured) {
      return Promise.reject(
        new Error(`FakeSafeHttpClient: inget svar konfigurerat för ${current}`),
      );
    }
    const allowed = options?.allowedContentTypePrefixes;
    if (
      allowed &&
      allowed.length > 0 &&
      !allowed.some((prefix) => configured.contentType.startsWith(prefix))
    ) {
      // BRF-024E2: exakt samma WRONG_CONTENT_TYPE-signal riktiga
      // SafeHttpClient ger - detta ÄR den signal verifieringsgaten bygger på.
      return Promise.reject(
        new SafeFetchError(
          'WRONG_CONTENT_TYPE',
          `Oväntad content-type: ${configured.contentType}`,
        ),
      );
    }
    return Promise.resolve({
      finalUrl: current,
      statusCode: configured.status,
      headers: { 'content-type': configured.contentType },
      body: configured.body,
      redirectCount,
    });
  }
}

function buildValidOrgNumber(base9Digits: string): string {
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = Number(base9Digits[i]);
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  const checkDigit = (10 - (sum % 10)) % 10;
  const full = `${base9Digits}${checkDigit}`;
  return `${full.slice(0, 6)}-${full.slice(6)}`;
}

const BRF = {
  name: 'Bostadsrättsföreningen Högared',
  organisationNumber: buildValidOrgNumber('757200890'),
};
const OTHER_ORG_NUMBER = buildValidOrgNumber('556677889');

function buildDeps(fakeSafeHttp: FakeSafeHttpClient) {
  const safeHttp = fakeSafeHttp as unknown as SafeHttpClient;
  return { pdfInspector: new PdfIdentityInspector(safeHttp), safeHttp };
}

describe('verifyDocumentResource (BRF-024E2 DEL 2-5/12)', () => {
  it('1. vanlig HTML-sida utan några länkar alls -> POSSIBLE_DOCUMENT_REFERENCE, ALDRIG VERIFIED_DOCUMENT', async () => {
    const fake = new FakeSafeHttpClient();
    const url = 'https://example-landing.invalid/sida';
    fake.configureHtml(
      url,
      `<html><body>${BRF.name} nämns här, men ingen faktisk dokumentlänk finns.</body></html>`,
    );
    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).toBe('POSSIBLE_DOCUMENT_REFERENCE');
    expect(result.documentUrl).toBeNull();
  });

  it('2. HTML-sida med en PDF-länk som INTE ser dokumentrelaterad ut (varken årsredovisning eller de generella BRF-140-nyckelorden) -> fortsatt bara en referens, ingen kandidat', async () => {
    const fake = new FakeSafeHttpClient();
    const url = 'https://example-landing.invalid/dokument';
    // "Nyhetsbrev" matchar varken årsredovisnings-/förvaltningsberättelse-
    // nyckelorden eller BRF-140s breddade, generella dokumentordlista
    // (dokument/download/fil/bilaga/stadgar/energideklaration/...) - fortfarande
    // en giltig negativ kontroll trots STEG 7:s breddade kandidatfilter.
    fake.configureHtml(
      url,
      `<html><body><a href="/nyhetsbrev.pdf">Nyhetsbrev</a></body></html>`,
    );
    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).toBe('POSSIBLE_DOCUMENT_REFERENCE');
  });

  it('3. Booli (verklig FAS C-fixtur - en bostadsannonssida utan dokumentlänk) -> 0 kandidat', async () => {
    const fake = new FakeSafeHttpClient();
    const url = 'https://www.booli.se/bostadsrattsforening/79061';
    fake.configureHtml(
      url,
      `<html><head><title>${BRF.name} - Booli</title></head><body>
         <p>${BRF.name} årsredovisning och ekonomisk information hittar du hos föreningen.</p>
       </body></html>`,
    );
    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).toBe('POSSIBLE_DOCUMENT_REFERENCE');
    expect(result.documentUrl).toBeNull();
  });

  it('4. Krafman (verklig FAS C-fixtur - en företagssammanfattningssida) -> 0 kandidat', async () => {
    const fake = new FakeSafeHttpClient();
    const url = `https://krafman.se/bostadsrattsforeningen-hogared/${BRF.organisationNumber}/sammanfattning`;
    fake.configureHtml(
      url,
      `<html><body><h1>${BRF.name}</h1><p>Årsredovisning och nyckeltal för föreningen.</p></body></html>`,
    );
    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).toBe('POSSIBLE_DOCUMENT_REFERENCE');
    expect(result.documentUrl).toBeNull();
  });

  it('5. Bolagsfakta (verklig FAS C-fixtur - en katalogsida) -> 0 kandidat', async () => {
    const fake = new FakeSafeHttpClient();
    const url = `https://www.bolagsfakta.se/${BRF.organisationNumber.replace('-', '')}-Bostadsrattsforeningen_Hogared`;
    fake.configureHtml(
      url,
      `<html><body>${BRF.name} - årsredovisning finns registrerad hos Bolagsverket.</body></html>`,
    );
    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).toBe('POSSIBLE_DOCUMENT_REFERENCE');
    expect(result.documentUrl).toBeNull();
  });

  it('6. allabrf-liknande landningssida MED en riktig årsredovisnings-PDF-länk -> PDF:en blir VERIFIED_DOCUMENT, landningssidan blir sourcePageUrl', async () => {
    const fake = new FakeSafeHttpClient();
    const landingUrl = 'https://www.allabrf.se/brf-hogared-partille/ekonomi';
    const pdfUrl = 'https://www.allabrf.se/documents/arsredovisning-2024.pdf';
    fake.configureHtml(
      landingUrl,
      `<html><body>
         <h1>${BRF.name}</h1>
         <a href="/documents/arsredovisning-2024.pdf">Årsredovisning 2024</a>
       </body></html>`,
    );
    const pdfBytes = await createTestPdfBufferWithText([
      BRF.name,
      `Org.nr ${BRF.organisationNumber}`,
      'Arsredovisning 2024',
    ]);
    fake.configurePdf(pdfUrl, pdfBytes);

    const result = await verifyDocumentResource(
      landingUrl,
      BRF,
      buildDeps(fake),
    );
    expect(result.status).toBe('VERIFIED_DOCUMENT');
    expect(result.documentUrl).toBe(pdfUrl);
    expect(result.sourcePageUrl).toBe(landingUrl);
  });

  it('7. direkt PDF-URL med rätt identitet -> VERIFIED_DOCUMENT', async () => {
    const fake = new FakeSafeHttpClient();
    const url = 'https://example-brf-own-site.invalid/ar-2025.pdf';
    const pdfBytes = await createTestPdfBufferWithText([
      BRF.name,
      `Org.nr ${BRF.organisationNumber}`,
      'Arsredovisning 2025',
    ]);
    fake.configurePdf(url, pdfBytes);

    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).toBe('VERIFIED_DOCUMENT');
    expect(result.documentUrl).toBe(url);
    expect(result.identityConfidence).not.toBeNull();
  });

  it('8. PDF med FEL BRF-identitet (annat org.nr i dokumentet) -> IDENTITY_CONFLICT, ALDRIG VERIFIED_DOCUMENT', async () => {
    const fake = new FakeSafeHttpClient();
    const url = 'https://example-wrong-brf.invalid/ar-2025.pdf';
    const pdfBytes = await createTestPdfBufferWithText([
      'Bostadsrättsföreningen Ett Annat Namn',
      `Org.nr ${OTHER_ORG_NUMBER}`,
      'Arsredovisning 2025',
    ]);
    fake.configurePdf(url, pdfBytes);

    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).toBe('IDENTITY_CONFLICT');
    expect(result.status).not.toBe('VERIFIED_DOCUMENT');
  });

  it('landningssida som robots.txt/SafeFetch inte kan hämta -> FETCH_BLOCKED, aldrig en kandidat', async () => {
    const fake = new FakeSafeHttpClient();
    const url = 'https://example-unconfigured.invalid/sida';
    // Inget konfigurerat svar -> fetch() kastar ett generiskt fel (inte SafeFetchError) - TECHNICAL_ERROR förväntas, inte en krasch.
    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(['FETCH_BLOCKED', 'TECHNICAL_ERROR']).toContain(result.status);
    expect(result.documentUrl).toBeNull();
  });
});

/**
 * BRF-140: dokumentverifiering baserad på faktisk HTTP-respons/Content-Type
 * även för extensionless URL:er (ingen .pdf-filändelse), upptäckt via
 * BRF-139:s granskning av Fastighetsbyråns "Dokument & länkar"-mönster
 * (/Fil/{id}) - ett GENERELLT mönster, inte källspecifikt. Ingen
 * Fastighetsbyrån-domän eller live-hämtning används i något av dessa
 * tester (STEG 19) - enbart neutrala mockdomäner och en lokal
 * FakeSafeHttpClient, precis som svit ovan.
 */
describe('verifyDocumentResource - extensionless dokument-URL:er (BRF-140)', () => {
  it('STEG 9: en direkt extensionless URL med application/pdf verifieras korrekt, ingen .pdf krävs', async () => {
    const fake = new FakeSafeHttpClient();
    const url = 'https://example.test/Fil/16393349';
    const pdfBytes = await createTestPdfBufferWithText([
      BRF.name,
      `Org.nr ${BRF.organisationNumber}`,
      'Arsredovisning 2025',
    ]);
    fake.configurePdf(url, pdfBytes);

    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).toBe('VERIFIED_DOCUMENT');
    expect(result.documentUrl).toBe(url);
  });

  it('STEG 10: samma extensionless URL-form men text/html-respons -> INTE PDF, ingen false positive', async () => {
    const fake = new FakeSafeHttpClient();
    const url = 'https://example.test/Fil/123';
    fake.configureHtml(
      url,
      '<html><body>Ingen dokumentlänk här.</body></html>',
    );

    const result = await verifyDocumentResource(url, BRF, buildDeps(fake));
    expect(result.status).not.toBe('VERIFIED_DOCUMENT');
    expect(result.status).toBe('POSSIBLE_DOCUMENT_REFERENCE');
  });

  it('STEG 11: redirect (/download/123 -> /blob/abc -> application/pdf) verifieras korrekt via den slutliga resolvade resursen', async () => {
    const fake = new FakeSafeHttpClient();
    const startUrl = 'https://example.test/download/123';
    const finalUrl = 'https://example.test/blob/abc';
    fake.configureRedirect(startUrl, finalUrl);
    const pdfBytes = await createTestPdfBufferWithText([
      BRF.name,
      `Org.nr ${BRF.organisationNumber}`,
      'Arsredovisning 2025',
    ]);
    fake.configurePdf(finalUrl, pdfBytes);

    const result = await verifyDocumentResource(startUrl, BRF, buildDeps(fake));
    expect(result.status).toBe('VERIFIED_DOCUMENT');
    // Den ursprungliga, stabila ingångs-URL:en rapporteras - samma etablerade
    // beteende som innan denna sprint (SafeHttpClient löser redirect-kedjan
    // transparent internt; en ny hämtning av startUrl ger alltid samma
    // slutresultat, se STEG 5).
    expect(result.documentUrl).toBe(startUrl);
  });

  it('STEG 12: HTML-landningssida med en extensionless dokumentlänk (/Fil/{id}) identifieras, verifieras och accepteras', async () => {
    const fake = new FakeSafeHttpClient();
    const landingUrl = 'https://example.test/objekt/?objektID=2857215';
    const pdfUrl = 'https://media.example.test/Fil/16393349';
    fake.configureHtml(
      landingUrl,
      `<html><body>
         <h1>${BRF.name}</h1>
         <a href="${pdfUrl}">Årsredovisning 2025</a>
       </body></html>`,
    );
    const pdfBytes = await createTestPdfBufferWithText([
      BRF.name,
      `Org.nr ${BRF.organisationNumber}`,
      'Arsredovisning 2025',
    ]);
    fake.configurePdf(pdfUrl, pdfBytes);

    const result = await verifyDocumentResource(
      landingUrl,
      BRF,
      buildDeps(fake),
    );
    expect(result.status).toBe('VERIFIED_DOCUMENT');
    expect(result.documentUrl).toBe(pdfUrl);
    expect(result.sourcePageUrl).toBe(landingUrl);
    expect(result.title).toBe('Årsredovisning 2025');
  });

  it('STEG 13: en irrelevant extensionless länk ("Visa bostad") -> ingen PDF, och kandidatfiltret utesluter den (ingen verifieringshämtning görs mot den)', async () => {
    const fake = new FakeSafeHttpClient();
    const landingUrl = 'https://example.test/omrade/bohus';
    // /objekt/12345 är MEDVETET okonfigurerad i faken - om kandidatfiltret
    // felaktigt inkluderade länken skulle fetch() kastas och resultatet bli
    // TECHNICAL_ERROR istället för POSSIBLE_DOCUMENT_REFERENCE, vilket
    // skulle fälla detta test.
    fake.configureHtml(
      landingUrl,
      `<html><body><a href="/objekt/12345">Visa bostad</a></body></html>`,
    );

    const result = await verifyDocumentResource(
      landingUrl,
      BRF,
      buildDeps(fake),
    );
    expect(result.status).toBe('POSSIBLE_DOCUMENT_REFERENCE');
    expect(fake.requestedUrls.some((u) => u.includes('/objekt/12345'))).toBe(
      false,
    );
  });

  it('STEG 14: en neutral, extensionless URL men titelbaserad signal ("Årsredovisning 2024") -> identifieras och verifieras trots neutral sökväg', async () => {
    const fake = new FakeSafeHttpClient();
    const landingUrl = 'https://example.test/sida';
    const pdfUrl = 'https://example.test/resource/89211';
    fake.configureHtml(
      landingUrl,
      `<html><body><a href="${pdfUrl}">Årsredovisning 2024</a></body></html>`,
    );
    const pdfBytes = await createTestPdfBufferWithText([
      BRF.name,
      `Org.nr ${BRF.organisationNumber}`,
      'Arsredovisning 2024',
    ]);
    fake.configurePdf(pdfUrl, pdfBytes);

    const result = await verifyDocumentResource(
      landingUrl,
      BRF,
      buildDeps(fake),
    );
    expect(result.status).toBe('VERIFIED_DOCUMENT');
    expect(result.documentUrl).toBe(pdfUrl);
  });

  it('bonus: en NY, generell nyckelordssignal ("Ladda ner") utan .pdf och utan årsredovisningsord identifieras också som kandidat', async () => {
    const fake = new FakeSafeHttpClient();
    const landingUrl = 'https://example.test/foreningsdokument';
    const pdfUrl = 'https://example.test/download/55';
    fake.configureHtml(
      landingUrl,
      `<html><body><a href="${pdfUrl}">Ladda ner</a></body></html>`,
    );
    const pdfBytes = await createTestPdfBufferWithText(['Stadgar']);
    fake.configurePdf(pdfUrl, pdfBytes);

    const result = await verifyDocumentResource(
      landingUrl,
      BRF,
      buildDeps(fake),
    );
    expect(result.status).toBe('VERIFIED_DOCUMENT');
    expect(result.documentUrl).toBe(pdfUrl);
  });

  it('STEG 8: kandidater dedupliceras - samma absoluta URL nämnd två gånger hämtas bara en gång', async () => {
    const fake = new FakeSafeHttpClient();
    const landingUrl = 'https://example.test/dubblett';
    const pdfUrl = 'https://example.test/Fil/1';
    fake.configureHtml(
      landingUrl,
      `<html><body>
         <a href="/Fil/1">Dokument</a>
         <a href="/Fil/1">Samma dokument igen</a>
       </body></html>`,
    );
    const pdfBytes = await createTestPdfBufferWithText([BRF.name]);
    fake.configurePdf(pdfUrl, pdfBytes);

    await verifyDocumentResource(landingUrl, BRF, buildDeps(fake));
    const pdfFetchCount = fake.requestedUrls.filter((u) => u === pdfUrl).length;
    expect(pdfFetchCount).toBe(1);
  });
});
