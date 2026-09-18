import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { IdentityEvidenceType } from '../../../generated/prisma/client';
import { SafeHttpClient } from '../safe-fetch/safe-http-client';
import {
  PdfIdentityInspector,
  buildPdfTextEvidence,
  extractExplicitFiscalYear,
} from './pdf-identity-inspector';
import { buildScannedPdf } from '../../ocr/__fixtures__/build-scanned-pdf';

const BRF = {
  name: 'HSB Brf Kallkällan i Göteborg',
  organisationNumber: '757200-9186',
};

describe('buildPdfTextEvidence (ren funktion, inget nätverk)', () => {
  it('hittar ORGANISATION_NUMBER_IN_DOCUMENT när rätt org.nr förekommer i texten', () => {
    const evidence = buildPdfTextEvidence(
      'HSB Brf Kallkällan i Göteborg Årsredovisning 2025. Org.nr 757200-9186.',
      BRF,
    );
    const types = evidence.map((e) => e.type);
    expect(types).toContain(
      IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
    );
    expect(types).toContain(IdentityEvidenceType.EXACT_BRF_NAME_IN_DOCUMENT);
    expect(types).toContain(IdentityEvidenceType.DOCUMENT_TYPE_MATCH);
    expect(types).toContain(IdentityEvidenceType.DOCUMENT_YEAR_MATCH);
    const orgEvidence = evidence.find(
      (e) => e.type === IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
    );
    expect(orgEvidence?.detail).toBe('757200-9186');
  });

  it('flaggar ORGANISATION_NUMBER_CONFLICT när ett ANNAT giltigt org.nr hittas', () => {
    // 769609-5228 är ett annat, giltigt (Luhn-godkänt) org.nr från det
    // verkliga grundregistret (Brf Linnégatan 41-45) - inte BRF:ens eget.
    const evidence = buildPdfTextEvidence(
      'Årsredovisning för räkenskapsåret 2024. Organisationsnummer 769609-5228.',
      BRF,
    );
    const conflict = evidence.find(
      (e) => e.type === IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
    );
    expect(conflict).toBeDefined();
    expect(conflict?.detail).toContain('769609-5228');
    expect(
      evidence.some(
        (e) => e.type === IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
      ),
    ).toBe(false);
  });

  it('lägger inte till org.nr-evidens alls när BRF:en saknar känt organisationsnummer', () => {
    const evidence = buildPdfTextEvidence(
      'HSB Brf Kallkällan i Göteborg Årsredovisning 2025.',
      { ...BRF, organisationNumber: null },
    );
    const types = evidence.map((e) => e.type);
    expect(types).not.toContain(
      IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
    );
    expect(types).not.toContain(
      IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
    );
    expect(types).toContain(IdentityEvidenceType.EXACT_BRF_NAME_IN_DOCUMENT);
  });

  it('hittar inget alls i text utan identitetssignaler', () => {
    expect(buildPdfTextEvidence('Lorem ipsum dolor sit amet.', BRF)).toEqual(
      [],
    );
  });

  describe('BRF-026A DEL 13: DOCUMENT_TYPE_MATCH för MANAGEMENT_REPORT - ANNUAL_REPORT vinner alltid vid konflikt', () => {
    it('en årsredovisning som INNEHÅLLER rubriken "Förvaltningsberättelse" klassificeras ändå ANNUAL_REPORT, aldrig BÅDA', () => {
      const evidence = buildPdfTextEvidence(
        'Årsredovisning 2025. Förvaltningsberättelse. Styrelsen får härmed avge årsredovisning.',
        BRF,
      );
      const typeMatches = evidence.filter(
        (e) => e.type === IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      );
      expect(typeMatches).toHaveLength(1);
      expect(typeMatches[0].detail).toBe('ANNUAL_REPORT');
    });

    it('en text som ENDAST nämner förvaltningsberättelse (inget årsredovisningsord) klassificeras MANAGEMENT_REPORT', () => {
      const evidence = buildPdfTextEvidence(
        'Förvaltningsberättelse för räkenskapsåret 2025.',
        BRF,
      );
      const typeMatch = evidence.find(
        (e) => e.type === IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
      );
      expect(typeMatch?.detail).toBe('MANAGEMENT_REPORT');
    });

    it('text utan NÅGOT dokumenttypsord ger ingen DOCUMENT_TYPE_MATCH-evidens', () => {
      const evidence = buildPdfTextEvidence(
        `${BRF.name} ${BRF.organisationNumber}`,
        BRF,
      );
      expect(
        evidence.some(
          (e) => e.type === IdentityEvidenceType.DOCUMENT_TYPE_MATCH,
        ),
      ).toBe(false);
    });
  });

  // BRF-033: regressionstester A-F för den nya räkenskapsårs-precedensen
  // (period > rubrik > suggestedFiscalYear > gammal "sista lösa årtalet"-
  // heuristik). Rotorsaken denna sprint åtgärdar: den gamla heuristiken
  // applicerad på HELA rapporttexter fångade systematiskt en framåtblickande
  // mening eller räkenskapsårets slutår istället för det avsedda
  // räkenskapsåret (bekräftat i BRF-030/031/032 som "falska årskonflikter").
  describe('BRF-033: räkenskapsårsprecedens (period > rubrik > suggestedFiscalYear > gammal heuristik)', () => {
    function yearMatchDetail(
      evidence: ReturnType<typeof buildPdfTextEvidence>,
    ) {
      return evidence.find(
        (e) => e.type === IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      )?.detail;
    }

    it('A: explicit period 2024-01-01 – 2024-12-31 ger fiscalYear 2024', () => {
      const evidence = buildPdfTextEvidence(
        'Årsredovisning Bostadsrättsföreningen Exempel Org nr: 769614-3853 2024-01-01 – 2024-12-31',
        BRF,
      );
      expect(yearMatchDetail(evidence)).toBe('2024');
    });

    it('B: explicit period 2025-01-01 – 2025-12-31 ger fiscalYear 2025', () => {
      const evidence = buildPdfTextEvidence(
        'Årsredovisning Bostadsrättsföreningen Exempel Org nr: 769614-3853 2025-01-01 – 2025-12-31',
        BRF,
      );
      expect(yearMatchDetail(evidence)).toBe('2025');
    });

    it('C: brutet räkenskapsår 2024-07-01 – 2025-06-30 ger fiscalYear 2024 (startårskonventionen)', () => {
      const evidence = buildPdfTextEvidence(
        'Årsredovisning Riksbyggen Bostadsrättsförening Exempel Org nr: 716409-4992 2024-07-01 – 2025-06-30',
        BRF,
      );
      expect(yearMatchDetail(evidence)).toBe('2024');
    });

    it('D: rapport för 2024 som senare nämner 2025 i framåtblickande text förblir 2024', () => {
      const evidence = buildPdfTextEvidence(
        'Årsredovisning Org nr: 769614-3853 2024-01-01 – 2024-12-31. ' +
          'Igenmurning av råtthål i källarna, jobbet kommer göras periodvis in på 2025.',
        BRF,
      );
      expect(yearMatchDetail(evidence)).toBe('2024');
    });

    it('E: rapport utan explicit period/rubrik faller tillbaka till den befintliga heuristiken (sista lösa årtalet)', () => {
      const evidence = buildPdfTextEvidence(
        'Protokoll fört vid extra föreningsmöte 2025.',
        BRF,
      );
      expect(yearMatchDetail(evidence)).toBe('2025');
    });

    it('E2: helt utan årtal i texten används suggestedFiscalYear (precedenssteg 3) om det finns', () => {
      const evidence = buildPdfTextEvidence(
        'Protokoll fört vid extra föreningsmöte.',
        BRF,
        2023,
      );
      expect(yearMatchDetail(evidence)).toBe('2023');
    });

    it('F: explicit period vinner över suggestedFiscalYear vid konflikt (buildPdfTextEvidence)', () => {
      const evidence = buildPdfTextEvidence(
        'Årsredovisning Org nr: 769614-3853 2024-01-01 – 2024-12-31.',
        BRF,
        2025, // filnamnet/kandidaten trodde 2025 - dokumentet säger 2024
      );
      expect(yearMatchDetail(evidence)).toBe('2024');
    });

    it('extractExplicitFiscalYear: hittar ingenting i text utan period/rubrik-mönster', () => {
      expect(
        extractExplicitFiscalYear('Lorem ipsum 2025 dolor sit amet.'),
      ).toBeNull();
    });

    it('extractExplicitFiscalYear: rubrikmönster ("Verksamhetsberättelse ÅRTAL") räcker utan explicit period', () => {
      const result = extractExplicitFiscalYear(
        'ÅRSREDOVISNING Brf Exempel Org.nr: 769614-3853 Verksamhetsberättelse 2024, Bostadsrättsföreningen Exempel',
      );
      expect(result).toEqual({ year: 2024, via: 'HEADING' });
    });
  });
});

