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
test("SVG muestra valores reales, huecos, controles de serie y tooltip accesible", () => {
  const months = [month(9, "COMPLETE", "0.00"), month(10, "MISSING", null), month(11, "PARTIAL", "-50.00")];
  const html = renderToStaticMarkup(React.createElement(LineChart, { title: "Evolución financiera", months, filter,
    specs: [{ key: "income", label: "Ingresos", color: "#236b56" }] }));
  assert.match(html, /<svg/);
  assert.match(html, /aria-label="Ingresos, Septiembre 2026: 0,00 ARS/);
  assert.match(html, /aria-label="Ingresos, Noviembre 2026: -50,00 ARS/);
  assert.doesNotMatch(html, /Octubre 2026: 0,00 ARS|NaN|Infinity/);
  assert.match(html, /type="checkbox"/);
});
