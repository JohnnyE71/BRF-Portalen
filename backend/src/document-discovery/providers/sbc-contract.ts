/**
 * BRF-020A3: rent, testbart lager för SBC:s ("hemsida.sbc.se") publika
 * webbplatts-API - inget nätverksanrop här, bara URL-igenkänning och
 * defensiv parsing av redan hämtat JSON-svar. Kontraktet verifierades
 * live mot Brf Galeasen Linnéstaden och Skintebodalens Brf i denna sprint;
 * se DOKUMENTATION.md för fullständiga fynd.
 *
 * VIKTIGT (rotorsaken till det tidigare observerade HTTP 500-felet):
 * `downloadUrl`-fälten från documents-with-folders-API:et är RELATIVA
 * sökvägar som SBC:s egen frontend slår ihop med `config.loginUrl` (t.ex.
 * "hemma.sbc.se") - INTE med värden man hämtade config/dokumentlistan
 * från ("hemsida.sbc.se"). Detta bekräftades genom att läsa SBC:s egen
 * publika Angular-bundle (`downloadBaseUrl = "//" + configService.config.loginUrl`).
 */

export const SBC_HOSTED_WEBSITE_HOSTNAME = 'hemsida.sbc.se';

/** True endast för EXAKT värdnamnsmatch - ingen endsWith/substring-gissning. */
export function isSbcHostedUrl(url: string): boolean {
  try {
    return new URL(url).hostname === SBC_HOSTED_WEBSITE_HOSTNAME;
  } catch {
    return false;
  }
}

/** Slug = första sökvägssegmentet, t.ex. "/brf-galeasen-linnestaden" -> "brf-galeasen-linnestaden". */
export function extractSbcSlug(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== SBC_HOSTED_WEBSITE_HOSTNAME) return null;
    const segment = parsed.pathname.split('/').filter(Boolean)[0];
    return segment && segment.length > 0 ? segment : null;
  } catch {
    return null;
  }
}

export function buildSbcConfigUrl(slug: string): string {
  return `https://${SBC_HOSTED_WEBSITE_HOSTNAME}/api/public/website/configs/${encodeURIComponent(slug)}`;
}

export function buildSbcDocumentsUrl(clientId: string | number): string {
  return `https://${SBC_HOSTED_WEBSITE_HOSTNAME}/api/public/website/documents-with-folders/${encodeURIComponent(String(clientId))}`;
}

export interface SbcConfigData {
  clientId: string;
  clientName: string | null;
  loginUrl: string | null;
  organisationNumber: string | null;
  address: string | null;
  zip: string | null;
  town: string | null;
}

/**
 * Defensiv - gissar inget fält som saknas/har fel typ. Returnerar `null` om
 * `data.clientId` saknas (det enda strikt obligatoriska fältet för att
 * kunna gå vidare till dokumentlistan).
 */
export function parseSbcConfigResponse(json: unknown): SbcConfigData | null {
  if (!json || typeof json !== 'object') return null;
  const data = (json as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;

  const clientId = d.clientId;
  if (
    (typeof clientId !== 'string' && typeof clientId !== 'number') ||
    clientId === ''
  ) {
    return null;
  }

  const summary = d.summary as Record<string, unknown> | undefined;
  const clientInfo = summary?.clientInfo as Record<string, unknown> | undefined;

  const asString = (v: unknown): string | null =>
    typeof v === 'string' && v.trim().length > 0 ? v : null;

  return {
    clientId: String(clientId),
    clientName: asString(d.clientName),
    loginUrl: asString(d.loginUrl),
    organisationNumber: asString(clientInfo?.identifier),
    address: asString(clientInfo?.address),
    zip: asString(clientInfo?.zip),
    town: asString(clientInfo?.town),
  };
}

export interface SbcDocumentFile {
  filename: string;
  /** Mappnamn om filen låg i en mapp, annars null (standaloneFiles). */
  folderName: string | null;
  /** Relativ sökväg exakt som den kom från API:et - INTE en fullständig URL. */
  relativeDownloadUrl: string;
}

/**
 * Plattar ut folders + filesInFolders + standaloneFiles till en enkel lista.
 * Ignorerar filer med saknad filename/downloadUrl istället för att kasta -
 * ett enskilt trasigt fält ska inte förlora hela listan.
 */
export function parseSbcDocumentsResponse(json: unknown): SbcDocumentFile[] {
  if (!json || typeof json !== 'object') return [];
  const data = (json as { data?: unknown }).data;
  if (!data || typeof data !== 'object') return [];
  const d = data as Record<string, unknown>;

  const folders = Array.isArray(d.folders) ? d.folders : [];
  const folderNameById = new Map<string | number, string>();
  for (const f of folders) {
    if (
      f &&
      typeof f === 'object' &&
      'id' in f &&
      typeof (f as Record<string, unknown>).name === 'string'
    ) {
      const id = (f as Record<string, unknown>).id as string | number;
      folderNameById.set(id, (f as Record<string, unknown>).name as string);
    }
  }

  const result: SbcDocumentFile[] = [];

  const filesInFolders = Array.isArray(d.filesInFolders)
    ? d.filesInFolders
    : [];
  for (const file of filesInFolders) {
    if (!file || typeof file !== 'object') continue;
    const f = file as Record<string, unknown>;
    if (typeof f.filename !== 'string' || typeof f.downloadUrl !== 'string') {
      continue;
    }
    const folderId = f.folderId as string | number | undefined;
    result.push({
      filename: f.filename,
      folderName:
        folderId !== undefined
          ? (folderNameById.get(folderId)?.trim() ?? null)
          : null,
      relativeDownloadUrl: f.downloadUrl,
    });
  }

  const standaloneFiles = Array.isArray(d.standaloneFiles)
    ? d.standaloneFiles
    : [];
  for (const file of standaloneFiles) {
    if (!file || typeof file !== 'object') continue;
    const f = file as Record<string, unknown>;
    if (typeof f.filename !== 'string' || typeof f.downloadUrl !== 'string') {
      continue;
    }
    result.push({
      filename: f.filename,
      folderName: null,
      relativeDownloadUrl: f.downloadUrl,
    });
  }

  return result;
}

/**
 * Slår ihop `config.loginUrl` (t.ex. "hemma.sbc.se") med en relativ
 * downloadUrl till en fullständig, absolut https-URL. Returnerar `null` om
 * loginUrl saknas eller om downloadUrl inte är en sökvägs-relativ länk
 * (t.ex. redan absolut eller protokollrelativ) - gissar aldrig en bas.
 */
export function resolveSbcDownloadUrl(
  loginUrl: string | null,
  relativeDownloadUrl: string,
): string | null {
  if (!loginUrl) return null;
  // Kräver EXAKT en inledande "/" - en protokollrelativ URL ("//host/...")
  // skulle annars låta downloadUrl-fältet peka mot en HELT ANNAN värd än
  // loginUrl när den slås ihop med new URL(), vilket vore att gissa/lita på
  // en obekräftad bas.
  if (
    !relativeDownloadUrl.startsWith('/') ||
    relativeDownloadUrl.startsWith('//')
  ) {
    return null;
  }
  try {
    const url = new URL(relativeDownloadUrl, `https://${loginUrl}`);
    if (url.hostname !== loginUrl) return null;
    return url.toString();
  } catch {
    return null;
  }
}
