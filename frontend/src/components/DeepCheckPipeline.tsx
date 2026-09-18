"use client";

import {
  Building2,
  Check,
  FileText,
  Globe,
  Landmark,
  Minus,
  Radio,
  Search,
  TriangleAlert,
  Users,
  X,
} from "lucide-react";
import { ComponentType, useEffect, useRef, useState } from "react";

/**
 * BRF-101/BRF-118: den horisontella pipelinen över Deep Checks arbetsgång,
 * ombyggd till en pseudo-3D kortvy (CSS transforms/gradients/box-shadow -
 * inget Three.js/WebGL, ingen tung 3D-rendering).
 *
 * Varje nod speglar fortfarande den VERKLIGA körningens status. Grupperingen
 * av de tolv tekniska stegen till dessa nio visuella noder kommer från
 * backend (`/deep-check/steps`), inte från denna komponent — så en nods
 * status kan alltid härledas entydigt ur körningen och kan aldrig glida isär
 * från den. Denna fil ändrar ENDAST presentationen - `PipelineNodeStatus`/
 * `PipelineNodeView`/`PIPELINE_STATUS_LABELS` är oförändrade så att
 * `page.tsx` och all härledningslogik fortsätter fungera orört.
 */

export type PipelineNodeStatus =
  | "PENDING"
  | "RUNNING"
  | "SUCCESS"
  | "PARTIAL"
  | "FAILED"
  | "SKIPPED";

export interface PipelineNodeView {
  node: string;
  label: string;
  sublabel: string;
  status: PipelineNodeStatus;
}

const NODE_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  START: Building2,
  REGISTRY: Landmark,
  KNOWN: Search,
  WEB: Globe,
  BROKER: Building2,
  DOCUMENTS: FileText,
  PEOPLE: Users,
  TELECOM: Radio,
  RESULT: Check,
};

export const PIPELINE_STATUS_LABELS: Record<PipelineNodeStatus, string> = {
  PENDING: "Väntar",
  RUNNING: "Pågår",
  SUCCESS: "Klar",
  PARTIAL: "Delvis",
  FAILED: "Fel",
  SKIPPED: "Hoppades över",
};

/** BRF-118 §3: de tre huvudlägena (klar/aktiv/kommande) plus varning/fel (§10). */
const CARD_STYLE: Record<PipelineNodeStatus, string> = {
  PENDING:
    "border-slate-200 bg-white text-slate-400 shadow-sm",
  RUNNING:
    "border-blue-500 bg-gradient-to-br from-blue-500 to-blue-600 text-white shadow-[0_0_0_4px_rgba(59,130,246,0.18),0_12px_28px_-8px_rgba(37,99,235,0.55)]",
  SUCCESS:
    "border-emerald-400 bg-gradient-to-br from-emerald-400 to-emerald-600 text-white shadow-md",
  PARTIAL:
    "border-amber-400 bg-gradient-to-br from-amber-400 to-amber-500 text-white shadow-md",
  FAILED:
    "border-red-400 bg-gradient-to-br from-red-400 to-red-600 text-white shadow-md",
  SKIPPED: "border-slate-200 bg-slate-50 text-slate-300 shadow-none",
};

const LABEL_TONE: Record<PipelineNodeStatus, string> = {
  PENDING: "text-slate-400",
  RUNNING: "text-blue-700",
  SUCCESS: "text-emerald-700",
  PARTIAL: "text-amber-700",
  FAILED: "text-red-700",
  SKIPPED: "text-slate-400",
};

/** §3: transform/perspective-djup - kommande steg ligger visuellt något längre bak, aktivt steget lyfts fram. */
function cardTransform(status: PipelineNodeStatus): string {
  if (status === "RUNNING") return "scale(1.08) translateZ(18px)";
  if (status === "PENDING" || status === "SKIPPED") return "scale(0.96) translateZ(-10px)";
  return "scale(1) translateZ(0)";
}

/** Avgör om connectorn FÖRE en nod ska visas som "klar" (grön, solid). */
function connectorDone(prev: PipelineNodeStatus): boolean {
  return prev === "SUCCESS" || prev === "PARTIAL" || prev === "FAILED" || prev === "SKIPPED";
}

function NodeMark({ node }: { node: PipelineNodeView }) {
  const Icon = NODE_ICONS[node.node] ?? Search;
  if (node.status === "SUCCESS") return <Check className="h-5 w-5" />;
  if (node.status === "FAILED") return <X className="h-5 w-5" />;
  if (node.status === "PARTIAL") return <TriangleAlert className="h-5 w-5" />;
  if (node.status === "SKIPPED") return <Minus className="h-5 w-5" />;
  return <Icon className="h-5 w-5" />;
}

