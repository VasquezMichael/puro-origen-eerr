"use client";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { ChartSeriesMetrics, ChartSeriesResponse } from "@puro-origen/shared-types";
import { eerrApi, EerrApiError } from "../eerr/api";
import { WorkspaceShell } from "../eerr/workspace-shell";
import { metricReason, trafficLightLabel } from "../dashboard-model";
import { roleLabel, type SessionUser } from "../session-model";
import { LineChart, type PlotSpec } from "./line-chart";
import { businessMonth, compareKpi, kpiChangeText, matchesSeries, metricText, monthInput, monthMetrics, monthStatus, parseMonthInput, periodLabel, presetRange, rangeError, seriesQuery, statusLabel, type GraphicFilter, type Preset } from "./graphic-model";
import styles from "./workspace.module.css";

type Branch = { id: string; name: string; active: boolean };
type Snapshot = { data: ChartSeriesResponse; filter: GraphicFilter; request: string };
const financial: PlotSpec[] = [
  { key: "income", label: "Ingresos", color: "#236b56" },
  { key: "costs", label: "Costos", color: "#bd6f27" },
  { key: "expenses", label: "Gastos", color: "#7256a0" },
  { key: "netResult", label: "Resultado neto", color: "#25609a" },
];
const margins: PlotSpec[] = [
  { key: "grossMarginPercent", label: "Margen bruto", color: "#236b56" },
  { key: "netResultPercent", label: "Margen neto", color: "#7256a0" },
];
const targets: PlotSpec[] = [
  { key: "income", label: "Ingresos reales", color: "#236b56" },
  { key: "targetSales", label: "Objetivo de ventas", color: "#a06024" },
  { key: "breakEvenSales", label: "Punto de equilibrio", color: "#7256a0" },
];
const indicators: { key: Exclude<keyof ChartSeriesMetrics, "trafficLight">; label: string; priority?: boolean }[] = [
  { key: "income", label: "Ingresos", priority: true },
  { key: "netResult", label: "Resultado neto", priority: true },
  { key: "netResultPercent", label: "Margen neto %", priority: true },
  { key: "targetSales", label: "Objetivo de ventas", priority: true },
  { key: "targetCompliance", label: "Cumplimiento", priority: true },
  { key: "costs", label: "Costos" }, { key: "expenses", label: "Gastos" },
  { key: "grossMargin", label: "Margen bruto" }, { key: "grossMarginPercent", label: "Margen bruto %" },
  { key: "breakEvenSales", label: "Punto de equilibrio" },
];
const initialFilter = (): GraphicFilter => {
  const reference = businessMonth(new Date());
  return { scope: "CONSOLIDATED", branchId: "", branchIds: null, preset: 6,
    reference, ...presetRange(reference, 6) };
};
function errorMessage(error: unknown): string {
  if (error instanceof EerrApiError) {
    if (error.status === 409) return "Los EERR cambiaron durante la consulta. Reintentá para obtener una vista consistente.";
    if (error.status === 400) return "El rango o los filtros no son válidos. Revisalos e intentá nuevamente.";
    if (error.status === 401 || error.status === 403) return "Tu sesión no permite consultar este análisis.";
    if (error.status === 404) return "La sucursal seleccionada ya no está disponible.";
  }
  return "No pudimos cargar el análisis. Intentá nuevamente.";
}

