import { businessMonthAt } from "@puro-origen/domain";
import { compareMetricValues, type ComparisonMetric } from "@puro-origen/calculation-engine";
import type { ChartSeriesMetrics, ChartSeriesMonth, ChartSeriesResponse } from "@puro-origen/shared-types";
import { formatDashboardMetric, metricReason, MONTHS, type Period } from "../dashboard-model";

export type Preset = 3 | 6 | 12 | "CUSTOM";
export type GraphicFilter = {
  scope: "CONSOLIDATED" | "BRANCH";
  branchId: string;
  branchIds: string[] | null;
  preset: Preset;
  reference: Period;
  from: Period;
  to: Period;
};
export const businessMonth = (now: Date): Period => businessMonthAt(now);
export const monthOrdinal = ({ year, month }: Period) => (year - 1) * 12 + month - 1;
export const monthFromOrdinal = (value: number): Period => ({ year: Math.floor(value / 12) + 1, month: value % 12 + 1 });
export const monthInput = ({ year, month }: Period) => `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
export function parseMonthInput(value: string): Period | null {
  if (!/^[0-9]{4}-(?:0[1-9]|1[0-2])$/.test(value)) return null;
  const year = Number(value.slice(0, 4)), month = Number(value.slice(5));
  return year >= 1 ? { year, month } : null;
}
export function presetRange(reference: Period, length: 3 | 6 | 12): { from: Period; to: Period } {
  return { from: monthFromOrdinal(Math.max(0, monthOrdinal(reference) - length + 1)), to: reference };
}
export function rangeError(from: Period, to: Period, current: Period): string | null {
  const start = monthOrdinal(from), end = monthOrdinal(to);
  if (start > end) return "El mes inicial debe ser anterior o igual al final.";
  if (end > monthOrdinal(current)) return "No se pueden consultar meses futuros.";
  if (end - start >= 24) return "El rango admite hasta 24 meses inclusive.";
  return null;
}
export function seriesQuery(filter: GraphicFilter): string {
  const range = filter.preset === "CUSTOM" ? { from: filter.from, to: filter.to } : presetRange(filter.reference, filter.preset);
  const params = new URLSearchParams({
    scope: filter.scope,
    fromYear: String(range.from.year), fromMonth: String(range.from.month),
    toYear: String(range.to.year), toMonth: String(range.to.month),
  });
  if (filter.scope === "BRANCH") params.set("branchId", filter.branchId);
  else filter.branchIds?.forEach((id) => params.append("branchIds", id));
  return `/analytics/charts/series?${params.toString()}`;
}
export function matchesSeries(data: ChartSeriesResponse, filter: GraphicFilter): boolean {
  const range = filter.preset === "CUSTOM" ? { from: filter.from, to: filter.to } : presetRange(filter.reference, filter.preset);
  return data.scope === filter.scope && data.from.year === range.from.year && data.from.month === range.from.month
    && data.to.year === range.to.year && data.to.month === range.to.month && !!data.sourceSignature
    && (filter.scope !== "BRANCH" || data.includedBranches.length === 1 && data.includedBranches[0]?.branchId === filter.branchId)
    && (filter.scope !== "CONSOLIDATED" || filter.branchIds === null ||
      data.includedBranches.length === filter.branchIds.length &&
      data.includedBranches.every(({ branchId }) => filter.branchIds?.includes(branchId)));
}
export function monthMetrics(month: ChartSeriesMonth, filter: GraphicFilter): ChartSeriesMetrics | null {
  return filter.scope === "CONSOLIDATED" ? month.consolidated : month.branches.find((branch) => branch.branchId === filter.branchId)?.metrics ?? null;
}
export function monthStatus(month: ChartSeriesMonth, filter: GraphicFilter): string {
  return filter.scope === "CONSOLIDATED" ? month.status :
    month.branches.find((branch) => branch.branchId === filter.branchId)?.status ?? "MISSING";
}
export function compareKpi(current: ChartSeriesMonth | undefined, reference: ChartSeriesMonth | undefined,
  filter: GraphicFilter, key: Exclude<keyof ChartSeriesMetrics, "trafficLight">): ComparisonMetric | null {
  if (!current || !reference || monthStatus(current, filter) !== "COMPLETE" || monthStatus(reference, filter) !== "COMPLETE") return null;
  const after = monthMetrics(current, filter)?.[key], before = monthMetrics(reference, filter)?.[key];
  if (!after || !before || after.status !== "COMPLETE" || before.status !== "COMPLETE" ||
      after.value === null || before.value === null || after.unit !== before.unit) return null;
  try { return compareMetricValues(after.value, before.value, after.unit); }
  catch { return null; }
}
export function kpiChangeText(change: ComparisonMetric | null): string | null {
  if (!change) return null;
  const signed = (value: string, unit: "ARS" | "PERCENT" = change.unit) => `${value.startsWith("-") || value === "0.00" || value === "0.0000" ? "" : "+"}${formatDashboardMetric(value, unit)}`;
  if (change.unit === "PERCENT" && change.percentagePointDifference !== null)
    return `${signed(change.percentagePointDifference).replace(" %", " p.p.")} respecto del mes anterior`;
  if (change.absoluteDifference === null) return null;
  const absolute = signed(change.absoluteDifference);
  return change.relativeVariation !== null ? `${absolute} · ${signed(change.relativeVariation, "PERCENT")} respecto del mes anterior` :
    `${absolute} · variación porcentual no calculable (referencia no positiva)`;
}
export function targetDifferenceText(month: ChartSeriesMonth, filter: GraphicFilter): string | null {
  if (monthStatus(month, filter) !== "COMPLETE") return null;
  const metrics = monthMetrics(month, filter);
  if (!metrics || metrics.income.status !== "COMPLETE" || metrics.targetSales.status !== "COMPLETE" ||
    metrics.income.value === null || metrics.targetSales.value === null) return null;
  try {
    const difference = compareMetricValues(metrics.income.value, metrics.targetSales.value, "ARS").absoluteDifference;
    return difference === null ? null : `Diferencia ventas − objetivo: ${formatDashboardMetric(difference, "ARS")}`;
  } catch { return null; }
}
export const periodLabel = ({ year, month }: Period) => `${MONTHS[month - 1]} ${year}`;
export function statusLabel(status: string): string {
  switch (status) {
    case "COMPLETE": return "Completo";
    case "PARTIAL": return "Parcial";
    case "MISSING": case "NO_EERR": return "Sin EERR";
    case "INVALID": return "Datos inválidos";
    case "EXCLUDED": return "Excluida";
    case "PENDING": return "Pendiente";
    case "EMPTY": return "Vacío";
    case "UNINITIALIZED": return "Sin estructura";
    default: return "No disponible";
  }
}
export function metricText(metric: ChartSeriesMetrics[keyof ChartSeriesMetrics] | null | undefined): string {
  if (!metric) return "—";
  if ("unit" in metric) return metric.value === null ? `— · ${metricReason(metric.reason)}` :
    `${formatDashboardMetric(metric.value, metric.unit)}${metric.status !== "COMPLETE" ? " · parcial" : ""}`;
  return metric.value;
}
/** Number se usa solo para el dibujo; textos y tabla conservan los strings exactos. */
export function plotNumber(value: string | null | undefined): number | null {
  if (value === null || value === undefined || !/^-?\d+\.\d+$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : null;
}
export function axisMoney(value: number): string {
  return `${new Intl.NumberFormat("es-AR", { notation: "compact", maximumFractionDigits: 1 }).format(value).replace(/\u00a0/g, " ")} ARS`;
}
export function axisPercent(value: number): string {
  return `${new Intl.NumberFormat("es-AR", { maximumFractionDigits: 1 }).format(value)} %`;
}
