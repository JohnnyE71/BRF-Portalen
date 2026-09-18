#!/usr/bin/env bash
# BRF-119 STEG 9/10/12: kör den kontrollerade 100-BRF-populationen SEKVENTIELLT
# (ingen parallellisering) mot den redan byggda, degraderingsskyddade
# POST /physical-identity/verify-endpointen. Loggar per-BRF utfall, HTTP-status,
# svarstid och (om relevant) felorsak till en JSONL-fil för senare analys.
# Stannar automatiskt efter exakt de rader som finns i input-filen (100 st) -
# ingen automatisk fortsättning till en bredare population.
set -euo pipefail

INPUT="${1:?Usage: run-brf-119-population.sh <ids-file> <output-jsonl>}"
OUTPUT="${2:?Usage: run-brf-119-population.sh <ids-file> <output-jsonl>}"
API_URL="${API_URL:-http://localhost:4100}"
DELAY_SECONDS="${DELAY_SECONDS:-0.3}"

: > "$OUTPUT"
i=0
total=$(wc -l < "$INPUT")
started_at=$(date -u +%s)

while IFS='|' read -r id name municipality; do
  i=$((i+1))
  t0=$(date +%s.%N)
  body=$(curl -s -X POST "$API_URL/brfs/$id/physical-identity/verify" -w $'\n%{http_code}' --max-time 30 || true)
  http_code=$(echo "$body" | tail -n1)
  json=$(echo "$body" | sed '$d')
  t1=$(date +%s.%N)
  elapsed=$(awk "BEGIN{printf \"%.2f\", $t1-$t0}")
  # Bygg en JSONL-rad med node (undviker jq-beroende och citat-krångel i bash).
  node -e '
    const [,, id, name, municipality, httpCode, elapsed, jsonRaw, idx, total] = process.argv;
    let parsed = null; let parseError = null;
    try { parsed = JSON.parse(jsonRaw); } catch (e) { parseError = String(e); }
    const row = {
      index: Number(idx), total: Number(total), id, name, municipality,
      httpCode: Number(httpCode), elapsedSeconds: Number(elapsed),
      status: parsed ? parsed.status : null,
      buildings: parsed ? (parsed.buildings || []).length : null,
      properties: parsed ? (parsed.properties || []).length : null,
      notes: parsed ? parsed.notes : null,
      error: parseError,
    };
    process.stdout.write(JSON.stringify(row) + "\n");
  ' "$id" "$name" "$municipality" "$http_code" "$elapsed" "$json" "$i" "$total" >> "$OUTPUT"
  echo "[$i/$total] $name ($municipality) -> HTTP $http_code, ${elapsed}s"
  sleep "$DELAY_SECONDS"
done < "$INPUT"

ended_at=$(date -u +%s)
echo "Klart. Total körtid: $((ended_at-started_at))s. Rader: $i"
