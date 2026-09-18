"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ChevronDown, ChevronsLeft, ChevronsRight } from "lucide-react";
import { useCollapsedNavGroups } from "@/lib/useCollapsedNavGroups";
import { NAV_GROUPS, type NavItem } from "./nav-config";

/**
 * BRF-UI-SIDEBAR-PARITY: visuell och interaktiv paritet med Stadsnätshubbens
 * sidebar (separat projekt, read-only inspekterat och kartlagt i sprint-
 * uppdragets egen "STADSNÄTSHUBBEN SIDEBAR SPEC v1" - se CLAUDE.md §3, ingen
 * kod delad mellan projekten). Rör ALDRIG routes/hrefs - se `nav-config.ts`
 * för navigationsdatan (utbruten denna sprint, samma princip som
 * Stadsnätshubbens egen `nav-config.ts`).
 *
 * Medvetet BORTTAGET denna sprint (jämfört med BRF-UI-SIDEBAR-COMPACT):
 * per-sektion färgkodning och den lilla färgpricken - spec kräver EN
 * enhetlig färg (`#5b9bf5`) för samtliga grupprubriker och EN enhetlig
 * aktiv-länk-färg (`#2563eb`), "inga olika sektionsfärger" (visuell
 * paritet prioriterad över den tidigare sprintens egen färgidé).
 */
function isPathActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  if (href === "/brfs") return pathname === "/brfs" || pathname.startsWith("/brf/");
  return pathname === href || pathname.startsWith(`${href}/`);
}

function SidebarLink({
  item,
  active,
  sidebarCollapsed,
}: {
  item: NavItem;
  active: boolean;
  sidebarCollapsed: boolean;
}) {
  const Icon = item.icon;

  if (!item.href) {
    // SNART - matchar Stadsnätshubbens disabled-känsla (ingen aktiv hover).
    return (
      <div
        className="flex items-center gap-2.5 rounded-lg px-2.5 py-0.5 text-sm text-slate-600"
        aria-disabled="true"
        title={sidebarCollapsed ? item.label : undefined}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        {!sidebarCollapsed && (
          <>
            <span className="truncate">{item.label}</span>
            <span className="ml-auto shrink-0 rounded-full bg-white/10 px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-slate-500">
              snart
            </span>
          </>
        )}
      </div>
    );
  }

  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      title={sidebarCollapsed ? item.label : undefined}
      className={`flex items-center gap-2.5 rounded-lg px-2.5 py-0.5 text-sm transition-colors duration-150 ${
        active ? "bg-[#2563eb] font-medium text-white" : "text-slate-400 hover:bg-white/5 hover:text-white"
      }`}
    >
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
    </Link>
  );
}

export function Sidebar() {
  const pathname = usePathname();
  const [collapsedTitles, toggleGroup] = useCollapsedNavGroups();
  // Hel-sidebar-collapse (ikon-rail) - MEDVETET inte persisterad
  // (sprintuppdraget: "Hel-sidebar-collapse behöver INTE persisteras"),
  // default expanderad.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Väljer den LÄNGSTA matchande href:en som aktiv, så t.ex.
  // "/documents/candidates" inte också råkar tända "Dokument"
  // (/documents) samtidigt. BEHÅLLEN oförändrad - redan bättre än
  // Stadsnätshubbens enklare startsWith-logik, se filkommentaren.
  const allItems = NAV_GROUPS.flatMap((group) => group.items);
  const activeHref = allItems
    .filter((item) => item.href && isPathActive(pathname, item.href))
    .map((item) => item.href as string)
    .sort((a, b) => b.length - a.length)[0];

  return (
    <aside
      className={`flex h-screen shrink-0 flex-col bg-[#101b3d] text-slate-300 transition-all duration-200 ease-in-out ${
        sidebarCollapsed ? "w-14" : "w-64"
      }`}
    >
      <div className={`flex shrink-0 items-center gap-2 py-5 ${sidebarCollapsed ? "justify-center px-2" : "px-6"}`}>
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-sm font-bold text-white">
          B
        </span>
        {!sidebarCollapsed && <span className="text-lg font-semibold text-white">BRF-Portalen</span>}
      </div>

      <div className="flex-1 overflow-y-auto py-1">
        {NAV_GROUPS.map((group, index) => {
          const hasActiveItem = group.items.some((item) => item.href !== null && item.href === activeHref);
          const manuallyCollapsed = collapsedTitles.has(group.title);
          // I ikon-rail-läget (hel sidebar hopfälld) ignoreras gruppcollapse
          // helt - samtliga länkar/ikoner visas alltid (spec: "Använd inte
          // group-collapse-state i ikonläget"). En manuellt hopfälld grupp
          // som råkar innehålla aktiv sida tvingas ändå synlig.
          const itemsVisible = sidebarCollapsed || !manuallyCollapsed || hasActiveItem;
          const panelId = `sidebar-group-${group.title.toLowerCase().replace(/\s+/g, "-")}`;

          return (
            <div key={group.title} className={`mx-2 ${index > 0 ? "mt-4" : ""}`}>
              {!sidebarCollapsed && (
                <button
                  type="button"
                  onClick={() => toggleGroup(group.title)}
                  aria-expanded={itemsVisible}
                  aria-controls={panelId}
                  className="flex w-full items-center justify-between px-2.5 pb-2 text-[11px] font-bold uppercase tracking-[0.14em] text-[#5b9bf5] transition-colors hover:text-white"
                >
                  <span className="truncate">{group.title}</span>
                  <ChevronDown
                    className={`h-3 w-3 shrink-0 transition-transform duration-150 ${itemsVisible ? "" : "-rotate-90"}`}
                    aria-hidden="true"
                  />
                </button>
              )}
              {itemsVisible && (
                <div
                  id={panelId}
                  className={sidebarCollapsed ? "pt-1" : "border-t border-white/[0.08] pt-2"}
                >
                  <nav className="flex flex-col gap-0" aria-label={group.title}>
                    {group.items.map((item) => (
                      <SidebarLink
                        key={item.label}
                        item={item}
                        active={item.href !== null && item.href === activeHref}
                        sidebarCollapsed={sidebarCollapsed}
                      />
                    ))}
                  </nav>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!sidebarCollapsed && (
        <div className="shrink-0 border-t border-[#1f2c54] px-6 py-4 text-xs text-slate-500">
          BRF-003 · Göteborg med omnejd
        </div>
      )}

      <button
        type="button"
        onClick={() => setSidebarCollapsed((v) => !v)}
        aria-label={sidebarCollapsed ? "Expandera meny" : "Minimera meny"}
        title={sidebarCollapsed ? "Expandera meny" : "Minimera meny"}
        className="flex shrink-0 items-center justify-center border-t border-[#1f2c54] p-2 text-slate-400 transition-colors hover:bg-white/5 hover:text-white"
      >
        {sidebarCollapsed ? <ChevronsRight className="h-4 w-4" /> : <ChevronsLeft className="h-4 w-4" />}
      </button>
    </aside>
  );
}
