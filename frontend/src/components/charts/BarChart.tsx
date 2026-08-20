"use client";

/**
 * BRF-020C DEL 17: minimal, beroendefri SVG-stapeldiagram för
 * byggnadsperiod-fördelning. Visar SCB:s riktiga periodkategorier
 * oförändrade (§DEL 17 - "Slå inte ihop kategorier utan motivering").
 */
export interface BarChartBar {
  label: string;
  value: number;
}

export function BarChart({
  bars,
  height = 220,
  formatValue = (v) => String(v),
  color = "#2563eb",
  ariaLabel,
}: {
  bars: BarChartBar[];
  height?: number;
  formatValue?: (value: number) => string;
  color?: string;
  /** BRF-020C2 DEL 12: textalternativ för skärmläsare - information ska inte enbart förmedlas visuellt/via färg. */
  ariaLabel?: string;
}) {
  if (bars.length === 0) {
    return <p className="py-8 text-center text-xs text-slate-400">Ingen data att visa.</p>;
  }

  const width = Math.max(480, bars.length * 56);
  const padding = { top: 16, right: 12, bottom: 40, left: 48 };
  const innerW = width - padding.left - padding.right;
  const innerH = height - padding.top - padding.bottom;
  const maxValue = Math.max(...bars.map((b) => b.value), 1);
  const barWidth = innerW / bars.length;

  return (
    <div className="w-full overflow-x-auto">
      {/* §DEL 12: textalternativ för skärmläsare - listar samtliga staplar, inte bara en titel. */}
      <p className="sr-only">
        {ariaLabel ? `${ariaLabel}. ` : ""}
        {bars.map((b) => `${b.label}: ${formatValue(b.value)}.`).join(" ")}
      </p>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full"
        style={{ minWidth: width }}
        role="img"
        aria-label={ariaLabel ?? "Stapeldiagram"}
      >
        <line x1={padding.left} x2={width - padding.right} y1={padding.top + innerH} y2={padding.top + innerH} stroke="#cbd5e1" strokeWidth={1} />
        {bars.map((bar, i) => {
          const barHeight = (innerH * bar.value) / maxValue;
          const x = padding.left + i * barWidth + barWidth * 0.15;
          const y = padding.top + innerH - barHeight;
          return (
            <g key={bar.label}>
              <rect x={x} y={y} width={barWidth * 0.7} height={barHeight} fill={color} rx={2}>
                <title>
                  {bar.label}: {formatValue(bar.value)}
                </title>
              </rect>
              <text
                x={x + (barWidth * 0.7) / 2}
                y={padding.top + innerH + 14}
                textAnchor="middle"
                className="fill-slate-500 text-[9px]"
              >
                {bar.label}
              </text>
              <text x={x + (barWidth * 0.7) / 2} y={y - 4} textAnchor="middle" className="fill-slate-600 text-[9px] tabular-nums">
                {formatValue(bar.value)}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
