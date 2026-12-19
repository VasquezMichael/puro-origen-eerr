import "./tsx-loader.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import React, { act } from "react";
import { JSDOM } from "jsdom";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
const { GraphicWorkspace } = await import("../src/app/analisis-grafico/workspace.tsx");
const { SessionContext } = await import("../src/app/session-context.ts");
const ids = ["111111111111111111111111", "222222222222222222222222", "333333333333333333333333"];
const branches = ids.map((id, index) => ({ id, name: `CALLE ${index + 1}`, active: true }));
const amount = (value, unit = "ARS", reason = null) => ({ value, unit, status: value === null ? "NOT_CALCULABLE" : "COMPLETE", reason });
function metricSet(value) {
  return { income: amount(value), costs: amount("10.00"), expenses: amount("5.00"),
    grossMargin: amount(value), grossMarginPercent: amount("50.0000", "PERCENT"),
    netResult: amount(value), netResultPercent: amount("20.0000", "PERCENT"),
    breakEvenSales: amount("30.00"), targetSales: amount(null, "ARS", "GOAL_NOT_CONFIGURED"),
    targetCompliance: amount(null, "PERCENT", "GOAL_NOT_CONFIGURED"),
    trafficLight: { value: "NEUTRAL", status: "NOT_CALCULABLE", reason: "GOAL_NOT_CONFIGURED" } };
}
function fixture(url) {
  const scope = url.searchParams.get("scope"), from = { year: Number(url.searchParams.get("fromYear")), month: Number(url.searchParams.get("fromMonth")) },
    to = { year: Number(url.searchParams.get("toYear")), month: Number(url.searchParams.get("toMonth")) };
  const requested = url.searchParams.getAll("branchIds");
  const included = scope === "BRANCH" ? branches.filter((branch) => branch.id === url.searchParams.get("branchId")) :
    requested.length ? branches.filter((branch) => requested.includes(branch.id)) : branches;
  const count = (to.year - from.year) * 12 + to.month - from.month + 1;
  const months = Array.from({ length: count }, (_, index) => {
    const ordinal = (from.year - 1) * 12 + from.month - 1 + index;
    const year = Math.floor(ordinal / 12) + 1, month = ordinal % 12 + 1;
    const status = index === 1 ? "PARTIAL" : index === 2 ? "MISSING" : "COMPLETE";
    const value = index === 0 ? "0.00" : index === count - 1 ? "-50.00" : "100.00";
    const metrics = status === "MISSING" ? null : metricSet(value);
    return { year, month, status, coverage: { expected: included.length, withEerr: status === "MISSING" ? 0 : included.length,
      complete: status === "COMPLETE" ? included.length : 0 }, sources: [],
      branches: included.map((branch) => ({ branchId: branch.id, name: branch.name, status: status === "MISSING" ? "NO_EERR" : status,
        metrics, categories: [], eerrId: status === "MISSING" ? null : "fixture", revision: 1 })),
      consolidated: metrics, consolidatedCategories: [] };
  });
  return { scope, effectiveScope: { type: requested.length || scope === "BRANCH" ? "FILTERED" : "GLOBAL", baseType: "GLOBAL",
    authorizedCount: branches.length, includedCount: included.length, expectedCount: included.length, label: "Alcance de prueba" },
    from, to, timezone: "America/Argentina/Buenos_Aires", calculationVersion: 3,
    includedBranches: included.map((branch) => ({ branchId: branch.id, name: branch.name })),
    sourceSignature: "fixture-signature", months };
}
async function mount() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost:3000/analisis-grafico" });
  const keys = ["window", "self", "document", "HTMLElement", "fetch", "IS_REACT_ACT_ENVIRONMENT"];
  const old = Object.fromEntries(keys.map((key) => [key, globalThis[key]]));
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
  const calls = [];
  let failNext = 0, delayThree = false;
  globalThis.fetch = async (input, options = {}) => {
    const url = new URL(input), method = options.method ?? "GET";
    calls.push({ url, method });
    assert.equal(method, "GET");
    if (url.pathname === "/branches") return Response.json(branches);
    if (url.pathname !== "/analytics/charts/series") throw Error(`Solicitud inesperada ${url.pathname}`);
    if (delayThree && Number(url.searchParams.get("toMonth")) - Number(url.searchParams.get("fromMonth")) === 2)
      await new Promise((resolve) => setTimeout(resolve, 80));
    if (failNext) { const status = failNext; failNext = 0; return Response.json({ message: "Fallo simulado" }, { status }); }
    return Response.json(fixture(url));
  };
  const router = { push() {}, replace() {}, prefetch() {}, back() {}, forward() {}, refresh() {} };
  const user = { id: "fixture", name: "Admin", email: "admin@example.invalid", isAdmin: true, branchAccesses: [], mustChangePassword: false };
  const session = { user, requestLogout() {}, loggingOut: false, error: "" };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.window.document.getElementById("root"));
  await act(async () => root.render(React.createElement(AppRouterContext.Provider, { value: router },
    React.createElement(SessionContext.Provider, { value: session }, React.createElement(GraphicWorkspace, { user })))));
  const settle = async () => { await act(async () => new Promise((resolve) => setTimeout(resolve, 15))); };
  const until = async (condition) => {
    for (let i = 0; i < 30; i++) { await settle(); if (condition()) return; }
    assert.fail(`No apareció el estado esperado: ${dom.window.document.body.textContent.slice(0, 500)}`);
  };
  await until(() => dom.window.document.querySelector("table tbody tr"));
  await until(() => !dom.window.document.querySelector("button.refresh")?.disabled);
  const click = async (element) => { assert.ok(element); await act(async () => element.click()); await settle(); };
  const button = (label) => [...dom.window.document.querySelectorAll("button")].find((item) => item.textContent.trim() === label);
  const select = async (label, value) => {
    const element = dom.window.document.querySelector(`select[aria-label="${label}"]`);
    assert.ok(element);
    await act(async () => { element.value = value; element.dispatchEvent(new dom.window.Event("change", { bubbles: true })); });
    await settle();
  };
  return { dom, calls, until, settle, click, button, select,
    fail(status) { failNext = status; }, delayThree(value) { delayThree = value; },
    async close() { await act(async () => root.unmount()); dom.window.close(); Object.assign(globalThis, old); } };
}

