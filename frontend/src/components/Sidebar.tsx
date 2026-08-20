"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV_ITEMS = [
  { label: "Översikt", href: "/" },
  { label: "Statistik", href: "/statistics" },
  { label: "BRF:er", href: "/brfs" },
  { label: "Avtal", href: null },
  { label: "Leverantörer", href: null },
  { label: "Dokument", href: "/documents" },
  { label: "Dokumentkandidater", href: "/documents/candidates" },
  { label: "Externa källor", href: "/external-sources/review" },
  { label: "Bolagsverket-kontroll", href: "/bolagsverket-review" },
  { label: "Massdiscovery", href: "/discovery/bulk" },
  { label: "Population Discovery", href: "/brfs/discovery" },
  { label: "BRF-kandidater", href: "/brfs/candidates" },
  { label: "Källor & fynd", href: null },
  { label: "Sök & analys", href: null },
  { label: "Rapporter", href: null },
  { label: "Inställningar", href: null },
];

function isPathActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  if (href === "/brfs") return pathname === "/brfs" || pathname.startsWith("/brf/");
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Sidebar() {
  const pathname = usePathname();

  // Väljer den LÄNGSTA matchande href:en som aktiv, så t.ex.
  // "/documents/candidates" inte också råkar tända "Dokument"
  // (/documents) samtidigt.
  const activeHref = NAV_ITEMS.filter((i) => i.href && isPathActive(pathname, i.href))
    .map((i) => i.href as string)
    .sort((a, b) => b.length - a.length)[0];

  return (
    <aside className="flex h-screen w-64 shrink-0 flex-col bg-slate-900 text-slate-300">
      <div className="flex items-center gap-2 px-6 py-6">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white">
          B
        </span>
        <span className="text-lg font-semibold text-white">BRF-Portalen</span>
      </div>

      <nav className="flex-1 space-y-1 px-3">
        {NAV_ITEMS.map((item) => {
          const isActive = item.href !== null && item.href === activeHref;
          if (!item.href) {
            return (
              <div
                key={item.label}
                className="flex items-center justify-between rounded-lg px-3 py-2 text-sm text-slate-500"
                aria-disabled
              >
                <span>{item.label}</span>
                <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] uppercase tracking-wide text-slate-500">
                  snart
                </span>
              </div>
            );
          }
          return (
            <Link
              key={item.label}
              href={item.href}
              className={`block rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                isActive ? "bg-blue-600 text-white" : "text-slate-300 hover:bg-slate-800 hover:text-white"
              }`}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>

      <div className="border-t border-slate-800 px-6 py-4 text-xs text-slate-500">BRF-003 · Göteborg med omnejd</div>
    </aside>
  );
}
