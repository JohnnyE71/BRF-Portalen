import { classifyAddressShape } from '../address-shape';

/**
 * BRF-126 STEG 3 — ren klassificeringslogik (BRF-084A: hålls ALDRIG i samma
 * fil som ett `.pilot.cli.ts`-entrypoint, för att undvika att ett testimport
 * råkar exekvera skriptets `main()` som sidoeffekt).
 */
export type BlockingReason =
  | 'BOX'
  | 'CARE_OF'
  | 'MANAGER_ADDRESS'
  | 'NO_LANTMATERIET_MATCH'
  | 'SOURCE_CONFLICT'
  | 'SHARED_ADDRESS_RISK'
  | 'PROPERTY_COLLISION'
  | 'OTHER';

export const PRIORITY_ORDER: BlockingReason[] = [
  'BOX',
  'CARE_OF',
  'MANAGER_ADDRESS',
  'NO_LANTMATERIET_MATCH',
  'SOURCE_CONFLICT',
  'SHARED_ADDRESS_RISK',
  'PROPERTY_COLLISION',
  'OTHER',
];

export interface GroupARow {
  id: string;
  correspondenceCareOf: string | null;
  correspondenceStreet: string | null;
  correspondencePostalCode: string | null;
  correspondencePostalCity: string | null;
  municipality: string | null;
  paStatus: string | null;
  notes: string[] | null;
}

/**
 * Klassificerar VARFÖR en BRF (i grupp A - saknar karta OCH årsredovisning)
 * saknar en fysisk identitet. Återanvänder `classifyAddressShape()` rakt av
 * för BRF:er som ALDRIG kontrollerats (ingen `brf_physical_address`-rad).
 * För BRF:er som REDAN kontrollerats en gång (rad finns) tolkas den redan
 * lagrade, läsbara `notes`-texten (skriven av de befintliga guardarna
 * `shared-address-risk.ts`/`property-collision.ts`/`physical-identity-persistence.ts`)
 * - ingen ny extern kontroll görs, ingen gissning bortom vad som redan
 * bevisligen upptäcktes en gång.
 */
export function classifyBlockingReason(row: GroupARow): BlockingReason {
  if (!row.paStatus) {
    const shape = classifyAddressShape({
      careOf: row.correspondenceCareOf,
      street: row.correspondenceStreet,
      postalCode: row.correspondencePostalCode,
      postalCity: row.correspondencePostalCity,
    });
    if (shape === 'BOX_ADDRESS') return 'BOX';
    if (shape === 'CARE_OF_ADDRESS') return 'CARE_OF';
    if (shape === 'MANAGER_ADDRESS') return 'MANAGER_ADDRESS';
    // PHYSICAL_ADDRESS/POSTAL_ADDRESS/UNKNOWN som ALDRIG kontrollerats mot
    // Lantmäteriet - den mest träffande av de kvarvarande kategorierna.
    return 'NO_LANTMATERIET_MATCH';
  }
  const notesText = (row.notes ?? []).join(' | ').toLowerCase();
  if (notesText.includes('redan verified för')) return 'PROPERTY_COLLISION';
  if (notesText.includes('avvikande verifierad adress'))
    return 'SOURCE_CONFLICT';
  // "delad förvaltaradress"/"delas av N andra" - båda ordformerna
  // förekommer i shared-address-risk.ts:s faktiska anteckningstexter.
  if (
    (notesText.includes('delad') || notesText.includes('delas')) &&
    notesText.includes('adress')
  )
    return 'SHARED_ADDRESS_RISK';
  if (row.paStatus === 'CONFLICT') return 'SOURCE_CONFLICT';
  if (row.paStatus === 'CANDIDATE') return 'NO_LANTMATERIET_MATCH';
  if (row.paStatus === 'UNRESOLVED') return 'NO_LANTMATERIET_MATCH';
  return 'OTHER';
}
