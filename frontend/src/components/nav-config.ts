import {
  Stethoscope,
  BadgeCheck,
  BarChart3,
  Building2,
  ClipboardCheck,
  Contact,
  FileSearch,
  FileText,
  Files,
  Globe2,
  History,
  Home,
  Landmark,
  Layers,
  Link2,
  LayoutDashboard,
  ListChecks,
  ListTodo,
  Map,
  PieChart,
  Search,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  Workflow,
  type LucideIcon,
} from "lucide-react";

/**
 * BRF-UI-SIDEBAR-PARITY: navigationsdata utbruten till en egen fil - samma
 * princip som Stadsnätshubbens `nav-config.ts` (separat projekt, egen
 * kodbas, se CLAUDE.md §3 - ingen kod delad). Motiverat av att `Sidebar.tsx`
 * annars hade fått bära både datastruktur och en betydligt mer komplex
 * rendering (helsidebar-collapse/ikon-rail/gruppcollapse) i samma fil. Rör
 * ALDRIG routes/hrefs här - endast visningsnamn/ordning/gruppering/ikonval.
 */
export interface NavItem {
  label: string;
  href: string | null;
  icon: LucideIcon;
}

export interface NavGroup {
  title: string;
  items: NavItem[];
}

/**
 * BRF-116 (UX-audit): navigationen speglar hur arbetet faktiskt går till -
 * START (läge), BRF (register + kontroll + nya föreningar), ARBETE (köer och
 * granskningar över alla BRF:er), DATA (arkiv och källor), SYSTEM (drift,
 * inställningar, historik, avancerade körningar). Platshållare utan sida
 * ("Snart") visas inte längre - de skapade menyval utan funktion.
 *
 * Routerna är oförändrade; endast gruppering och etiketter ändrades.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    title: "Start",
    items: [
      { label: "Översikt", href: "/", icon: Home },
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
    ],
  },
  {
    title: "BRF",
    items: [
      { label: "BRF-register", href: "/brfs", icon: Building2 },
      { label: "BRF-kontroll", href: "/brfs/deep-check", icon: Stethoscope },
      { label: "Hitta nya BRF:er", href: "/brfs/discovery", icon: Search },
      { label: "Nya BRF – kandidater", href: "/brfs/candidates", icon: ListChecks },
      { label: "Nya BRF – godkännande", href: "/promotion-review", icon: ShieldCheck },
      { label: "BRF-täckning", href: "/brfs/population", icon: Map },
    ],
  },
  {
    title: "Arbete",
    items: [
      { label: "Arbetskö", href: "/work-queue", icon: ListTodo },
      { label: "Dokumentfynd", href: "/documents/inbox", icon: Files },
      { label: "Webbplatser – granskning", href: "/website-review", icon: Link2 },
      { label: "Externa källor – granskning", href: "/external-sources/review", icon: Globe2 },
      { label: "Styrelse & kontakt – granskning", href: "/board-contacts/review", icon: Contact },
      { label: "TV & bredband – granskning", href: "/tv-broadband/review", icon: ClipboardCheck },
      { label: "Bolagsverket – avvikelser", href: "/bolagsverket-review", icon: BadgeCheck },
      { label: "Fysisk identitet – granskning", href: "/physical-identity-review", icon: Landmark },
      { label: "Styrelse – personidentitet", href: "/board-person-identity-review", icon: Users },
    ],
  },
  {
    title: "Data",
    items: [
      { label: "Dokument", href: "/documents", icon: FileText },
      { label: "Datatäckning", href: "/data-coverage", icon: PieChart },
      { label: "SCB-kontaktuppgifter", href: "/brfs/population/contacts", icon: Contact },
      { label: "Statistik", href: "/statistics", icon: BarChart3 },
    ],
  },
  {
    title: "System",
    items: [
      { label: "Systemöversikt", href: "/systemoversikt", icon: Workflow },
      { label: "Sökpipeline (avancerat)", href: "/brfs/discovery/search", icon: FileSearch },
      { label: "Massdiscovery", href: "/discovery/bulk", icon: Layers },
      { label: "Berikningskörning", href: "/enrichment-runs", icon: Sparkles },
      { label: "Inställningar", href: "/settings", icon: Settings },
      { label: "Utvecklingshistorik", href: "/development-history", icon: History },
    ],
  },
];
