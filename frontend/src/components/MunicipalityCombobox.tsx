"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { MunicipalityWithDiscoverySummary } from "@/lib/api";

// UI/DATA-FIX DEL 9/11/12: sökbar kommunväljare. Ersätter en native
// <select> (som inte kan delstyla text eller göra riktig delsträngssökning)
// med en textinmatning + filtrerad lista. Svensk sortering/sökning (DEL 12)
// hanteras av föräldern (municipalities kommer redan alfabetiskt sorterad,
// se mergeMunicipalitiesWithDiscoverySummary) - denna komponent filtrerar
// bara, ändrar aldrig ordningen.

function formatCount(value: number): string {
  return value.toLocaleString("sv-SE");
}

/** DEL 9: "Kommunnamn — X enligt SCB · Y i BRF-Portalen". DEL 10: "SCB-data saknas" ENDAST vid en genuin lucka (aldrig "antal ej hämtat"). */
function CountLabel({ m }: { m: MunicipalityWithDiscoverySummary }) {
  if (!m.summary || m.summary.officialPopulation === null) {
    return <span className="text-slate-400">SCB-data saknas</span>;
  }
  return (
    <span className="text-slate-500">
      {formatCount(m.summary.officialPopulation)} enligt SCB · {formatCount(m.summary.registeredBrfCount)} i BRF-Portalen
    </span>
  );
}

// DEL 11: Å/Ä/Ö och gemener/versaler ska matcha oavsett hur användaren
// skriver - localeCompare/normalize istället för en naiv toLowerCase() som
// råkar fungera för svenska tecken av en slump.
function matchesQuery(name: string, query: string): boolean {
  if (!query) return true;
  const normalizedName = name.toLocaleLowerCase("sv-SE");
  const normalizedQuery = query.trim().toLocaleLowerCase("sv-SE");
  return normalizedName.includes(normalizedQuery);
}

export function MunicipalityCombobox({
  municipalities,
  value,
  onChange,
  loading = false,
}: {
  municipalities: MunicipalityWithDiscoverySummary[];
  value: string;
  onChange: (code: string) => void;
  loading?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const selected = useMemo(
    () => municipalities.find((m) => m.code === value) ?? null,
    [municipalities, value],
  );

  // DEL 12: ordningen kommer redan sv-SE-sorterad från föräldern - filtret
  // nedan bevarar den ordningen, sorterar aldrig om.
  const filtered = useMemo(
    () => municipalities.filter((m) => matchesQuery(m.name, query)),
    [municipalities, query],
  );

  useEffect(() => {
    setHighlightedIndex(0);
  }, [query]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  function selectMunicipality(m: MunicipalityWithDiscoverySummary) {
    onChange(m.code);
    setQuery("");
    setOpen(false);
    inputRef.current?.blur();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open && (e.key === "ArrowDown" || e.key === "Enter")) {
      setOpen(true);
      return;
    }
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlightedIndex((i) => Math.min(i + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlightedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const m = filtered[highlightedIndex];
      if (m) selectMunicipality(m);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  const displayValue = open ? query : (selected?.name ?? "");

  return (
    <div ref={containerRef} className="relative w-full max-w-full sm:w-80">
      <input
        ref={inputRef}
        role="combobox"
        aria-expanded={open}
        aria-controls="kommun-combobox-list"
        aria-autocomplete="list"
        id="kommun-select"
        type="text"
        value={displayValue}
        placeholder={loading ? "Laddar kommuner…" : "Sök kommun (t.ex. göt, möl, öre)…"}
        disabled={loading}
        onFocus={() => {
          setQuery("");
          setOpen(true);
        }}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={handleKeyDown}
        className="w-full rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        autoComplete="off"
      />
      {open && (
        <ul
          id="kommun-combobox-list"
          role="listbox"
          className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-slate-200 bg-white text-sm shadow-lg"
        >
          {filtered.length === 0 ? (
            <li className="px-3 py-2 text-slate-400">Ingen kommun matchar &quot;{query}&quot;.</li>
          ) : (
            filtered.map((m, index) => (
              <li
                key={m.code}
                role="option"
                aria-selected={m.code === value}
                onMouseDown={(e) => {
                  // förhindrar att inputens onBlur/click-outside stänger listan FÖRE onClick hinner köra
                  e.preventDefault();
                }}
                onClick={() => selectMunicipality(m)}
                onMouseEnter={() => setHighlightedIndex(index)}
                className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 ${
                  index === highlightedIndex ? "bg-blue-50" : ""
                } ${m.code === value ? "font-semibold text-slate-900" : "text-slate-700"}`}
              >
                <span>{m.name}</span>
                <CountLabel m={m} />
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
