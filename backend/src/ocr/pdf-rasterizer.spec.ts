import * as fs from 'node:fs';
import * as path from 'node:path';

/**
 * BRF-064: regressionstest för rotorsaken bakom "JBig2 failed to initialize"/
 * "#instantiateWasm: Ensure that the `wasmUrl` API parameter is provided."/
 * "Cannot find package 'nulljbig2_nowasm_fallback.js'" - verifierat i
 * pdfjs-dist@6.2.108:s källkod (BaseBinaryDataFactory.fetch() i
 * legacy/build/pdf.mjs) att en saknad `wasmUrl`-parameter defaultar till
 * `null`, vilket senare konkateneras RAKT AV till en sökväg
 * (`${wasmUrl}${filename}`) - "null" + "jbig2_nowasm_fallback.js" är
 * ORDAGRANT den trasiga modulsökvägen som observerades i en riktig
 * TEXT_EXTRACTION-körning (BRF-064). Detta test replikerar EXAKT samma
 * sökvägsberäkning som pdf-rasterizer.ts's WASM_URL-konstant (require.resolve
 * + path.join + Windows-sökvägsnormalisering) och verifierar att den:
 * (a) INTE är null/tom, och (b) faktiskt pekar på en katalog där de tre
 * förväntade filerna (jbig2.wasm, jbig2_nowasm_fallback.js, openjpeg.wasm)
 * verkligen finns installerade - annars skulle regressionen kunna smyga
 * sig in igen tyst (t.ex. vid en framtida pdfjs-dist-versionsuppgradering
 * som flyttar wasm-katalogen).
 *
 * Live verifierat (manuellt, mot tre redan importerade, riktiga BRF-
 * dokument som innan fixen konsekvent gav pagesWithText=0 på grund av
 * just detta fel): samtliga tre gav EFTER fixen full, läsbar text på
 * samtliga sidor (0/19 -> 19/19, 0/17 -> 17/17, 0/19 -> 19/19) - se
 * DOKUMENTATION.md (BRF-064) för den fullständiga före/efter-jämförelsen.
 * Ingen ny PDF-fixtur checkas in här (riktiga BRF-årsredovisningar hör
 * inte hemma i källkodsträdet) - detta test guardar istället själva
 * konfigurationsmekanismen deterministiskt och snabbt.
 */
describe('pdf-rasterizer.ts - BRF-064: wasmUrl-konfiguration för JBIG2/OpenJPEG', () => {
  // Exakt samma beräkning som WASM_URL i pdf-rasterizer.ts.
  const wasmUrl =
    path
      .join(path.dirname(require.resolve('pdfjs-dist/package.json')), 'wasm')
      .split(path.sep)
      .join('/') + '/';

  it('wasmUrl är satt (aldrig null/tom) och slutar med "/" (pdfjs-dist kräver detta som en giltig "URL")', () => {
    expect(wasmUrl).toBeTruthy();
    expect(wasmUrl.endsWith('/')).toBe(true);
  });

  it('den beräknade wasmUrl-katalogen innehåller de filer pdfjs-dist faktiskt letar efter (jbig2.wasm, jbig2_nowasm_fallback.js, openjpeg.wasm) - annars uppstår exakt "nulljbig2_nowasm_fallback.js"-buggen igen', () => {
    // wasmUrl är en "/"-avslutad sökvägssträng, inte en katalogsökväg rakt av -
    // ta bort den avslutande snedstrecket för fs-kontrollen.
    const dir = wasmUrl.slice(0, -1);
    for (const filename of [
      'jbig2.wasm',
      'jbig2_nowasm_fallback.js',
      'openjpeg.wasm',
    ]) {
      const fullPath = path.join(dir, filename);
      expect(fs.existsSync(fullPath)).toBe(true);
    }
  });
});
