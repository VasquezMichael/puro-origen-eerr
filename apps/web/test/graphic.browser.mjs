// Chromium con API simulada. Requiere PLAYWRIGHT_MODULE, BROWSER_BINARY y web en 127.0.0.1:3100.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href);
const browser = await chromium.launch({ executablePath: process.env.BROWSER_BINARY, headless: true });
const origin = process.env.WEB_TEST_ORIGIN ?? "http://127.0.0.1:3100";
const ids = ["111111111111111111111111", "222222222222222222222222", "333333333333333333333333"];
const branches = ids.map((id, index) => ({ id, name: `CALLE ${index + 1}`, active: true }));
const metric = (value, unit = "ARS", reason = null) => ({ value, unit, reason, status: value === null ? "NOT_CALCULABLE" : "COMPLETE" });
function metrics(value) {
  return { income: metric(value), costs: metric("10.00"), expenses: metric("5.00"), grossMargin: metric("50.00"),
    grossMarginPercent: metric("50.0000", "PERCENT"), netResult: metric(value), netResultPercent: metric("20.0000", "PERCENT"),
    breakEvenSales: metric("30.00"), targetSales: metric(null, "ARS", "GOAL_NOT_CONFIGURED"),
    targetCompliance: metric(null, "PERCENT", "GOAL_NOT_CONFIGURED"),
    trafficLight: { value: "NEUTRAL", status: "NOT_CALCULABLE", reason: "GOAL_NOT_CONFIGURED" } };
}
function fixture(url) {
  const scope = url.searchParams.get("scope"), from = { year: Number(url.searchParams.get("fromYear")), month: Number(url.searchParams.get("fromMonth")) },
    to = { year: Number(url.searchParams.get("toYear")), month: Number(url.searchParams.get("toMonth")) };
  const selected = url.searchParams.getAll("branchIds");
  const included = scope === "BRANCH" ? branches.filter((branch) => branch.id === url.searchParams.get("branchId")) :
    selected.length ? branches.filter((branch) => selected.includes(branch.id)) : branches;
  const count = (to.year - from.year) * 12 + to.month - from.month + 1;
  const months = Array.from({ length: count }, (_, index) => {
    const ordinal = (from.year - 1) * 12 + from.month - 1 + index;
    const year = Math.floor(ordinal / 12) + 1, month = ordinal % 12 + 1;
    const status = index === 1 ? "PARTIAL" : index === 2 ? "MISSING" : "COMPLETE";
    const value = index === 0 ? "0.00" : index === count - 1 ? "-50.00" : "100.00";
    const row = status === "MISSING" ? null : metrics(value);
    return { year, month, status, coverage: { expected: included.length, withEerr: row ? included.length : 0,
      complete: status === "COMPLETE" ? included.length : 0 }, sources: [], consolidated: row, consolidatedCategories: [],
      branches: included.map((branch) => ({ branchId: branch.id, name: branch.name, metrics: row,
        status: row ? status : "NO_EERR", eerrId: row ? "fixture" : null, revision: row ? 1 : null, categories: [] })) };
  });
  return { scope, effectiveScope: { type: selected.length || scope === "BRANCH" ? "FILTERED" : "GLOBAL", baseType: "GLOBAL",
    authorizedCount: branches.length, includedCount: included.length, expectedCount: included.length, label: "Alcance de prueba" },
    from, to, timezone: "America/Argentina/Buenos_Aires", calculationVersion: 3,
    includedBranches: included.map((branch) => ({ branchId: branch.id, name: branch.name })), sourceSignature: "fixture", months };
}
try {
  for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true });
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date("2026-11-15T12:00:00Z"));
    const errors = [], requests = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.route("**/*", async (route) => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (url.origin !== "http://localhost:3001") { errors.push(`Origen inesperado: ${url.origin}`); return route.abort(); }
      const headers = { "access-control-allow-origin": origin, "access-control-allow-credentials": "true",
        "access-control-allow-methods": "GET,OPTIONS", "access-control-allow-headers": "content-type" };
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      requests.push(`${request.method()} ${url.pathname}${url.search}`);
      if (request.method() !== "GET") { errors.push(`Escritura inesperada: ${request.method()}`); return route.abort(); }
      let body;
      if (url.pathname === "/auth/me") body = { user: { id: "fixture", name: "Admin", email: "admin@example.invalid", isAdmin: true, branchAccesses: [], mustChangePassword: false } };
      else if (url.pathname === "/branches") body = branches;
      else if (url.pathname === "/analytics/charts/series") body = fixture(url);
      else { errors.push(`API inesperada: ${url.pathname}`); return route.abort(); }
      try { await route.fulfill({ status: 200, headers, json: body }); } catch { /* Navegación abortada. */ }
    });
    await page.goto(`${origin}/analisis-grafico`);
    await page.getByRole("heading", { name: "Análisis gráfico" }).waitFor();
    await page.locator("table tbody tr").first().waitFor();
    assert.equal(await page.locator("table tbody tr").count(), 6);
    assert.equal(await page.getByTestId("graphic-chart").count(), 3);
    await page.getByTestId("graphic-chart").first().locator("svg").waitFor();
    assert.equal(await page.getByTestId("graphic-chart").locator("svg").count(), 3);
    assert.match(await page.getByTestId("graphic-chart").first().innerText(), /ARS/);
    assert.match(await page.getByTestId("graphic-chart").nth(1).innerText(), /%/);
    assert.match(await page.locator("main").innerText(), /0,00 ARS[\s\S]*-50,00 ARS/);
    assert.match(await page.locator("table").innerText(), /Sin EERR|Parcial/);
    const geometry = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: innerWidth,
      table: document.querySelector("table").scrollWidth, tableContainer: document.querySelector("table").parentElement.clientWidth }));
    assert.ok(geometry.page <= geometry.viewport + 1, JSON.stringify(geometry));
    assert.ok(geometry.table > geometry.tableContainer || width >= 1440);
    if (width === 1440 || width === 390) await page.screenshot({ path: join(tmpdir(), `grf02-dashboard-${width}.png`), fullPage: true });
    await page.getByRole("combobox", { name: "Rango temporal" }).selectOption("3");
    await page.waitForFunction(() => document.querySelectorAll("table tbody tr").length === 3);
    await page.getByRole("radio", { name: "Sucursal individual" }).check();
    await page.waitForFunction(() => document.querySelector("select[aria-label='Sucursal del análisis']"));
    await page.getByRole("combobox", { name: "Sucursal del análisis" }).selectOption(ids[1]);
    await page.waitForFunction((id) => document.querySelector("select[aria-label='Sucursal del análisis']")?.value === id, ids[1]);
    assert.ok(requests.some((value) => value.includes(`branchId=${ids[1]}`)));
    await page.getByRole("radio", { name: "Consolidado" }).check();
    await page.locator("summary").filter({ hasText: "Sucursales incluidas" }).click();
    await page.getByRole("checkbox", { name: "CALLE 3" }).uncheck();
    await page.waitForFunction(() => document.querySelector("main")?.textContent?.includes("2 de 3 sucursales autorizadas"));
    const point = page.locator('[data-testid="graphic-point"][aria-label^="Gastos,"]').first();
    await point.focus();
    assert.ok(await page.getByTestId("graphic-tooltip").count() > 0);
    await page.keyboard.press("Escape");
    await page.getByTestId("graphic-tooltip").first().waitFor({ state: "hidden" });
    assert.equal(await page.getByTestId("graphic-tooltip").count(), 0);
    await point.hover();
    await page.getByTestId("graphic-tooltip").first().waitFor();
    const area = await point.boundingBox();
    assert.ok(area);
    await page.touchscreen.tap(area.x + area.width / 2, area.y + area.height / 2);
    assert.ok(await page.getByTestId("graphic-tooltip").count() > 0);
    await page.getByRole("heading", { name: "Evolución financiera" }).click();
    await page.getByTestId("graphic-tooltip").first().waitFor({ state: "hidden" });
    await page.getByRole("checkbox", { name: "Costos" }).uncheck();
    assert.equal(await page.getByRole("checkbox", { name: "Costos" }).isChecked(), false);
    assert.deepEqual(errors, []);
    assert.ok(requests.every((value) => value.startsWith("GET ")));
    await context.close();
    console.log(`GRF-02 browser: ${width}x${height} aprobado`);
  }
} finally { await browser.close(); }