test("perspectivas, rangos, sucursal autorizada y consolidado filtrado actualizan sin navegación", { concurrency: false }, async () => {
  const ui = await mount();
  try {
    assert.equal(ui.dom.window.document.querySelectorAll("table tbody tr").length, 6);
    await ui.select("Rango temporal", "3");
    await ui.until(() => ui.dom.window.document.querySelectorAll("table tbody tr").length === 3);
    assert.equal(ui.calls.at(-1).url.pathname, "/analytics/charts/series");
    await ui.select("Rango temporal", "12");
    await ui.until(() => ui.dom.window.document.querySelectorAll("table tbody tr").length === 12);
    const radio = [...ui.dom.window.document.querySelectorAll('input[type="radio"]')].find((item) => item.parentElement.textContent.includes("Sucursal individual"));
    await ui.click(radio);
    await ui.until(() => ui.calls.at(-1).url.searchParams.get("scope") === "BRANCH");
    assert.equal(ui.calls.at(-1).url.searchParams.get("branchId"), ids[0]);
    await ui.select("Sucursal del análisis", ids[1]);
    await ui.until(() => ui.calls.at(-1).url.searchParams.get("branchId") === ids[1]);
    const consolidated = [...ui.dom.window.document.querySelectorAll('input[type="radio"]')].find((item) => item.parentElement.textContent.includes("Consolidado"));
    await ui.click(consolidated);
    const third = [...ui.dom.window.document.querySelectorAll('input[type="checkbox"]')].find((item) => item.parentElement.textContent.includes("CALLE 3"));
    await ui.click(third);
    await ui.until(() => ui.calls.at(-1).url.searchParams.getAll("branchIds").length === 2);
    assert.deepEqual(ui.calls.at(-1).url.searchParams.getAll("branchIds"), ids.slice(0, 2));
    assert.match(ui.dom.window.document.body.textContent, /2 de 3 sucursales autorizadas/);
  } finally { await ui.close(); }
});
test("ausencia, parcial, cero, negativo y objetivo no calculable conservan tabla y estados", { concurrency: false }, async () => {
  const ui = await mount();
  try {
    const table = ui.dom.window.document.querySelector("table").textContent;
    assert.match(table, /Parcial/);
    assert.match(table, /Sin EERR/);
    assert.match(table, /0,00 ARS/);
    assert.match(table, /-50,00 ARS/);
    assert.match(table, /No hay meta configurada/);
    assert.doesNotMatch(table, /NaN|Infinity/);
    assert.equal(ui.dom.window.document.querySelectorAll(".chartCard").length, 3);
    assert.equal(ui.dom.window.document.querySelectorAll('[data-testid="graphic-chart"]').length, 3);
    assert.equal(ui.dom.window.document.querySelectorAll(".recharts-responsive-container").length, 3);
    assert.match(ui.dom.window.document.body.textContent, /EERR completos \/ parciales \/ ausentes/);
  } finally { await ui.close(); }
});
test("rango personalizado aplica meses inclusivos y rechaza más de 24 sin consultar", { concurrency: false }, async () => {
  const ui = await mount();
  try {
    await ui.select("Rango temporal", "CUSTOM");
    const form = ui.dom.window.document.querySelector("form");
    const setMonth = async (label, value) => {
      const input = ui.dom.window.document.querySelector(`input[aria-label="${label}"]`);
      assert.ok(input);
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(ui.dom.window.HTMLInputElement.prototype, "value").set;
        setter.call(input, value);
        input.dispatchEvent(new ui.dom.window.Event("input", { bubbles: true }));
        input.dispatchEvent(new ui.dom.window.Event("change", { bubbles: true }));
      });
    };
    await setMonth("Mes inicial", "2025-01");
    await setMonth("Mes final", "2025-03");
    await act(async () => form.dispatchEvent(new ui.dom.window.Event("submit", { bubbles: true, cancelable: true })));
    await ui.until(() => ui.calls.at(-1).url.searchParams.get("fromYear") === "2025");
    assert.equal(ui.calls.at(-1).url.searchParams.get("toMonth"), "3");
    assert.equal(ui.dom.window.document.querySelectorAll("table tbody tr").length, 3);
    const before = ui.calls.length;
    await setMonth("Mes inicial", "2024-01");
    await setMonth("Mes final", "2026-11");
    await act(async () => form.dispatchEvent(new ui.dom.window.Event("submit", { bubbles: true, cancelable: true })));
    assert.match(ui.dom.window.document.body.textContent, /hasta 24 meses/);
    assert.equal(ui.calls.length, before);
  } finally { await ui.close(); }
});
test("error y reintento; respuestas obsoletas no reemplazan el rango nuevo", { concurrency: false }, async () => {
  const ui = await mount();
  try {
    ui.fail(500);
    await ui.click(ui.button("Actualizar gráficos"));
    await ui.until(() => !!ui.dom.window.document.querySelector('[role="alert"]'));
    assert.match(ui.dom.window.document.body.textContent, /Reintentar/);
    await ui.click(ui.button("Reintentar"));
    await ui.until(() => !ui.dom.window.document.querySelector('[role="alert"]'));
    ui.delayThree(true);
    await ui.select("Rango temporal", "3");
    await ui.select("Rango temporal", "12");
    await ui.until(() => ui.dom.window.document.querySelectorAll("table tbody tr").length === 12);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(ui.dom.window.document.querySelectorAll("table tbody tr").length, 12);
    assert.ok(ui.calls.every((call) => call.method === "GET"));
  } finally { await ui.close(); }
});
