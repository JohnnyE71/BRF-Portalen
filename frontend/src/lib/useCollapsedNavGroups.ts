"use client";

import { useSyncExternalStore } from "react";

// BRF-UI-SIDEBAR-COMPACT DEL 7: samma princip som Stadsnätshubbens
// `use-collapsed-nav-groups.ts` (useSyncExternalStore + en modulnivå-cache
// + try/catch:ad localStorage-persistens) - INTE en kodkopia (annat
// projekt, egen kodbas, se CLAUDE.md §3), bara samma beprövade mönster.
// Sparar ENDAST vilka gruppnamn användaren manuellt fällt ihop - ingen
// känslig data. En trasig/oväntad localStorage-payload faller tillbaka
// till "inget hopfällt" (säker default, DEL 6: allt öppet som utgångsläge).
const STORAGE_KEY = "brf-sidebar-sections";

let cache: Set<string> = new Set();
let hydrated = false;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((listener) => listener());
}

function load(): Set<string> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((v): v is string => typeof v === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

function persist(next: Set<string>) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...next]));
  } catch {
    // localStorage otillgängligt (privat läge e.dyl.) - strunta i persistens, UI:t fungerar ändå.
  }
}

function ensureHydrated() {
  if (!hydrated) {
    cache = load();
    hydrated = true;
  }
}

function toggle(title: string): void {
  ensureHydrated();
  const next = new Set(cache);
  if (next.has(title)) next.delete(title);
  else next.add(title);
  cache = next;
  persist(cache);
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): Set<string> {
  ensureHydrated();
  return cache;
}

function getServerSnapshot(): Set<string> {
  // Server-render vet inget om klientens localStorage - "allt öppet" (tom
  // mängd) är samma säkra default som en korrupt/saknad payload ger.
  return cache;
}

/** Vilka `NavGroup.title` i Sidebar som är manuellt hopfällda av användaren - kom ihåg mellan sessioner (localStorage). Ett gruppnamn i mängden = hopfälld. `Sidebar` tvingar ändå upp en hopfälld grupp som innehåller den aktiva sidan (DEL 6/9) - denna hook känner inte till routes alls, bara vad användaren manuellt togglat. */
export function useCollapsedNavGroups(): [Set<string>, (title: string) => void] {
  const collapsed = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return [collapsed, toggle];
}