/** Bygger en liten PDF i minnet med angiven text på VARJE sida (för att
 * enkelt kunna testa "bara de första sidorna inspekteras"). */
async function buildPdf(pagesText: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pagesText) {
    const page = doc.addPage([400, 400]);
    page.drawText(text, { x: 20, y: 360, size: 10, font, maxWidth: 360 });
  }
  return Buffer.from(await doc.save());
}

function startTestServer(body: Buffer, contentType = 'application/pdf') {
  return new Promise<{ server: http.Server; url: string }>((resolve) => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(body);
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ server, url: `http://127.0.0.1:${port}/dok.pdf` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

describe('PdfIdentityInspector.inspect (integration, lokal testserver)', () => {
  const inspector = new PdfIdentityInspector(new SafeHttpClient());

  it('hämtar, extraherar och identifierar en riktig PDF end-to-end', async () => {
    const pdf = await buildPdf([
      'HSB Brf Kallkallan i Goteborg Arsredovisning 2025 Org.nr 757200-9186',
    ]);
    const { server, url } = await startTestServer(pdf);
    try {
      const result = await inspector.inspect(url, BRF, true);
      expect(result.inspected).toBe(true);
      expect(result.evidence.length).toBeGreaterThan(0);
    } finally {
      await closeServer(server);
    }
  }, 20000);

  it('inspekterar bara de FÖRSTA sidorna - identitetssignaler längre in i dokumentet hittas inte', async () => {
    const pdf = await buildPdf([
      'Sida ett.',
      'Sida tva.',
      'Sida tre.',
      'Sida fyra Org.nr 757200-9186',
    ]);
    const { server, url } = await startTestServer(pdf);
    try {
      const result = await inspector.inspect(url, BRF, true);
      expect(result.inspected).toBe(true);
      expect(
        result.evidence.some(
          (e) =>
            e.type === IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
        ),
      ).toBe(false);
    } finally {
      await closeServer(server);
    }
  }, 20000);

  it('ger inspected:false (inte en krasch) för en ogiltig "PDF"', async () => {
    const { server, url } = await startTestServer(
      Buffer.from('<html>inte en pdf</html>'),
      'application/pdf',
    );
    try {
      const result = await inspector.inspect(url, BRF, true);
      expect(result.inspected).toBe(false);
      expect(result.evidence).toEqual([]);
      expect(result.failureReason).toContain('INVALID_PDF');
    } finally {
      await closeServer(server);
    }
  });

  it('ger inspected:false (inte en krasch) när hämtningen blockeras av SSRF-skyddet', async () => {
    // Ingen allowLoopbackForTests - localhost/127.0.0.1 ska blockeras precis
    // som i produktion.
    const result = await inspector.inspect('http://127.0.0.1:1/dok.pdf', BRF);
    expect(result.inspected).toBe(false);
    expect(result.evidence).toEqual([]);
    expect(result.failureReason).toBe('FORBIDDEN_URL');
  });

  // BRF-033 F: explicit dokumentperiod vinner alltid för evidensen, men en
  // avvikelse mot kandidatens suggestedFiscalYear ska kunna observeras/
  // rapporteras via PdfIdentityResult.yearConflict - utan att automatiskt
  // lösas eller kräva någon datamodellsändring.
  it('F: yearConflict sätts när dokumentets explicita period skiljer sig från suggestedFiscalYear - perioden vinner för evidensen', async () => {
    const pdf = await buildPdf([
      'Årsredovisning Org.nr 757200-9186 2024-01-01 – 2024-12-31',
    ]);
    const { server, url } = await startTestServer(pdf);
    try {
      const result = await inspector.inspect(url, BRF, true, 2025);
      expect(result.inspected).toBe(true);
      expect(result.yearConflict).toEqual({
        documentYear: 2024,
        suggestedFiscalYear: 2025,
      });
      const yearEvidence = result.evidence.find(
        (e) => e.type === IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      );
      expect(yearEvidence?.detail).toBe('2024');
    } finally {
      await closeServer(server);
    }
  }, 20000);

  // BRF-033 DEL 6-7: bevisar att OCR-fallbacken FAKTISKT kör riktig
  // tesseract.js-OCR (inte bara wiring) mot en genuint bildbaserad "skannad"
  // PDF (samma testfixtur som ocr.service.integration.spec.ts redan
  // använder för BRF-021B2) och att den producerade texten går hela vägen
  // till identity/type/year-evidens. Riktig OCR tar reell tid (sekunder).
  it('OCR-fallback: en helt bildbaserad "skannad" PDF ger ändå identitets-/typ-/årsevidens via OCR', async () => {
    const pdf = await buildScannedPdf([
      [
        'Årsredovisning',
        'HSB Brf Kallkallan i Goteborg',
        'Org.nr 757200-9186',
        '2024-01-01 - 2024-12-31',
      ],
    ]);
    const { server, url } = await startTestServer(pdf);
    try {
      const result = await inspector.inspect(url, BRF, true);
      expect(result.inspected).toBe(true);
      expect(result.ocrFallback?.attempted).toBe(true);
      expect(result.ocrFallback?.used).toBe(true);
      expect(result.ocrFallback?.pagesProcessed).toBe(1);

      const types = result.evidence.map((e) => e.type);
      expect(types).toContain(
        IdentityEvidenceType.ORGANISATION_NUMBER_IN_DOCUMENT,
      );
      expect(types).toContain(IdentityEvidenceType.DOCUMENT_TYPE_MATCH);
      const yearEvidence = result.evidence.find(
        (e) => e.type === IdentityEvidenceType.DOCUMENT_YEAR_MATCH,
      );
      expect(yearEvidence?.detail).toBe('2024');
    } finally {
      await closeServer(server);
    }
  }, 60000);

  it('OCR-fallback triggas INTE när den vanliga textextraktionen redan gav godkänd text', async () => {
    const pdf = await buildPdf([
      'HSB Brf Kallkallan i Goteborg Arsredovisning 2025 Org.nr 757200-9186 - detta ar en fullstandig textbaserad sida med gott om innehall for att klassificeras som TEXT_LAYER_GOOD.',
    ]);
    const { server, url } = await startTestServer(pdf);
    try {
      const result = await inspector.inspect(url, BRF, true);
      expect(result.inspected).toBe(true);
      expect(result.ocrFallback).toBeUndefined();
    } finally {
      await closeServer(server);
    }
  }, 20000);

  it('F2: ingen yearConflict när suggestedFiscalYear matchar den explicita perioden', async () => {
    const pdf = await buildPdf([
      'Årsredovisning Org.nr 757200-9186 2024-01-01 – 2024-12-31',
    ]);
    const { server, url } = await startTestServer(pdf);
    try {
      const result = await inspector.inspect(url, BRF, true, 2024);
      expect(result.yearConflict).toBeUndefined();
    } finally {
      await closeServer(server);
    }
  }, 20000);
});
