import "./tsx-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
const model = await import("../src/app/analisis-grafico/graphic-model.ts");
const { LineChart } = await import("../src/app/analisis-grafico/line-chart.tsx");
const reference = { year: 2026, month: 11 };
const filter = { scope: "CONSOLIDATED", branchId: "", branchIds: null, preset: 6,
  reference, from: { year: 2026, month: 6 }, to: reference };
const metric = (value, unit = "ARS", status = "COMPLETE", reason = null) => ({ value, unit, status, reason });
const metrics = (income = "100.00") => ({ income: metric(income), costs: metric("40.00"), expenses: metric("20.00"),
  grossMargin: metric("60.00"), grossMarginPercent: metric("60.0000", "PERCENT"),
  netResult: metric("40.00"), netResultPercent: metric("40.0000", "PERCENT"),
  breakEvenSales: metric("33.33"), targetSales: metric("75.00"), targetCompliance: metric("133.3333", "PERCENT"),
  trafficLight: { value: "GREEN", status: "COMPLETE", reason: null } });
const month = (month, status = "COMPLETE", income = "100.00") => ({ year: 2026, month, status, consolidated: metrics(income), branches: [],
  coverage: { expected: 1, withEerr: status === "MISSING" ? 0 : 1, complete: status === "COMPLETE" ? 1 : 0 } });

test("rangos 3/6/12, calendario de negocio y URL del contrato", () => {
  assert.deepEqual(model.businessMonth(new Date("2026-12-01T01:00:00Z")), reference);
  assert.deepEqual(model.presetRange(reference, 3), { from: { year: 2026, month: 9 }, to: reference });
  assert.deepEqual(model.presetRange(reference, 6), { from: { year: 2026, month: 6 }, to: reference });
  assert.deepEqual(model.presetRange(reference, 12), { from: { year: 2025, month: 12 }, to: reference });
  assert.match(model.seriesQuery(filter), /scope=CONSOLIDATED.*fromYear=2026.*fromMonth=6.*toMonth=11/);
  assert.match(model.seriesQuery({ ...filter, scope: "BRANCH", branchId: "abc" }), /branchId=abc/);
  assert.deepEqual(new URLSearchParams(model.seriesQuery({ ...filter, branchIds: ["a", "b"] }).split("?")[1]).getAll("branchIds"), ["a", "b"]);
});
test("rango personalizado valida orden, máximo 24 y futuro", () => {
  assert.equal(model.rangeError({ year: 2025, month: 1 }, { year: 2026, month: 12 }, { year: 2026, month: 12 }), null);
  assert.match(model.rangeError({ year: 2024, month: 11 }, reference, reference), /24 meses/);
  assert.match(model.rangeError(reference, { year: 2026, month: 10 }, reference), /inicial/);
  assert.match(model.rangeError(reference, { year: 2026, month: 12 }, reference), /futuros/);
  assert.equal(model.parseMonthInput("2026-09")?.month, 9);
  assert.equal(model.parseMonthInput("2026-13"), null);
});
test("rechaza respuestas antiguas y conserva ceros, negativos y motivos sin recalcular", () => {
  const data = { scope: "CONSOLIDATED", from: filter.from, to: filter.to, sourceSignature: "sig", includedBranches: [{ branchId: "a" }] };
  assert.equal(model.matchesSeries(data, filter), true);
  assert.equal(model.matchesSeries({ ...data, to: { year: 2026, month: 10 } }, filter), false);
  assert.equal(model.matchesSeries(data, { ...filter, branchIds: ["b"] }), false);
  assert.match(model.metricText(metric("0.00")), /0,00 ARS/);
  assert.match(model.metricText(metric("-50.00")), /-50,00 ARS/);
  assert.match(model.metricText(metric(null, "ARS", "NOT_CALCULABLE", "ZERO_REVENUE")), /No calculable/);
  assert.equal(model.plotNumber(null), null);
  assert.equal(model.plotNumber("Infinity"), null);
});
test("KPI compara importes exactos y márgenes en puntos porcentuales", () => {
  const previous = month(10, "COMPLETE", "100.00");
  const current = month(11, "COMPLETE", "120.25");
  current.consolidated.grossMarginPercent.value = "55.0000";
  assert.equal(model.compareKpi(current, previous, filter, "income").absoluteDifference, "20.25");
  assert.equal(model.compareKpi(current, previous, filter, "income").relativeVariation, "20.2500");
  assert.match(model.kpiChangeText(model.compareKpi(current, previous, filter, "income")), /\+20,25 ARS.*\+20,2500 %/);
  assert.equal(model.compareKpi(current, previous, filter, "grossMarginPercent").percentagePointDifference, "-5.0000");
  assert.match(model.kpiChangeText(model.compareKpi(current, previous, filter, "grossMarginPercent")), /-5,0000 p\.p\./);
});
test("referencia cero conserva diferencia absoluta y no inventa variación; parcial bloquea comparación", () => {
  const zero = month(10, "COMPLETE", "0.00");
  const current = month(11, "COMPLETE", "-50.00");
  const comparison = model.compareKpi(current, zero, filter, "income");
  assert.equal(comparison.absoluteDifference, "-50.00");
  assert.equal(comparison.relativeVariation, null);
  assert.match(model.kpiChangeText(comparison), /referencia no positiva/);
  assert.equal(model.compareKpi(month(11, "PARTIAL", "100.00"), zero, filter, "income"), null);
  assert.equal(model.compareKpi(month(11, "COMPLETE", null), zero, filter, "income"), null);
  assert.equal(model.axisMoney(1500000), "1,5 M ARS");
  assert.equal(model.axisPercent(-12.5), "-12,5 %");
});
test("tooltip de objetivos muestra diferencia exacta solo con datos definitivos", () => {
  assert.equal(model.targetDifferenceText(month(11, "COMPLETE", "100.00"), filter), "Diferencia ventas − objetivo: 25,00 ARS");
  assert.equal(model.targetDifferenceText(month(11, "PARTIAL", "100.00"), filter), null);
  const unavailable = month(11);
  unavailable.consolidated.targetSales.value = null;
  assert.equal(model.targetDifferenceText(unavailable, filter), null);
});
test("Recharts reserva una caja estable durante SSR para evitar diferencias de hidratación", () => {
  const html = renderToStaticMarkup(React.createElement(LineChart, { title: "Evolución financiera", months: [month(11)], filter,
    specs: [{ key: "income", label: "Ingresos", color: "#236b56" }] }));
  assert.match(html, /recharts-responsive-container/);
  assert.match(html, /data-kind="financial"/);
  assert.doesNotMatch(html, /NaN|Infinity/);
});
