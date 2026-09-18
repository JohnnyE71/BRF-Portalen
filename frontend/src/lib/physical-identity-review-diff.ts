import type { PhysicalIdentity } from "./api";

/**
 * BRF-133 STEG 6/7 — visar ENDAST det som faktiskt skiljer mellan aktuell
 * och föreslagen identitet, i vanlig svenska, aldrig en rå JSON-dump.
 * Ren funktion (ingen React/DOM), testbar via `node --test`.
 */
function fmtCoord(c: { lat: number; lng: number } | null): string {
  return c ? `${c.lat.toFixed(5)}, ${c.lng.toFixed(5)}` : "okänd";
}

function fmtYesNo(v: boolean | null): string {
  if (v === null) return "okänt";
  return v ? "ja" : "nej";
}

export function computeIdentityDiffLines(current: PhysicalIdentity, proposed: PhysicalIdentity): string[] {
  const lines: string[] = [];

  if (current.status !== proposed.status) {
    lines.push(`Status: ${current.status} → ${proposed.status}`);
  }
  if (current.properties.length !== proposed.properties.length) {
    lines.push(`Fastigheter: ${current.properties.length} → ${proposed.properties.length}`);
  }
  if (current.buildings.length !== proposed.buildings.length) {
    lines.push(`Byggnader: ${current.buildings.length} → ${proposed.buildings.length}`);
  }

  // BRF-139 STEG 11 — den vanligaste OPEN-diffen (byggnadstillägg,
  // huvudsakligen från BRF-127/130s attributberikning) rapporterades
  // tidigare ENDAST som en aggregerad "Byggnader: N → M"-rad - operatören
  // kunde inte se VILKEN byggnad som tillkommit/försvunnit eller dess egna
  // attribut, en konkret informationslucka som hindrade ett grundat beslut.
  const currentBuildingIds = new Set(current.buildings.map((b) => b.objectId));
  const proposedBuildingIds = new Set(proposed.buildings.map((b) => b.objectId));
  for (const nb of proposed.buildings) {
    if (currentBuildingIds.has(nb.objectId)) continue;
    lines.push(
      `Ny byggnad i förslaget (${nb.objectId.slice(0, 8)}…): huvudbyggnad ${fmtYesNo(nb.isMainBuilding)}, byggår ${nb.constructionYear ?? "okänt"}, koordinat ${fmtCoord(nb.centroid)}`,
    );
  }
  for (const ob of current.buildings) {
    if (proposedBuildingIds.has(ob.objectId)) continue;
    lines.push(
      `Byggnad saknas i förslaget (${ob.objectId.slice(0, 8)}…): var huvudbyggnad ${fmtYesNo(ob.isMainBuilding)}, byggår ${ob.constructionYear ?? "okänt"}`,
    );
  }

  const currentPropertyIds = new Set(current.properties.map((p) => p.objectId));
  const proposedPropertyIds = new Set(proposed.properties.map((p) => p.objectId));
  for (const np of proposed.properties) {
    if (currentPropertyIds.has(np.objectId)) continue;
    lines.push(`Ny fastighet i förslaget: ${np.designation ?? np.objectId}`);
  }
  for (const op of current.properties) {
    if (proposedPropertyIds.has(op.objectId)) continue;
    lines.push(`Fastighet saknas i förslaget: ${op.designation ?? op.objectId}`);
  }

  const currentById = new Map(current.buildings.map((b) => [b.objectId, b]));
  for (const nb of proposed.buildings) {
    const ob = currentById.get(nb.objectId);
    if (!ob) continue;
    if (ob.isMainBuilding !== nb.isMainBuilding) {
      lines.push(`Byggnad ${nb.objectId.slice(0, 8)}…: huvudbyggnad ${fmtYesNo(ob.isMainBuilding)} → ${fmtYesNo(nb.isMainBuilding)}`);
    }
    if (ob.constructionYear !== nb.constructionYear) {
      lines.push(`Byggnad ${nb.objectId.slice(0, 8)}…: byggår ${ob.constructionYear ?? "okänt"} → ${nb.constructionYear ?? "okänt"}`);
    }
    const oc = ob.centroid ? `${ob.centroid.lat},${ob.centroid.lng}` : null;
    const nc = nb.centroid ? `${nb.centroid.lat},${nb.centroid.lng}` : null;
    if (oc !== nc) {
      lines.push(`Byggnad ${nb.objectId.slice(0, 8)}…: koordinat ${fmtCoord(ob.centroid)} → ${fmtCoord(nb.centroid)}`);
    }
  }

  const currentPropById = new Map(current.properties.map((p) => [p.objectId, p]));
  for (const np of proposed.properties) {
    const op = currentPropById.get(np.objectId);
    if (!op) continue;
    const oc = op.centroid ? `${op.centroid.lat},${op.centroid.lng}` : null;
    const nc = np.centroid ? `${np.centroid.lat},${np.centroid.lng}` : null;
    if (oc !== nc) {
      lines.push(`Fastighet ${np.designation ?? np.objectId}: koordinat ${fmtCoord(op.centroid)} → ${fmtCoord(np.centroid)}`);
    }
  }

  return lines.length > 0 ? lines : ["Ingen skillnad kunde härledas mellan aktuell och föreslagen identitet."];
}