/** Läser prefers-reduced-motion en gång och håller den uppdaterad - endast använt för JS-styrd scroll-behavior (CSS-animationer sköts av motion-safe:/motion-reduce:-varianter). */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setReduced(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

export function DeepCheckPipeline({ nodes }: { nodes: PipelineNodeView[] }) {
  const reducedMotion = useReducedMotion();
  const nodeRefs = useRef<Record<number, HTMLLIElement | null>>({});
  const activeIndex = nodes.findIndex((n) => n.status === "RUNNING");

  // §8: håll det aktiva steget synligt i den horisontellt scrollbara pipelinen,
  // utan att någonsin dölja steg - bara mjuk scroll till centrum.
  useEffect(() => {
    if (activeIndex < 0) return;
    const el = nodeRefs.current[activeIndex];
    el?.scrollIntoView({
      behavior: reducedMotion ? "auto" : "smooth",
      inline: "center",
      block: "nearest",
    });
  }, [activeIndex, reducedMotion]);

  return (
    <ol
      className="flex gap-1 overflow-x-auto px-2 py-4"
      style={{ perspective: "1400px" }}
      aria-label="Kontrollens steg"
      data-testid="deep-check-pipeline"
    >
      {nodes.map((node, index) => (
        <li
          key={node.node}
          ref={(el) => {
            nodeRefs.current[index] = el;
          }}
          className="flex min-w-[7rem] flex-1 shrink-0 flex-col items-center text-center"
        >
          <div className="flex w-full items-center">
            {/* Connector till vänster: grön/solid när föregående nod är avklarad, en rörlig ljuseffekt när den leder in i det aktiva steget. */}
            <span className="relative h-1.5 flex-1 overflow-hidden rounded-full" aria-hidden="true">
              <span
                className={`absolute inset-0 rounded-full transition-colors duration-500 ${
                  index === 0
                    ? "bg-transparent"
                    : connectorDone(nodes[index - 1].status)
                      ? "bg-emerald-400"
                      : "bg-slate-200"
                }`}
              />
              {index > 0 && node.status === "RUNNING" && !connectorDone(nodes[index - 1].status) && (
                <span
                  className="absolute inset-0 rounded-full bg-[linear-gradient(90deg,transparent,rgba(59,130,246,0.9),transparent)] bg-[length:200%_100%] motion-safe:animate-[connector-sweep_1.6s_linear_infinite] motion-reduce:animate-none"
                  aria-hidden="true"
                />
              )}
            </span>
            <span
              className={`relative flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 transition-all duration-500 ease-out ${CARD_STYLE[node.status]}`}
              style={{ transform: cardTransform(node.status), transformStyle: "preserve-3d" }}
              aria-hidden="true"
              data-testid="deep-check-node"
              data-node={node.node}
              data-status={node.status}
            >
              {node.status === "RUNNING" && (
                <span
                  className="absolute inset-0 -z-10 rounded-2xl bg-blue-400 motion-safe:animate-[node-pulse_2.2s_ease-in-out_infinite] motion-reduce:animate-none"
                  aria-hidden="true"
                />
              )}
              <NodeMark node={node} />
            </span>
            <span
              className={`h-1.5 flex-1 rounded-full transition-colors duration-500 ${
                index === nodes.length - 1 ? "bg-transparent" : connectorDone(node.status) ? "bg-emerald-400" : "bg-slate-200"
              }`}
              aria-hidden="true"
            />
          </div>
          <span className={`mt-2.5 text-xs font-semibold ${LABEL_TONE[node.status]}`}>{node.label}</span>
          <span className="mt-0.5 text-[11px] leading-tight text-slate-400">{node.sublabel}</span>
          {/* Skärmläsare får statusen i klartext, inte bara som färg/form. */}
          <span className="sr-only">{PIPELINE_STATUS_LABELS[node.status]}</span>
        </li>
      ))}
      <style jsx global>{`
        @keyframes connector-sweep {
          0% {
            background-position: 200% 0;
          }
          100% {
            background-position: -200% 0;
          }
        }
        @keyframes node-pulse {
          0%,
          100% {
            opacity: 0.35;
            transform: scale(1);
          }
          50% {
            opacity: 0.12;
            transform: scale(1.35);
          }
        }
      `}</style>
    </ol>
  );
}
