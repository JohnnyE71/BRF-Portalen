"use client";

import Image from "next/image";
import { useEffect } from "react";

/**
 * Generaliserad från BRF-UI-WIDE-LAYOUT-DASHBOARD-FLOW/OverviewFlowLightbox
 * (dashboard/page.tsx respektive app/page.tsx hade var sin, nästan
 * identiska, egenbyggda lightbox-implementation för en enda statisk bild).
 * Samma enkla `fixed inset-0`-overlaymönster som redan används av
 * CreateAgreementDialog/tv-broadband/review - inget nytt, avancerat
 * bildvisningsbibliotek. Generell nog för valfri bild (src/alt/dimensioner
 * som props) så samtliga tre användningsställen (Dashboard, Översikt,
 * Systemöversikt) kan dela EN implementation istället för tre parallella.
 *
 * Stängs med: X-knapp, klick utanför bilden (redan befintligt beteende) och
 * Escape-tangenten (NY - saknades i de tidigare, separata implementationerna).
 */
export function ImageLightbox({
  src,
  alt,
  width = 1536,
  height = 1024,
  onClose,
}: {
  src: string;
  alt: string;
  width?: number;
  height?: number;
  onClose: () => void;
}) {
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/70 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={alt}
    >
      <div className="relative w-full max-w-6xl" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={onClose}
          className="absolute -top-10 right-0 rounded-md bg-white/10 px-3 py-1.5 text-sm font-medium text-white hover:bg-white/20"
        >
          Stäng ✕
        </button>
        <Image
          src={src}
          alt={alt}
          width={width}
          height={height}
          className="h-auto w-full rounded-lg"
          sizes="100vw"
        />
      </div>
    </div>
  );
}
