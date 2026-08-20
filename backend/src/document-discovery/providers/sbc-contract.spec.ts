import {
  buildSbcConfigUrl,
  buildSbcDocumentsUrl,
  extractSbcSlug,
  isSbcHostedUrl,
  parseSbcConfigResponse,
  parseSbcDocumentsResponse,
  resolveSbcDownloadUrl,
} from './sbc-contract';

describe('isSbcHostedUrl', () => {
  it('känner igen hemsida.sbc.se', () => {
    expect(isSbcHostedUrl('https://hemsida.sbc.se/nagon-forening')).toBe(true);
  });

  it('känner INTE igen en annan/liknande värd (t.ex. ett försök till spoofing)', () => {
    expect(isSbcHostedUrl('https://hemsida.sbc.se.evil.invalid/x')).toBe(false);
    expect(isSbcHostedUrl('https://not-hemsida.sbc.se/x')).toBe(false);
    expect(isSbcHostedUrl('https://example-brf.invalid/')).toBe(false);
  });

  it('returnerar false för en ogiltig URL istället för att kasta', () => {
    expect(isSbcHostedUrl('inte-en-url')).toBe(false);
  });
});

describe('extractSbcSlug', () => {
  it('extraherar första sökvägssegmentet generellt (ingen hårdkodning)', () => {
    expect(
      extractSbcSlug('https://hemsida.sbc.se/nagon-helt-annan-forening'),
    ).toBe('nagon-helt-annan-forening');
  });

  it('returnerar null för root utan slug', () => {
    expect(extractSbcSlug('https://hemsida.sbc.se/')).toBeNull();
  });

  it('returnerar null om värden inte är hemsida.sbc.se', () => {
    expect(
      extractSbcSlug('https://example-brf.invalid/nagon-forening'),
    ).toBeNull();
  });
});

describe('buildSbcConfigUrl / buildSbcDocumentsUrl', () => {
  it('bygger korrekta, url-encodade endpoints', () => {
    expect(buildSbcConfigUrl('test-forening')).toBe(
      'https://hemsida.sbc.se/api/public/website/configs/test-forening',
    );
    expect(buildSbcDocumentsUrl(1234)).toBe(
      'https://hemsida.sbc.se/api/public/website/documents-with-folders/1234',
    );
  });
});

describe('parseSbcConfigResponse', () => {
  it('tolkar ett giltigt svar och extraherar alla kända fält', () => {
    const result = parseSbcConfigResponse({
      data: {
        clientId: 999,
        clientName: 'Test Bostadsrättsförening',
        loginUrl: 'hemma.sbc.se',
        summary: {
          clientInfo: {
            identifier: '1112223333',
            address: 'Testgatan 1',
            zip: '12345',
            town: 'Testköping',
          },
        },
      },
    });
    expect(result).toEqual({
      clientId: '999',
      clientName: 'Test Bostadsrättsförening',
      loginUrl: 'hemma.sbc.se',
      organisationNumber: '1112223333',
      address: 'Testgatan 1',
      zip: '12345',
      town: 'Testköping',
    });
  });

  it('returnerar null om clientId saknas', () => {
    expect(
      parseSbcConfigResponse({ data: { clientName: 'Utan id' } }),
    ).toBeNull();
  });

  it('returnerar null om data-fältet saknas', () => {
    expect(parseSbcConfigResponse({ meta: {} })).toBeNull();
  });

  it('returnerar null för ogiltig/oväntad indata utan att kasta', () => {
    expect(parseSbcConfigResponse(null)).toBeNull();
    expect(parseSbcConfigResponse('sträng')).toBeNull();
    expect(parseSbcConfigResponse(42)).toBeNull();
  });

  it('gissar inga saknade underfält - returnerar null för dem istället för tomma strängar', () => {
    const result = parseSbcConfigResponse({ data: { clientId: 1 } });
    expect(result).toEqual({
      clientId: '1',
      clientName: null,
      loginUrl: null,
      organisationNumber: null,
      address: null,
      zip: null,
      town: null,
    });
  });
});

describe('parseSbcDocumentsResponse', () => {
  it('plattar ut folders+filesInFolders+standaloneFiles och matchar mappnamn per fil', () => {
    const result = parseSbcDocumentsResponse({
      data: {
        folders: [{ id: 1, name: 'Årsredovisningar', parentFolderId: 0 }],
        filesInFolders: [
          {
            filename: 'Årsredovisning 2024.pdf',
            folderId: 1,
            downloadUrl: '/scripts/php/download.php?id=1&file=abc',
          },
        ],
        standaloneFiles: [
          {
            filename: 'Stadgar.pdf',
            downloadUrl: '/scripts/php/download.php?id=2&file=def',
          },
        ],
      },
    });
    expect(result).toEqual([
      {
        filename: 'Årsredovisning 2024.pdf',
        folderName: 'Årsredovisningar',
        relativeDownloadUrl: '/scripts/php/download.php?id=1&file=abc',
      },
      {
        filename: 'Stadgar.pdf',
        folderName: null,
        relativeDownloadUrl: '/scripts/php/download.php?id=2&file=def',
      },
    ]);
  });

  it('returnerar tom lista för en tom dokumentstruktur', () => {
    expect(
      parseSbcDocumentsResponse({
        data: { folders: [], filesInFolders: [], standaloneFiles: [] },
      }),
    ).toEqual([]);
  });

  it('returnerar tom lista för ogiltig/oväntad indata utan att kasta', () => {
    expect(parseSbcDocumentsResponse(null)).toEqual([]);
    expect(parseSbcDocumentsResponse({})).toEqual([]);
  });

  it('hoppar över enskilda filer som saknar filename/downloadUrl istället för att kasta', () => {
    const result = parseSbcDocumentsResponse({
      data: {
        folders: [],
        filesInFolders: [],
        standaloneFiles: [
          { filename: 'Giltig.pdf', downloadUrl: '/x?id=1&file=a' },
          { filename: 'Trasig utan downloadUrl.pdf' },
          { downloadUrl: '/x?id=2&file=b' },
        ],
      },
    });
    expect(result).toEqual([
      {
        filename: 'Giltig.pdf',
        folderName: null,
        relativeDownloadUrl: '/x?id=1&file=a',
      },
    ]);
  });
});

describe('resolveSbcDownloadUrl', () => {
  it('slår ihop loginUrl och en relativ downloadUrl till en fullständig https-URL', () => {
    expect(
      resolveSbcDownloadUrl(
        'hemma.sbc.se',
        '/scripts/php/download.php?id=1&file=abc',
      ),
    ).toBe('https://hemma.sbc.se/scripts/php/download.php?id=1&file=abc');
  });

  it('returnerar null om loginUrl saknas - gissar aldrig en bas', () => {
    expect(
      resolveSbcDownloadUrl(null, '/scripts/php/download.php?id=1&file=abc'),
    ).toBeNull();
  });

  it('returnerar null om downloadUrl inte är sökvägs-relativ', () => {
    expect(
      resolveSbcDownloadUrl('hemma.sbc.se', 'https://helt-annan.invalid/x'),
    ).toBeNull();
    expect(
      resolveSbcDownloadUrl('hemma.sbc.se', '//helt-annan.invalid/x'),
    ).toBeNull();
  });
});
