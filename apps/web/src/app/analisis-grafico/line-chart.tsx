"use client";
import { useState } from "react";
import type { ChartSeriesMetrics, ChartSeriesMonth } from "@puro-origen/shared-types";
import type { GraphicFilter } from "./graphic-model";
import { metricText, monthMetrics, periodLabel, plotNumber, statusLabel } from "./graphic-model";
import styles from "./workspace.module.css";

export type PlotSpec = { key: Exclude<keyof ChartSeriesMetrics, "trafficLight">; label: string; color: string };
const width = 760, height = 270, left = 56, right = 18, top = 22, bottom = 48;
export function LineChart({ title, months, filter, specs }: {
  title: string; months: ChartSeriesMonth[]; filter: GraphicFilter; specs: PlotSpec[];
}) {
  const [visible, setVisible] = useState<string[]>(() => specs.map((spec) => spec.key));
  const [active, setActive] = useState<{ key: string; index: number } | null>(null);
  const enabled = specs.filter((spec) => visible.includes(spec.key));
  const values = enabled.flatMap((spec) => months.map((month) =>
    plotNumber(monthMetrics(month, filter)?.[spec.key].value)));
  const finite = values.filter((value): value is number => value !== null);
  const rawMin = Math.min(0, ...finite), rawMax = Math.max(0, ...finite);
  const min = rawMin === rawMax ? rawMin - 1 : rawMin;
  const max = rawMin === rawMax ? rawMax + 1 : rawMax;
  const x = (index: number) => left + (months.length === 1 ? (width - left - right) / 2 : index * (width - left - right) / (months.length - 1));
  const y = (value: number) => top + (max - value) * (height - top - bottom) / (max - min);
  const tooltip = active ? (() => {
    const spec = specs.find((candidate) => candidate.key === active.key);
    const month = months[active.index];
    if (!spec || !month) return null;
    return `${spec.label} · ${periodLabel(month)}: ${metricText(monthMetrics(month, filter)?.[spec.key])}. Período ${statusLabel(month.status).toLowerCase()}.`;
  })() : null;
  return <section className={styles.chartCard} aria-label={title}>
    <h3>{title}</h3>
    <div className={styles.legend} aria-label={`Series de ${title}`}>
      {specs.map((spec) => <label key={spec.key}>
        <input type="checkbox" checked={visible.includes(spec.key)} onChange={() => {
          setVisible((previous) => previous.includes(spec.key) ? previous.filter((key) => key !== spec.key) : [...previous, spec.key]);
          setActive(null);
        }} />
        <span className={styles.swatch} style={{ backgroundColor: spec.color }} aria-hidden="true" />{spec.label}
      </label>)}
    </div>
    {finite.length === 0 ? <p className={styles.empty}>No hay valores calculables para las series visibles.</p> : <div className={styles.plotScroll}>
      <svg viewBox={`0 0 ${width} ${height}`} className={styles.plot} role="group" aria-label={`${title}. Los valores exactos figuran en la tabla siguiente.`}>
        <line x1={left} x2={width - right} y1={y(0)} y2={y(0)} className={styles.zeroLine} />
        <line x1={left} x2={left} y1={top} y2={height - bottom} className={styles.axis} />
        {months.map((month, index) => (months.length <= 12 || index % 3 === 0 || index === months.length - 1) && <text key={`${month.year}-${month.month}`} x={x(index)} y={height - 13} textAnchor="middle" className={styles.axisText}>{String(month.month).padStart(2, "0")}/{String(month.year).slice(-2)}</text>)}
        {enabled.map((spec) => {
          const points = months.map((month, index) => {
            const metric = monthMetrics(month, filter)?.[spec.key];
            const value = plotNumber(metric?.value);
            return value === null ? null : { index, value, month, metric, definitive: month.status === "COMPLETE" && metric?.status === "COMPLETE" };
          });
          const segments: string[][] = [];
          let current: string[] = [];
          for (const point of points) {
            if (point?.definitive) current.push(`${x(point.index)},${y(point.value)}`);
            else if (current.length) { segments.push(current); current = []; }
          }
          if (current.length) segments.push(current);
          return <g key={spec.key}>
            {segments.filter((segment) => segment.length > 1).map((segment, index) =>
              <polyline key={index} points={segment.join(" ")} fill="none" stroke={spec.color} strokeWidth="2.5" strokeLinejoin="round" />)}
            {points.map((point) => point && <circle key={point.index} cx={x(point.index)} cy={y(point.value)} r="6"
              fill={point.definitive ? spec.color : "#fffdf8"} stroke={spec.color} strokeWidth="2.5"
              tabIndex={0} role="button"
              aria-label={`${spec.label}, ${periodLabel(point.month)}: ${metricText(point.metric)}. ${statusLabel(point.month.status)}.`}
              onMouseEnter={() => setActive({ key: spec.key, index: point.index })}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive({ key: spec.key, index: point.index })}
              onClick={() => setActive({ key: spec.key, index: point.index })}
              onKeyDown={(event) => { if (event.key === "Escape") setActive(null); if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setActive({ key: spec.key, index: point.index }); } }} />)}
          </g>;
        })}
      </svg>
    </div>}
    {tooltip && <p className={styles.tooltip} role="status" data-testid="graphic-tooltip">{tooltip}</p>}
    <p className={styles.chartHint}>Punto lleno: período completo. Punto vacío: dato parcial. Los huecos indican ausencia o valor no calculable.</p>
  </section>;
}
