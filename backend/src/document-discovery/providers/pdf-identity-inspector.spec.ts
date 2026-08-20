import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { IdentityEvidenceType } from '../../../generated/prisma/client';
import { SafeHttpClient } from '../safe-fetch/safe-http-client';
import {
  PdfIdentityInspector,
  buildPdfTextEvidence,
} from './pdf-identity-inspector';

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
});
