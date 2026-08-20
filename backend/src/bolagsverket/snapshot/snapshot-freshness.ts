/**
 * BRF-005D: presentations-/derived state för hur "färsk" en
 * `BolagsverketOrganisation`-snapshot är, baserat enbart på `fetchedAt`.
 * Ingen automatisk API-körning triggas av detta i denna sprint - rent
 * beräknat UI-läge.
 *
 * Gränser valda utifrån att Bolagsverkets organisationsdata (namn, adress,
 * organisationsform m.m.) ändras sällan för en BRF - en daglig/veckovis
 * omhämtning vore onödig belastning utan motsvarande nytta. 30/90 dagar ger
 * en rimlig avvägning: en snapshot äldre än en månad kan ändå vara aktuell,
 * men är värd att flagga; äldre än ett kvartal bör prioriteras för
 * uppdatering.
 */
export const SNAPSHOT_FRESHNESS_THRESHOLDS_DAYS = {
  /** fetchedAt inom detta antal dagar räknas som FRESH. */
  fresh: 30,
  /** fetchedAt inom detta antal dagar (men äldre än `fresh`) räknas som NEEDS_UPDATE. Äldre än detta -> OLD. */
  needsUpdate: 90,
} as const;

export type SnapshotFreshness = 'FRESH' | 'NEEDS_UPDATE' | 'OLD';

export function classifySnapshotFreshness(
  fetchedAt: Date,
  now: Date = new Date(),
): SnapshotFreshness {
  const ageDays = (now.getTime() - fetchedAt.getTime()) / (1000 * 60 * 60 * 24);
  if (ageDays <= SNAPSHOT_FRESHNESS_THRESHOLDS_DAYS.fresh) return 'FRESH';
  if (ageDays <= SNAPSHOT_FRESHNESS_THRESHOLDS_DAYS.needsUpdate) {
    return 'NEEDS_UPDATE';
  }
  return 'OLD';
}
