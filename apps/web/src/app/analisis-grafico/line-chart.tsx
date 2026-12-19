"use client";
import { useEffect, useRef, useState } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Legend, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ChartSeriesMetrics, ChartSeriesMonth } from "@puro-origen/shared-types";
import type { GraphicFilter } from "./graphic-model";
import { axisMoney, axisPercent, metricText, monthMetrics, monthStatus, periodLabel, plotNumber, statusLabel, targetDifferenceText } from "./graphic-model";
import styles from "./workspace.module.css";

export type PlotSpec = { key: Exclude<keyof ChartSeriesMetrics, "trafficLight">; label: string; color: string };
export type ChartKind = "financial" | "margins" | "targets";
type ChartPoint = { period: string; label: string; month: ChartSeriesMonth; [key: string]: string | number | null | ChartSeriesMonth };
type DotProps = { cx?: number; cy?: number; payload?: ChartPoint };

export function LineChart({ title, months, filter, specs, kind = "financial" }: {
  title: string; months: ChartSeriesMonth[]; filter: GraphicFilter; specs: PlotSpec[]; kind?: ChartKind;
}) {
  const [visible, setVisible] = useState<string[]>(() => specs.map((spec) => spec.key));
  const [focused, setFocused] = useState<{ key: string; period: string; source: "keyboard" | "pointer" } | null>(null);
  const [suppressHover, setSuppressHover] = useState(false);
  const chartRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused?.source === "keyboard") chartRef.current?.querySelector<SVGElement>(`[data-point-key="${focused.key}-${focused.period}"]`)?.focus();
  }, [focused]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") { setFocused(null); setSuppressHover(true); } };
    const leave = (event: FocusEvent) => { if (!chartRef.current?.contains(event.target as Node)) setFocused(null); };
    document.addEventListener("keydown", close, true);
    document.addEventListener("focusin", leave);
    return () => { document.removeEventListener("keydown", close, true); document.removeEventListener("focusin", leave); };
  }, []);
  const enabled = specs.filter((spec) => visible.includes(spec.key));
  const rows: ChartPoint[] = months.map((month) => {
    const row: ChartPoint = { period: `${month.year}-${month.month}`, label: `${String(month.month).padStart(2, "0")}/${String(month.year).slice(-2)}`, month };
    for (const spec of specs) {
      const metric = monthMetrics(month, filter)?.[spec.key];
      const value = plotNumber(metric?.value);
      const definitive = monthStatus(month, filter) === "COMPLETE" && metric?.status === "COMPLETE";
      row[spec.key] = definitive ? value : null;
      row[`partial_${spec.key}`] = !definitive ? value : null;
    }
    return row;
  });
  const hasValue = enabled.some((spec) => rows.some((row) => row[spec.key] !== null || row[`partial_${spec.key}`] !== null));
  const detail = (period: string, key?: string) => {
    const row = rows.find((candidate) => candidate.period === period);
    if (!row) return null;
    const selected = key ? specs.filter((spec) => spec.key === key) : enabled;
    const targetDifference = kind === "targets" ? targetDifferenceText(row.month, filter) : null;
    return <div className={styles.tooltip} role="tooltip" data-testid="graphic-tooltip">
      <strong>{periodLabel(row.month)}</strong><span>Estado: {statusLabel(monthStatus(row.month, filter))}</span>
      {selected.map((spec) => <span key={spec.key}>{spec.label}: {metricText(monthMetrics(row.month, filter)?.[spec.key])}</span>)}
      {targetDifference && <span>{targetDifference}</span>}
    </div>;
  };
  const dot = (spec: PlotSpec, partial: boolean) => function GraphicDot({ cx, cy, payload }: DotProps) {
    if (cx === undefined || cy === undefined || !payload) return null;
    const value = payload[partial ? `partial_${spec.key}` : spec.key];
    if (typeof value !== "number") return null;
    const label = `${spec.label}, ${periodLabel(payload.month)}: ${metricText(monthMetrics(payload.month, filter)?.[spec.key])}. ${statusLabel(monthStatus(payload.month, filter))}.`;
    return <circle cx={cx} cy={cy} r={5} fill={partial ? "#fffdf8" : spec.color} stroke={spec.color} strokeWidth={2.5}
      tabIndex={0} role="button" aria-label={label} data-testid="graphic-point" data-point-key={`${spec.key}-${payload.period}`}
      onMouseEnter={() => setFocused((previous) => previous?.key === spec.key && previous.period === payload.period ? previous : { key: spec.key, period: payload.period, source: "pointer" })}
      onMouseLeave={() => setFocused((previous) => previous?.source === "pointer" ? null : previous)}
      onFocus={() => { setSuppressHover(true); setFocused((previous) => previous?.key === spec.key && previous.period === payload.period && previous.source === "keyboard" ? previous : { key: spec.key, period: payload.period, source: "keyboard" }); }}
      onClick={() => { setSuppressHover(true); setFocused({ key: spec.key, period: payload.period, source: "pointer" }); }}
      onKeyDown={(event) => { if (event.key === "Escape") { setFocused(null); setSuppressHover(true); }
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setFocused({ key: spec.key, period: payload.period, source: "keyboard" }); } }} />;
  };
  const legend = () => <div className={styles.legend} aria-label={`Series de ${title}`}>
    {specs.map((spec) => <label key={spec.key}>
      <input type="checkbox" checked={visible.includes(spec.key)} onChange={() => {
        setVisible((previous) => previous.includes(spec.key) ? previous.filter((key) => key !== spec.key) : [...previous, spec.key]);
        setFocused(null);
      }} />
      <span className={styles.swatch} style={{ backgroundColor: spec.color }} aria-hidden="true" />{spec.label}
    </label>)}
  </div>;
  const axis = kind === "margins" ? axisPercent : axisMoney;
  return <section className={styles.chartCard} aria-label={title} onKeyDownCapture={(event) => {
    if (event.key === "Escape") { setFocused(null); setSuppressHover(true); }
  }}>
    <h3>{title}</h3>
    {!hasValue && <p className={styles.empty}>No hay valores calculables para las series visibles.</p>}
    <div ref={chartRef} className={styles.chartFrame} data-testid="graphic-chart" data-kind={kind} onMouseMove={() => { if (suppressHover) setSuppressHover(false); }}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <ComposedChart data={rows} margin={{ top: 14, right: 14, bottom: 4, left: 6 }} accessibilityLayer>
          <CartesianGrid vertical={false} stroke="#e5ebe4" strokeDasharray="3 4" />
          <XAxis dataKey="label" tick={{ fill: "#4d6258", fontSize: 12 }} tickLine={false} axisLine={{ stroke: "#b9c8bd" }} interval={months.length > 12 ? 2 : 0} />
          <YAxis width={77} tickFormatter={axis} tick={{ fill: "#4d6258", fontSize: 11 }} tickLine={false} axisLine={false} domain={["auto", "auto"]} />
          <Tooltip active={focused || suppressHover ? false : undefined} isAnimationActive={false} content={({ active, label }) => active && label !== undefined ? detail(rows.find((row) => row.label === label)?.period ?? "") : null} />
          <Legend verticalAlign="bottom" content={legend} />
          {enabled.map((spec) => kind === "targets" && spec.key === "income" ? <Bar key={spec.key} dataKey={spec.key} name={spec.label} fill={spec.color} maxBarSize={34} isAnimationActive={false} /> :
            kind === "financial" && spec.key === "income" ? <Area key={spec.key} dataKey={spec.key} name={spec.label} type="linear" connectNulls={false}
              stroke={spec.color} fill={spec.color} fillOpacity={0.12} strokeWidth={2.5} dot={dot(spec, false)} activeDot={false} isAnimationActive={false} /> :
              <Line key={spec.key} dataKey={spec.key} name={spec.label} type="linear" connectNulls={false} stroke={spec.color}
                strokeWidth={2.5} dot={dot(spec, false)} activeDot={false} isAnimationActive={false} />)}
          {enabled.map((spec) => kind === "targets" && spec.key === "income" ?
            <Bar key={`partial-${spec.key}`} dataKey={`partial_${spec.key}`} name={`${spec.label} parcial`} fill={spec.color} fillOpacity={0.4} maxBarSize={34} legendType="none" isAnimationActive={false} /> :
            <Line key={`partial-${spec.key}`} dataKey={`partial_${spec.key}`} name={`${spec.label} parcial`} stroke="transparent"
              dot={dot(spec, true)} activeDot={false} legendType="none" isAnimationActive={false} />)}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
    {focused && detail(focused.period, focused.key)}
    <p className={styles.chartHint}>Punto lleno: completo. Punto vacío o barra tenue: parcial. Los huecos indican ausencia o dato no calculable. Valores exactos en la tabla.</p>
  </section>;
}