export function GraphicWorkspace({ user }: { user: SessionUser }) {
  const [filter, setFilter] = useState<GraphicFilter>(initialFilter);
  const [branches, setBranches] = useState<Branch[] | null>(null);
  const [branchError, setBranchError] = useState("");
  const [branchAttempt, setBranchAttempt] = useState(0);
  const [customFrom, setCustomFrom] = useState(() => monthInput(initialFilter().from));
  const [customTo, setCustomTo] = useState(() => monthInput(initialFilter().to));
  const [filterError, setFilterError] = useState("");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const generation = useRef(0);
  const current = useMemo(() => businessMonth(new Date()), []);

  useEffect(() => {
    const controller = new AbortController();
    eerrApi<Branch[]>("/branches", { signal: controller.signal }).then((list) => {
      if (controller.signal.aborted) return;
      setBranches(list);
      if (list.length === 0) setLoading(false);
      setBranchError("");
      setFilter((previous) => ({ ...previous, branchId: list.some((branch) => branch.id === previous.branchId)
        ? previous.branchId : list[0]?.id ?? "", branchIds: previous.branchIds?.filter((id) => list.some((branch) => branch.id === id)) ?? null }));
    }).catch((error: unknown) => { if (!controller.signal.aborted) { setBranchError(errorMessage(error)); setLoading(false); } });
    return () => controller.abort();
  }, [branchAttempt]);

  const path = seriesQuery(filter);
  const requestKey = `${path}:${refresh}`;
  useEffect(() => {
    if (!branches || filter.scope === "BRANCH" && !filter.branchId) {
      return;
    }
    const controller = new AbortController();
    const request = ++generation.current;
    const selected = filter;
    const pending = window.setTimeout(() => setLoading(true), 0);
    eerrApi<ChartSeriesResponse>(path, { signal: controller.signal }).then((data) => {
      if (controller.signal.aborted || request !== generation.current) return;
      if (!matchesSeries(data, selected)) throw new Error("Respuesta de serie incoherente");
      setSnapshot({ data, filter: selected, request: requestKey });
      setLoadError("");
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && request === generation.current) setLoadError(errorMessage(error));
    }).finally(() => {
      window.clearTimeout(pending);
      if (!controller.signal.aborted && request === generation.current) setLoading(false);
    });
    return () => { window.clearTimeout(pending); controller.abort(); };
  }, [branches, filter, path, requestKey]);

  const applyCustom = (event: FormEvent) => {
    event.preventDefault();
    const from = parseMonthInput(customFrom), to = parseMonthInput(customTo);
    const issue = !from || !to ? "Elegí dos meses válidos." : rangeError(from, to, current);
    if (issue) { setFilterError(issue); return; }
    setFilterError("");
    setFilter((previous) => ({ ...previous, preset: "CUSTOM", from: from!, to: to! }));
  };
  const selectPreset = (value: Preset) => {
    setFilterError("");
    setFilter((previous) => ({ ...previous, preset: value }));
  };
  const setReference = (value: string) => {
    const period = parseMonthInput(value);
    if (!period || rangeError(period, period, current)) { setFilterError("Elegí un mes de referencia no futuro."); return; }
    setFilterError("");
    setFilter((previous) => ({ ...previous, reference: period }));
  };
  const toggleBranch = (id: string) => {
    const currentIds = filter.branchIds ?? branches?.map((branch) => branch.id) ?? [];
    const next = currentIds.includes(id) ? currentIds.filter((value) => value !== id) : [...currentIds, id];
    if (!next.length) { setFilterError("Elegí al menos una sucursal para el consolidado."); return; }
    setFilterError("");
    setFilter((previous) => ({ ...previous, branchIds: next }));
  };
  const displayed = snapshot?.data;
  const shownFilter = snapshot?.filter;
  const stale = !!snapshot && snapshot.request !== requestKey;
  const latest = displayed?.months.at(-1);
  const previous = displayed?.months.at(-2);
  const latestMetrics = latest && shownFilter ? monthMetrics(latest, shownFilter) : null;
  const previousMetrics = previous && shownFilter ? monthMetrics(previous, shownFilter) : null;
  const nonDefinitive = displayed && shownFilter ? displayed.months.filter((month) => monthStatus(month, shownFilter) !== "COMPLETE").length : 0;
  return <WorkspaceShell section="charts" title="Análisis gráfico" role={roleLabel(user)} isAdmin={user.isAdmin}>
    <div className={styles.workspace}>
      <header className={styles.heading}><p className={styles.eyebrow}>Evolución financiera</p><h1>Análisis gráfico</h1><p>Consultá la evolución mensual de los EERR dentro de tu alcance autorizado.</p></header>
      <section className={styles.filters} aria-label="Filtros del análisis gráfico">
        <fieldset className={styles.perspective}><legend>Perspectiva</legend>
          <label><input type="radio" name="graphic-scope" checked={filter.scope === "CONSOLIDATED"} onChange={() => setFilter((previous) => ({ ...previous, scope: "CONSOLIDATED" }))} /> Consolidado</label>
          <label><input type="radio" name="graphic-scope" checked={filter.scope === "BRANCH"} onChange={() => setFilter((previous) => ({ ...previous, scope: "BRANCH" }))} /> Sucursal individual</label>
        </fieldset>
        <div className={styles.filterGrid}>
          <label>Rango<select aria-label="Rango temporal" value={filter.preset} onChange={(event) => selectPreset(event.target.value === "CUSTOM" ? "CUSTOM" : Number(event.target.value) as 3 | 6 | 12)}>
            <option value={3}>Últimos 3 meses</option><option value={6}>Últimos 6 meses</option><option value={12}>Últimos 12 meses</option><option value="CUSTOM">Personalizado</option>
          </select></label>
          <label>Mes de referencia<input aria-label="Mes de referencia" type="month" value={monthInput(filter.reference)} max={monthInput(current)} disabled={filter.preset === "CUSTOM"} onChange={(event) => setReference(event.target.value)} /></label>
          {filter.scope === "BRANCH" && <label>Sucursal<select aria-label="Sucursal del análisis" value={filter.branchId} disabled={!branches?.length} onChange={(event) => setFilter((previous) => ({ ...previous, branchId: event.target.value }))}>
            {!branches?.length && <option value="">Sin sucursales</option>}
            {branches?.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}{branch.active ? "" : " (inactiva)"}</option>)}
          </select></label>}
        </div>
        {filter.preset === "CUSTOM" && <form className={styles.customRange} onSubmit={applyCustom}>
          <label>Desde<input aria-label="Mes inicial" type="month" value={customFrom} max={monthInput(current)} onChange={(event) => setCustomFrom(event.target.value)} /></label>
          <label>Hasta<input aria-label="Mes final" type="month" value={customTo} max={monthInput(current)} onChange={(event) => setCustomTo(event.target.value)} /></label>
          <button type="submit">Aplicar rango</button>
        </form>}
        {filter.scope === "CONSOLIDATED" && branches && branches.length > 1 && <details className={styles.branchFilter}>
          <summary>Sucursales incluidas ({filter.branchIds?.length ?? branches.length} de {branches.length})</summary>
          <button type="button" onClick={() => setFilter((previous) => ({ ...previous, branchIds: null }))}>Incluir todas</button>
          <div className={styles.branchChoices}>{branches.map((branch) => <label key={branch.id}>
            <input type="checkbox" checked={filter.branchIds === null || filter.branchIds.includes(branch.id)} onChange={() => toggleBranch(branch.id)} />{branch.name}
          </label>)}</div>
        </details>}
        {filterError && <p role="alert" className={styles.error}>{filterError}</p>}
        {branchError && <p role="alert" className={styles.error}>{branchError} <button onClick={() => setBranchAttempt((value) => value + 1)}>Reintentar sucursales</button></p>}
        <button className={styles.refresh} disabled={loading || !branches} onClick={() => setRefresh((value) => value + 1)}>Actualizar gráficos</button>
      </section>
      <div role="status" aria-live="polite" className={styles.live}>
        {loading ? "Actualizando gráficos…" : loadError ? "No se pudo actualizar el análisis." : "Análisis actualizado."}
      </div>
      {loadError && <p role="alert" className={styles.error}>{loadError} <button onClick={() => setRefresh((value) => value + 1)}>Reintentar</button></p>}
      {stale && displayed && <p className={styles.stale}>Se muestra la selección anterior mientras se carga o reintenta el nuevo rango.</p>}
      {!branches && !branchError && <p>Consultando sucursales autorizadas…</p>}
      {branches?.length === 0 && <p className={styles.empty}>No tenés sucursales accesibles para este análisis.</p>}
      {displayed && shownFilter && <div aria-busy={loading}>
        <section className={styles.summary} aria-label="Cobertura y calidad de datos">
          <div className={styles.summaryLead}><p className={styles.eyebrow}>Período consultado</p><h2>{periodLabel(displayed.from)} – {periodLabel(displayed.to)}</h2>
            <p>{displayed.effectiveScope.label} · {displayed.effectiveScope.includedCount} de {displayed.effectiveScope.authorizedCount} sucursales autorizadas</p>
            <p className={styles.small}>Versión de cálculo {displayed.calculationVersion} · Fuentes {displayed.sourceSignature.slice(0, 12)}…</p></div>
          {latest && <div className={styles.coverageStats}>
            <div><span>Sucursales incluidas</span><strong>{displayed.includedBranches.length}</strong></div>
            <div><span>Esperadas · último mes</span><strong>{latest.coverage.expected}</strong></div>
            <div><span>EERR completos / parciales / ausentes</span><strong>{latest.coverage.complete} / {Math.max(0, latest.coverage.withEerr - latest.coverage.complete)} / {Math.max(0, latest.coverage.expected - latest.coverage.withEerr)}</strong></div>
            <div><span>Meses no definitivos</span><strong>{nonDefinitive} de {displayed.months.length}</strong></div>
          </div>}
          {latest && monthStatus(latest, shownFilter) !== "COMPLETE" && <p className={styles.coverageWarning}>Resultado {statusLabel(monthStatus(latest, shownFilter)).toLowerCase()}: los indicadores del último mes no son definitivos.</p>}
        </section>
        {shownFilter.scope === "CONSOLIDATED" && <p className={styles.note}>El Objetivo de Venta consolidado es una simulación con el margen predeterminado del 20 %. No suma las metas locales.</p>}
        {latest && <section className={styles.section} aria-label="Indicadores del último mes">
          <h2>Indicadores · {periodLabel(latest)}</h2>
          <div className={styles.indicators}>{indicators.map(({ key, label, priority }) => {
            const change = shownFilter ? compareKpi(latest, previous, shownFilter, key) : null;
            const changeText = kpiChangeText(change);
            return <div key={key} className={`${styles.indicator} ${priority ? styles.priority : ""}`}>
              <span>{label}</span><strong>{metricText(latestMetrics?.[key])}</strong>
              {latest && monthStatus(latest, shownFilter) !== "COMPLETE" ? <em>{statusLabel(monthStatus(latest, shownFilter))} · dato no definitivo</em> :
                latestMetrics?.[key]?.status !== "COMPLETE" && <em>{latestMetrics?.[key]?.status === "BLOCKED" ? "Dato pendiente" : "No calculable"}</em>}
              {previous && <small>{periodLabel(previous)}: {metricText(previousMetrics?.[key])}</small>}
              {changeText && <small className={styles.delta}>{changeText}</small>}
            </div>;
          })}</div>
          {latestMetrics && <p className={styles.traffic}>Semáforo: <strong>{trafficLightLabel(latestMetrics.trafficLight.value)}</strong>{latestMetrics.trafficLight.reason && ` · ${metricReason(latestMetrics.trafficLight.reason)}`}</p>}
        </section>}
        <div className={styles.charts}>
          <LineChart title="Evolución financiera" months={displayed.months} filter={shownFilter} specs={financial} kind="financial" />
          <LineChart title="Márgenes" months={displayed.months} filter={shownFilter} specs={margins} kind="margins" />
          <LineChart title="Ventas y objetivos" months={displayed.months} filter={shownFilter} specs={targets} kind="targets" />
        </div>
        <section className={styles.section} aria-label="Tabla accesible de series mensuales"><h2>Datos mensuales</h2><p>Importes y porcentajes exactos recibidos de la API. Un guion indica ausencia o dato no calculable.</p>
          <div className={styles.tableScroll} tabIndex={0}><table><caption>Serie mensual de {periodLabel(displayed.from)} a {periodLabel(displayed.to)}</caption>
            <thead><tr><th scope="col">Mes</th><th scope="col">Estado</th><th scope="col">Cobertura</th>{indicators.map(({ key, label }) => <th scope="col" key={key}>{label}</th>)}<th scope="col">Semáforo</th></tr></thead>
            <tbody>{displayed.months.map((month) => {
              const metrics = monthMetrics(month, shownFilter);
              return <tr key={`${month.year}-${month.month}`}><th scope="row">{periodLabel(month)}</th><td>{statusLabel(monthStatus(month, shownFilter))}</td><td>{month.coverage.withEerr}/{month.coverage.expected}</td>
                {indicators.map(({ key }) => <td key={key}>{metricText(metrics?.[key])}</td>)}
                <td>{metrics ? trafficLightLabel(metrics.trafficLight.value) : "—"}</td></tr>;
            })}</tbody></table></div>
        </section>
      </div>}
    </div>
  </WorkspaceShell>;
}
