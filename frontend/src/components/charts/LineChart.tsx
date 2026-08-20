"use client";

import { useId, useState } from "react";

export interface LineChartSeries {
  label: string;
  color: string;
  points: { period: string; value: number }[];
}

/**
 * BRF-020C DEL 15/16: minimal, beroendefri SVG-linjediagram (inget nytt
 * npm-paket - projektet har inget diagrambibliotek sedan tidigare).
 * Responsiv via viewBox + width:100% (§DEL 25 - fungerar utan overflow på
 * mobil). Tål tomma/ojämna serier (§DEL 20) - ritar bara det som faktiskt
 * finns, kraschar aldrig på saknad data.
 */
export function LineChart({
  series,
  height = 220,
  formatValue = (v) => String(v),
  yAxisLabel,
  ariaLabel,
}: {
  series: LineChartSeries[];
  height?: number;
  formatValue?: (value: number) => string;
  yAxisLabel?: string;
  /** BRF-020C2 DEL 12: textalternativ för skärmläsare - information ska inte enbart förmedlas visuellt/via färg. */
  ariaLabel?: string;
}) {
  const gradientId = useId();
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);

  const allPeriods = Array.from(
    new Set(series.flatMap((s) => s.points.map((p) => p.period))),
  ).sort();
  const allValues = series.flatMap((s) => s.points.map((p) => p.value));

  if (allPeriods.length === 0 || allValues.length === 0) {
    return <p className="py-8 text-center text-xs text-slate-400">Ingen data att visa.</p>;
  }

  const width = 640;
  const padding = { top: 12, right: 12, bottom: 24, left: 56 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;

  const minValue = Math.min(0, ...allValues);
  const maxValue = Math.max(...allValues) * 1.05 || 1;

  const xFor = (period: string) => {
    const idx = allPeriods.indexOf(period);
    return padding.left + (innerW * idx) / Math.max(1, allPeriods.length - 1);
  };
  const yFor = (value: number) =>
    padding.top + innerH - (innerH * (value - minValue)) / (maxValue - minValue || 1);

  const yTicks = 4;
  const yTickValues = Array.from({ length: yTicks + 1 }, (_, i) => minValue + ((maxValue - minValue) * i) / yTicks);

  const xTickEvery = Math.max(1, Math.ceil(allPeriods.length / 8));

  return (
    <div className="w-full overflow-x-auto">
      {/* §DEL 12: textalternativ för skärmläsare - en kort sammanfattning per serie, inte bara en titel. */}
      <p className="sr-only">
        {ariaLabel ? `${ariaLabel}. ` : ""}
        {series
          .map((s) => {
            const sorted = [...s.points].sort((a, b) => a.period.localeCompare(b.period));
            if (sorted.length === 0) return `${s.label}: ingen data.`;
            const first = sorted[0];
            const last = sorted[sorted.length - 1];
            return `${s.label}: ${formatValue(first.value)} år ${first.period}, ${formatValue(last.value)} år ${last.period}.`;
          })
          .join(" ")}
      </p>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full"
        style={{ minWidth: 320 }}
        role="img"
        aria-label={ariaLabel ?? "Linjediagram"}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.15" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Y-axel gridlinjer + etiketter */}
        {yTickValues.map((v) => (
          <g key={v}>
            <line x1={padding.left} x2={width - padding.right} y1={yFor(v)} y2={yFor(v)} stroke="#e2e8f0" strokeWidth={1} />
            <text x={padding.left - 8} y={yFor(v)} textAnchor="end" dominantBaseline="middle" className="fill-slate-400 text-[10px]">
              {formatValue(Math.round(v))}
            </text>
          </g>
        ))}
        {yAxisLabel && (
          <text x={4} y={padding.top} className="fill-slate-400 text-[10px]" textAnchor="start">
            {yAxisLabel}
          </text>
        )}

        {/* X-axel etiketter */}
        {allPeriods.map((p, i) =>
          i % xTickEvery === 0 ? (
            <text key={p} x={xFor(p)} y={height - 4} textAnchor="middle" className="fill-slate-400 text-[10px]">
              {p}
            </text>
          ) : null,
        )}

        {/* Serier */}
        {series.map((s) => {
          const sorted = [...s.points].sort((a, b) => a.period.localeCompare(b.period));
          if (sorted.length === 0) return null;
          const linePath = sorted.map((p, i) => `${i === 0 ? "M" : "L"}${xFor(p.period)},${yFor(p.value)}`).join(" ");
          const areaPath = `${linePath} L${xFor(sorted[sorted.length - 1].period)},${yFor(minValue)} L${xFor(sorted[0].period)},${yFor(minValue)} Z`;
          return (
            <g key={s.label} style={{ color: s.color }}>
              <path d={areaPath} fill={`url(#${gradientId})`} />
              <path d={linePath} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {sorted.map((p, i) => (
                <circle
                  key={p.period}
                  cx={xFor(p.period)}
                  cy={yFor(p.value)}
                  r={hoverIndex === i ? 4 : 2.5}
                  fill={s.color}
                  onMouseEnter={() => setHoverIndex(i)}
                  onMouseLeave={() => setHoverIndex(null)}
                >
                  <title>
                    {s.label} · {p.period}: {formatValue(p.value)}
                  </title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        {series.map((s) => (
          <span key={s.label} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
