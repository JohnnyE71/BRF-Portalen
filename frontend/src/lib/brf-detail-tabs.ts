/**
 * BRF-142 — central definition av BRF-detaljsidans flikar. En enda källa
 * för navigation/URL/aktivt-tillstånd/counts, i stället för separat logik
 * på flera ställen (BRF-116B:s `BrfSectionNav` var bara ankarnavigation -
 * denna modul äger dessutom vilken flik som är AKTIV och hur den härleds
 * ur URL:en).
 *
 * `legacyHashId` är den gamla ankar-id:n (`#sektion-X`, BRF-116B) - bevarad
 * här ENDAST för bakåtkompatibel mappning (STEG 11), aldrig använd för
 * något annat syfte. Gamla interna länkar (`#sektion-historik` m.fl.)
 * fortsätter fungera genom `resolveInitialTab()`.
 */

export type BrfDetailTabId =
  | "overview"
  | "documents"
  | "board"
  | "contacts"
  | "sources"
  | "manager"
  | "telecom"
  | "metrics"
  | "physicalIdentity"
  | "registerData"
  | "history";

export interface BrfDetailTabDef {
  id: BrfDetailTabId;
  label: string;
  /** BRF-116B:s gamla ankar-id - används ENDAST för bakåtkompatibel `#hash`-mappning. */
  legacyHashId: string;
}

export const BRF_DETAIL_TABS: readonly BrfDetailTabDef[] = [
  { id: "overview", label: "Översikt", legacyHashId: "sektion-oversikt" },
  { id: "documents", label: "Dokument", legacyHashId: "sektion-arsredovisning" },
  { id: "board", label: "Styrelse", legacyHashId: "sektion-styrelse-kontakt" },
  { id: "contacts", label: "Kontakt", legacyHashId: "sektion-kontakt" },
  { id: "sources", label: "Webbplats & källor", legacyHashId: "sektion-webbkalla" },
  { id: "manager", label: "Förvaltare", legacyHashId: "sektion-forvaltare" },
  { id: "telecom", label: "TV & bredband", legacyHashId: "sektion-tv-bredband" },
  { id: "metrics", label: "Nyckeltal", legacyHashId: "sektion-arsredovisningsdata" },
  { id: "physicalIdentity", label: "Fysisk identitet", legacyHashId: "sektion-fysisk-identitet" },
  // BRF-141: läsorienterad vy över RÅ källdata (Bolagsverket/SCB/Lantmäteriet) -
  // skild från "Fysisk identitet" (bearbetad identity/review-arbetsyta) och
  // Översikt (canonical sammanfattning). Visar ALDRIG en count (STEG 25) -
  // de tre källorna är fasta kategorier, inte en räknad datamängd.
  { id: "registerData", label: "Registerdata", legacyHashId: "sektion-registerdata" },
  { id: "history", label: "Historik", legacyHashId: "sektion-historik" },
] as const;

export const DEFAULT_BRF_DETAIL_TAB: BrfDetailTabId = "overview";

const TAB_IDS: ReadonlySet<string> = new Set(BRF_DETAIL_TABS.map((t) => t.id));
const HASH_TO_TAB: ReadonlyMap<string, BrfDetailTabId> = new Map(
  BRF_DETAIL_TABS.map((t) => [t.legacyHashId, t.id]),
);

export function isBrfDetailTabId(value: string | null | undefined): value is BrfDetailTabId {
  return typeof value === "string" && TAB_IDS.has(value);
}

/**
 * STEG 10/11 - en enda, ren funktion som avgör vilken flik sidan ska öppna
 * med. Prioritetsordning: (1) giltig `?tab=`-query-parameter, (2) ett
 * gammalt `#sektion-X`-ankare (bakåtkompatibilitet), (3) default (Översikt).
 * En OGILTIG `tab`-parameter faller alltid säkert tillbaka till default -
 * gissar aldrig, hittar aldrig på en flik som inte finns.
 */
export function resolveInitialTab(
  tabParam: string | null | undefined,
  hash: string | null | undefined,
): BrfDetailTabId {
  if (isBrfDetailTabId(tabParam)) return tabParam;
  const normalizedHash = hash?.replace(/^#/, "") ?? null;
  if (normalizedHash) {
    const mapped = HASH_TO_TAB.get(normalizedHash);
    if (mapped) return mapped;
  }
  return DEFAULT_BRF_DETAIL_TAB;
}

/** STEG 7: count > 0 visas som "(N)"; count 0 eller null (ej laddat än) visas inte alls. */
export function formatTabLabel(label: string, count: number | null | undefined): string {
  if (count === null || count === undefined || count <= 0) return label;
  return `${label} (${count})`;
}
