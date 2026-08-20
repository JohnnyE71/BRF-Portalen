import {
  IdentityConfidence,
  IdentityEvidenceType,
} from '../../../generated/prisma/client';
import { allabrfConnector } from './allabrf-connector';
import { BrfForExternalSourceConnector } from './source-connector.interface';

/**
 * Syntetiskt HTML-fixture som återger den STRUKTUR (inte det verkliga
 * innehållet) som verifierades mot 5 riktiga allabrf.se-sidor vid research
 * (BRF-015 DEL B): en <table> vars första rad är ["Förening", <namn>],
 * följt av rader för Organisationsnr/Registreringsår/Kommun/Antal
 * lägenheter/Antal följare/Senast uppdaterad.
 */
function buildAllabrfHtml(overrides: {
  name?: string;
  organisationNumber?: string;
  apartmentCount?: string;
}): string {
  const name = overrides.name ?? 'BRF Exempel';
  const orgNumber = overrides.organisationNumber ?? '757201-7684';
  const apartmentCount = overrides.apartmentCount ?? '131';
  return `<html><body>
    <table>
      <tr><td>Förening</td><td>${name}</td></tr>
      <tr><td>Organisationsnr</td><td>${orgNumber}</td></tr>
      <tr><td>Registreringsår</td><td>1941</td></tr>
      <tr><td>Kommun</td><td>Göteborg</td></tr>
      <tr><td>Antal lägenheter</td><td>${apartmentCount}</td></tr>
      <tr><td>Antal följare</td><td>39</td></tr>
      <tr><td>Senast uppdaterad</td><td>08 maj 2024</td></tr>
    </table>
    <aside class="menu"><p>Sitter du i styrelsen? Byt förvaltare hos oss!</p></aside>
  </body></html>`;
}

const brf: BrfForExternalSourceConnector = {
  id: 'brf-1',
  name: 'Brf Exempel',
  organisationNumber: '757201-7684',
  website: null,
  municipality: 'Göteborg',
  correspondenceStreet: null,
};

describe('allabrfConnector.matches', () => {
  it('matchar allabrf.se-domäner (med eller utan www)', () => {
    expect(allabrfConnector.matches('https://www.allabrf.se/brf-exempel')).toBe(
      true,
    );
    expect(allabrfConnector.matches('https://allabrf.se/brf-exempel')).toBe(
      true,
    );
  });

  it('matchar inte andra domäner', () => {
    expect(allabrfConnector.matches('https://www.hemnet.se/brf-exempel')).toBe(
      false,
    );
  });

  it('hanterar ogiltig URL utan att kasta', () => {
    expect(allabrfConnector.matches('inte-en-url')).toBe(false);
  });
});

describe('allabrfConnector.identify', () => {
  it('exakt org.nr i den strukturerade tabellen -> VERY_HIGH', () => {
    const html = buildAllabrfHtml({ organisationNumber: '757201-7684' });
    const result = allabrfConnector.identify(
      html,
      'https://www.allabrf.se/brf-exempel',
      brf,
    );

    expect(result.identityConfidence).toBe(IdentityConfidence.VERY_HIGH);
    expect(result.evidence).toContainEqual(
      expect.objectContaining({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_ON_PAGE,
      }),
    );
    expect(result.title).toBe('BRF Exempel');
  });

  it('annat org.nr i tabellen än BRF:ens eget -> CONFLICT (starkare signal än fri text)', () => {
    const html = buildAllabrfHtml({ organisationNumber: '716409-5791' });
    const result = allabrfConnector.identify(
      html,
      'https://www.allabrf.se/annan-brf',
      brf,
    );

    expect(result.identityConfidence).toBe(IdentityConfidence.CONFLICT);
    expect(result.evidence).toContainEqual(
      expect.objectContaining({
        type: IdentityEvidenceType.ORGANISATION_NUMBER_CONFLICT,
      }),
    );
  });

  it('reklamtexten om att byta förvaltare ger inga falska evidenssignaler', () => {
    const html = buildAllabrfHtml({});
    const result = allabrfConnector.identify(
      html,
      'https://www.allabrf.se/brf-exempel',
      brf,
    );
    expect(
      result.evidence.every(
        (e) => e.type !== IdentityEvidenceType.OFFICIAL_MANAGER_DOMAIN,
      ),
    ).toBe(true);
  });
});

describe('allabrfConnector.extractFields', () => {
  it('extraherar lägenhetsantal från den strukturerade tabellen', () => {
    const html = buildAllabrfHtml({ apartmentCount: '97' });
    const result = allabrfConnector.extractFields(
      html,
      'https://www.allabrf.se/brf-exempel',
    );

    expect(result.fields).toEqual([
      { fieldName: 'APARTMENT_COUNT', rawValue: '97' },
    ]);
  });

  it('extraherar INTE MANAGING_AGENT från förvaltar-reklamen (medvetet - se filkommentar)', () => {
    const html = buildAllabrfHtml({});
    const result = allabrfConnector.extractFields(
      html,
      'https://www.allabrf.se/brf-exempel',
    );

    expect(result.fields.some((f) => f.fieldName === 'MANAGING_AGENT')).toBe(
      false,
    );
  });

  it('extraherar inget fält om faktatabellen saknas helt', () => {
    const html = '<html><body><p>Ingen tabell här.</p></body></html>';
    const result = allabrfConnector.extractFields(
      html,
      'https://www.allabrf.se/tom-sida',
    );
    expect(result.fields).toEqual([]);
  });
});
