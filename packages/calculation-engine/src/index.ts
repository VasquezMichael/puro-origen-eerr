import { divideRounded, fixed } from "./decimal.js";
import {
  assertStructure,
  compareNodes,
  isArchived,
  MONEY,
  ROOTS,
  STRUCTURE_LIMITS,
  type EerrStructure,
  type SalesGoalValue,
  type StructureNode,
} from "@puro-origen/domain";

export const CALCULATION_VERSION = 3;
export const DEFAULT_CONSOLIDATED_TARGET_NET_MARGIN = "0.2000";
export type ScopeStatus = "EMPTY" | "PENDING" | "PARTIAL" | "COMPLETE";
export type MetricStatus = "COMPLETE" | "BLOCKED" | "NOT_CALCULABLE";
export type MetricReason =
  | "UNINITIALIZED"
  | "PENDING_INPUTS"
  | "EMPTY_INPUT"
  | "ZERO_DENOMINATOR"
  | "ZERO_REVENUE"
  | "NON_POSITIVE_CONTRIBUTION_MARGIN"
  | "GOAL_NOT_CONFIGURED"
  | "TARGET_MARGIN_UNATTAINABLE"
  | "NON_POSITIVE_TARGET";
export type Completeness = {
  loadedCount: number;
  pendingCount: number;
  totalCount: number;
  completenessPercent: string | null;
};
export type ScopeResult = {
  nodeId: string;
  code: string;
  name: string;
  status: ScopeStatus;
  value: string | null;
  completeness: Completeness;
};
export type CategoryResult = ScopeResult & {
  parentNodeId: string;
  parentCode: string;
  depth: number;
  position: number;
};
export type MetricResult = {
  status: MetricStatus;
  value: string | null;
  unit: "ARS" | "PERCENT";
  reason: MetricReason | null;
};
export type ReferenceResult = MetricResult & {
  type: SalesGoalValue["mode"] | null;
};
export type TrafficLightResult = {
  status: MetricStatus;
  value: "RED" | "YELLOW" | "GREEN" | "NEUTRAL";
  reason: MetricReason | null;
};
type BaseProjections = {
  breakEvenSales: MetricResult;
  targetSales: MetricResult;
  targetReference: ReferenceResult;
};
export type GoalIndicators = {
  targetDifference: MetricResult;
  targetCompliance: MetricResult;
  trafficLight: TrafficLightResult;
};
export type AnalysisCalculation = {
  calculationVersion: typeof CALCULATION_VERSION;
  initialized: boolean;
  currency: typeof MONEY.currency;
  blocks: ScopeResult[];
  categories: CategoryResult[];
  metrics: {
    grossMargin: MetricResult;
    grossMarginPercent: MetricResult;
    netResult: MetricResult;
    netResultPercent: MetricResult;
  };
  projections: BaseProjections & GoalIndicators;
};

export type AggregateReason =
  MetricReason | "INCOMPLETE_SCOPE" | "NO_COMPLETE_SOURCES";
export type AggregateMetric = Omit<MetricResult, "reason"> & {
  reason: AggregateReason | null;
};
export type AggregateSource = {
  branchId: string;
  analysis: AnalysisCalculation | null;
};
export type AggregateCalculation = {
  status: "COMPLETE" | "PARTIAL" | "PENDING" | "EMPTY";
  definitive: boolean;
  includedCount: number;
  expectedCount: number;
  income: AggregateMetric;
  costs: AggregateMetric;
  expenses: AggregateMetric;
  grossMargin: AggregateMetric;
  grossMarginPercent: AggregateMetric;
  netResult: AggregateMetric;
  netResultPercent: AggregateMetric;
  breakEvenSales: AggregateMetric;
  targetSales: null;
};
export type ConsolidatedGoalCalculation = {
  targetNetMargin: string;
  targetSales: AggregateMetric;
  targetDifference: AggregateMetric;
  targetCompliance: AggregateMetric;
  trafficLight: Omit<TrafficLightResult, "reason"> & { reason: AggregateReason | null };
};

type Accumulator = { total: number; loaded: number; cents: bigint };
const emptyAccumulator = (): Accumulator => ({
  total: 0,
  loaded: 0,
  cents: 0n,
});
const maximumCellCents = BigInt(MONEY.max.replace(".", ""));

export { compareMetricValues } from "./comparison.js";
export { compareEerrItems } from "./item-comparison.js";
export type { ComparedItem, ItemChange, ItemChangeReason, ItemComparison, ItemPeriodValue, ItemValueState, QuantityValueState, ItemVariation } from "./item-comparison.js";
export type {
  ComparisonMetric,
  ComparisonReason,
  ComparisonUnit,
} from "./comparison.js";

/** Techo de un racional no negativo, sin conversión a Number. */
function divideCeiling(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n)
    throw new Error("Proyección inválida");
  return numerator / denominator + (numerator % denominator === 0n ? 0n : 1n);
}
function breakEvenCents(
  income: bigint,
  contribution: bigint,
  expenses: bigint,
): bigint {
  return divideCeiling(expenses * income, contribution);
}

/** Misma regla v3 para metas locales y simulaciones consolidadas. */
function marginTargetCents(costs: bigint, expenses: bigint, percentUnits: bigint): bigint | null {
  const denominator = 1000000n - percentUnits;
  return denominator <= 0n ? null : divideCeiling((costs + expenses) * 1000000n, denominator);
}

function projectionReason(
  scopes: ScopeResult[],
  income: bigint,
  contribution: bigint,
): MetricReason | null {
  if (
    scopes.some(
      (scope) => scope.status === "PENDING" || scope.status === "PARTIAL",
    )
  )
    return "PENDING_INPUTS";
  if (scopes.some((scope) => scope.status === "EMPTY")) return "EMPTY_INPUT";
  if (income === 0n) return "ZERO_REVENUE";
  if (contribution <= 0n) return "NON_POSITIVE_CONTRIBUTION_MARGIN";
  return null;
}

function projections(
  scopes: ScopeResult[] | null,
  income: bigint,
  contribution: bigint,
  expenses: bigint,
  goal: SalesGoalValue | null,
): BaseProjections {
  const reason =
    scopes === null
      ? "UNINITIALIZED"
      : projectionReason(scopes, income, contribution);
  const referenceType =
    goal?.mode === "NET_MARGIN_PERCENT"
      ? "NET_PROFIT_AMOUNT"
      : goal?.mode === "NET_PROFIT_AMOUNT"
        ? "NET_MARGIN_PERCENT"
        : null;
  const blockedReference = (why: MetricReason): ReferenceResult => ({
    ...blocked(referenceType === "NET_MARGIN_PERCENT" ? "PERCENT" : "ARS", why),
    type: referenceType,
  });
  if (reason)
    return {
      breakEvenSales: blocked("ARS", reason),
      targetSales: blocked("ARS", reason),
      targetReference: blockedReference(reason),
    };
  const breakEvenSales = monetary(
    breakEvenCents(income, contribution, expenses),
  );
  if (goal === null)
    return {
      breakEvenSales,
      targetSales: blocked("ARS", "GOAL_NOT_CONFIGURED"),
      targetReference: blockedReference("GOAL_NOT_CONFIGURED"),
    };
  let targetCents: bigint;
  if (goal.mode === "NET_MARGIN_PERCENT") {
    if (!/^(?:0|[1-9]\d*)\.\d{4}$/.test(goal.value)) throw new Error("Meta persistida inválida");
    const percentUnits = BigInt(goal.value.replace(".", ""));
    const marginTarget = marginTargetCents(income - contribution, expenses, percentUnits);
    if (marginTarget === null)
      return {
        breakEvenSales,
        targetSales: { status: "NOT_CALCULABLE", value: null, unit: "ARS", reason: "TARGET_MARGIN_UNATTAINABLE" },
        targetReference: blockedReference("TARGET_MARGIN_UNATTAINABLE"),
      };
    targetCents = marginTarget;
    return {
      breakEvenSales,
      targetSales: monetary(targetCents),
      targetReference: {
        ...monetary(divideRounded(targetCents * percentUnits, 1000000n)),
        type: referenceType,
      },
    };
  }
  const amount = centsOf(goal.value);
  targetCents = divideCeiling((expenses + amount) * income, contribution);
  return {
    breakEvenSales,
    targetSales: monetary(targetCents),
    targetReference:
      targetCents === 0n
        ? {
            ...blocked("PERCENT", "ZERO_DENOMINATOR"),
            status: "NOT_CALCULABLE",
            type: referenceType,
          }
        : { ...percentage(amount, targetCents), type: referenceType },
  };
}

function centsOf(value: string): bigint {
  if (!/^\d+\.\d{2}$/.test(value))
    throw new Error("Importe persistido inválido");
  const cents = BigInt(value.replace(".", ""));
  if (cents > maximumCellCents || fixed(cents, 2) !== value)
    throw new Error("Importe persistido fuera de rango o no canónico");
  return cents;
}

function completeness(acc: Accumulator): Completeness {
  return {
    loadedCount: acc.loaded,
    pendingCount: acc.total - acc.loaded,
    totalCount: acc.total,
    completenessPercent:
      acc.total === 0
        ? null
        : fixed(
            divideRounded(BigInt(acc.loaded) * 10000n, BigInt(acc.total)),
            2,
          ),
  };
}

function scope(node: StructureNode, acc: Accumulator): ScopeResult {
  const status: ScopeStatus =
    acc.total === 0
      ? "EMPTY"
      : acc.loaded === 0
        ? "PENDING"
        : acc.loaded < acc.total
          ? "PARTIAL"
          : "COMPLETE";
  return {
    nodeId: node.nodeId,
    code: node.code,
    name: node.name,
    status,
    value: acc.loaded === 0 ? null : fixed(acc.cents, 2),
    completeness: completeness(acc),
  };
}

function blocked(
  unit: MetricResult["unit"],
  reason: MetricReason,
): MetricResult {
  return { status: "BLOCKED", value: null, unit, reason };
}
function monetary(value: bigint): MetricResult {
  return {
    status: "COMPLETE",
    value: fixed(value, 2),
    unit: "ARS",
    reason: null,
  };
}
/** Deriva indicadores locales solo de ventas y proyecciones ya calculadas. */
export function calculateGoalIndicators(
  income: MetricResult,
  breakEvenSales: MetricResult,
  targetSales: MetricResult,
): GoalIndicators {
  const reason = income.reason ?? targetSales.reason ?? breakEvenSales.reason;
  const unavailable = (unit: MetricResult["unit"], why: MetricReason): MetricResult => ({
    status: "NOT_CALCULABLE", value: null, unit, reason: why,
  });
  const neutral = (why: MetricReason): TrafficLightResult => ({
    status: "NOT_CALCULABLE", value: "NEUTRAL", reason: why,
  });
  if (income.value === null || targetSales.value === null) {
    const why = reason ?? "PENDING_INPUTS";
    return {
      targetDifference: unavailable("ARS", why),
      targetCompliance: unavailable("PERCENT", why),
      trafficLight: neutral(why),
    };
  }
  const incomeCents = aggregateCents(income.value);
  const targetCents = targetSales.value.startsWith("-")
    ? -aggregateCents(targetSales.value.slice(1))
    : aggregateCents(targetSales.value);
  const targetDifference = monetary(incomeCents - targetCents);
  if (targetCents <= 0n) return {
    targetDifference,
    targetCompliance: unavailable("PERCENT", "NON_POSITIVE_TARGET"),
    trafficLight: neutral("NON_POSITIVE_TARGET"),
  };
  const targetCompliance = percentage(incomeCents, targetCents);
  if (breakEvenSales.value === null) return {
    targetDifference, targetCompliance,
    trafficLight: neutral(breakEvenSales.reason ?? "PENDING_INPUTS"),
  };
  const breakEvenCentsValue = aggregateCents(breakEvenSales.value);
  return {
    targetDifference, targetCompliance,
    trafficLight: {
      status: "COMPLETE",
      value: incomeCents * 10n < breakEvenCentsValue * 7n
        ? "RED" : incomeCents < targetCents ? "YELLOW" : "GREEN",
      reason: null,
    },
  };
}
function totalsMetrics(income: bigint, cost: bigint, expense: bigint) {
  const gross = income - cost;
  const net = gross - expense;
  return {
    grossMargin: monetary(gross),
    grossMarginPercent: percentage(gross, income),
    netResult: monetary(net),
    netResultPercent: percentage(net, income),
  };
}

/** El valor de bloque puede exceder el límite de una celda. */
function aggregateCents(value: string): bigint {
  if (!/^\d+\.\d{2}$/.test(value)) throw new Error("Total de fuente inválido");
  const cents = BigInt(value.replace(".", ""));
  if (fixed(cents, 2) !== value) throw new Error("Total de fuente no canónico");
  return cents;
}

/** Agrega solo fuentes completas; las derivadas se calculan sobre las bases agregadas. */
export function aggregateEerr(
  sources: readonly AggregateSource[],
): AggregateCalculation {
  const expectedCount = sources.length;
  const included = sources.filter(
    ({ analysis }) =>
      analysis?.initialized &&
      ROOTS.every(
        (root) =>
          analysis.blocks.find((block) => block.code === root.code)?.status ===
          "COMPLETE",
      ),
  );
  let income = 0n,
    costs = 0n,
    expenses = 0n;
  for (const { analysis } of included) {
    const amounts = ROOTS.map((root) => {
      const value = analysis!.blocks.find(
        (block) => block.code === root.code,
      )?.value;
      if (value === null || value === undefined)
        throw new Error("Bloque completo sin valor");
      return aggregateCents(value);
    });
    income += amounts[0]!;
    costs += amounts[1]!;
    expenses += amounts[2]!;
  }
  const includedCount = included.length;
  const definitive = expectedCount > 0 && includedCount === expectedCount;
  const noItems = sources.every(
    ({ analysis }) =>
      analysis === null ||
      (analysis.initialized &&
        analysis.blocks.every((block) => block.status === "EMPTY")),
  );
  const missing = (
    unit: AggregateMetric["unit"],
    reason: AggregateReason,
  ): AggregateMetric => ({ status: "BLOCKED", value: null, unit, reason });
  const baseReason: AggregateReason =
    includedCount === 0 ? "NO_COMPLETE_SOURCES" : "INCOMPLETE_SCOPE";
  const derivedReason: AggregateReason = "INCOMPLETE_SCOPE";
  const derived = definitive ? totalsMetrics(income, costs, expenses) : null;
  const breakEvenSales = !definitive
    ? missing("ARS", "INCOMPLETE_SCOPE")
    : income === 0n
      ? missing("ARS", "ZERO_REVENUE")
      : income - costs <= 0n
        ? missing("ARS", "NON_POSITIVE_CONTRIBUTION_MARGIN")
        : monetary(breakEvenCents(income, income - costs, expenses));
  return {
    status: definitive
      ? "COMPLETE"
      : includedCount
        ? "PARTIAL"
        : noItems
          ? "EMPTY"
          : "PENDING",
    definitive,
    includedCount,
    expectedCount,
    income: includedCount ? monetary(income) : missing("ARS", baseReason),
    costs: includedCount ? monetary(costs) : missing("ARS", baseReason),
    expenses: includedCount ? monetary(expenses) : missing("ARS", baseReason),
    grossMargin: derived?.grossMargin ?? missing("ARS", derivedReason),
    grossMarginPercent:
      derived?.grossMarginPercent ?? missing("PERCENT", derivedReason),
    netResult: derived?.netResult ?? missing("ARS", derivedReason),
    netResultPercent:
      derived?.netResultPercent ?? missing("PERCENT", derivedReason),
    breakEvenSales,
    targetSales: null,
  };
}

/** Agrega importes de una misma categoría únicamente con cobertura e identidad completas. */
export function aggregateCategoryValues(
  categories: readonly (CategoryResult | null)[],
): { status: "COMPLETE" | "PARTIAL" | "MISSING" | "INVALID"; value: string | null } {
  if (categories.every((category) => category === null))
    return { status: "MISSING", value: null };
  const present = categories.filter((category): category is CategoryResult => category !== null);
  if (present.some((category) =>
    category.code !== present[0]!.code || category.parentCode !== present[0]!.parentCode))
    return { status: "INVALID", value: null };
  if (present.length !== categories.length || present.some((category) => category.status !== "COMPLETE" || category.value === null))
    return { status: "PARTIAL", value: null };
  return { status: "COMPLETE", value: fixed(present.reduce((sum, category) => sum + aggregateCents(category.value!), 0n), 2) };
}

/** Aplica una meta transitoria a bases agregadas definitivas; nunca usa metas locales. */
export function calculateConsolidatedGoal(
  aggregate: AggregateCalculation,
  targetNetMargin: string,
): ConsolidatedGoalCalculation {
  if (!/^(?:0|[1-9]\d*)\.\d{4}$/.test(targetNetMargin)) throw new Error("Margen objetivo inválido");
  const unavailable = (unit: AggregateMetric["unit"], reason: AggregateReason): AggregateMetric =>
    ({ status: "BLOCKED", value: null, unit, reason });
  const neutral = (reason: AggregateReason): ConsolidatedGoalCalculation["trafficLight"] =>
    ({ status: "NOT_CALCULABLE", value: "NEUTRAL", reason });
  const marginUnits = BigInt(targetNetMargin.replace(".", "")) * 100n;
  if (marginUnits >= 1000000n) {
    const reason = "TARGET_MARGIN_UNATTAINABLE";
    const notCalculable = (unit: AggregateMetric["unit"]): AggregateMetric =>
      ({ status: "NOT_CALCULABLE", value: null, unit, reason });
    return { targetNetMargin, targetSales: notCalculable("ARS"),
      targetDifference: notCalculable("ARS"), targetCompliance: notCalculable("PERCENT"),
      trafficLight: neutral(reason) };
  }
  if (!aggregate.definitive) {
    const reason = aggregate.includedCount === 0 ? "NO_COMPLETE_SOURCES" : "INCOMPLETE_SCOPE";
    return { targetNetMargin, targetSales: unavailable("ARS", reason),
      targetDifference: unavailable("ARS", reason), targetCompliance: unavailable("PERCENT", reason),
      trafficLight: neutral(reason) };
  }
  const income = aggregateCents(aggregate.income.value!);
  const costs = aggregateCents(aggregate.costs.value!);
  const expenses = aggregateCents(aggregate.expenses.value!);
  const targetSales: MetricResult = income === 0n
    ? blocked("ARS", "ZERO_REVENUE")
    : income - costs <= 0n
      ? blocked("ARS", "NON_POSITIVE_CONTRIBUTION_MARGIN")
      : monetary(marginTargetCents(costs, expenses, marginUnits)!);
  const indicators = calculateGoalIndicators(monetary(income), aggregate.breakEvenSales as MetricResult, targetSales);
  return { targetNetMargin, targetSales, ...indicators };
}
function percentage(numerator: bigint, denominator: bigint): MetricResult {
  if (denominator === 0n)
    return {
      status: "NOT_CALCULABLE",
      value: null,
      unit: "PERCENT",
      reason: "ZERO_DENOMINATOR",
    };
  return {
    status: "COMPLETE",
    value: fixed(divideRounded(numerator * 1000000n, denominator), 4),
    unit: "PERCENT",
    reason: null,
  };
}

function unavailable(scopes: ScopeResult[]): MetricReason | null {
  if (scopes.some((item) => item.status === "EMPTY")) return "EMPTY_INPUT";
  if (scopes.some((item) => item.status !== "COMPLETE"))
    return "PENDING_INPUTS";
  return null;
}

/** Calcula únicamente sobre valores persistidos del snapshot; no modifica la entrada. */
export function calculateEerr(
  structure: EerrStructure | null,
  goal: SalesGoalValue | null = null,
): AnalysisCalculation {
  if (structure === null) {
    const baseProjections = projections(null, 0n, 0n, 0n, goal);
    return {
      calculationVersion: CALCULATION_VERSION,
      initialized: false,
      currency: MONEY.currency,
      blocks: [],
      categories: [],
      metrics: {
        grossMargin: blocked("ARS", "UNINITIALIZED"),
        grossMarginPercent: blocked("PERCENT", "UNINITIALIZED"),
        netResult: blocked("ARS", "UNINITIALIZED"),
        netResultPercent: blocked("PERCENT", "UNINITIALIZED"),
      },
      projections: {
        ...baseProjections,
        ...calculateGoalIndicators(
          blocked("ARS", "UNINITIALIZED"),
          baseProjections.breakEvenSales,
          baseProjections.targetSales,
        ),
      },
    };
  }
  if (
    structure.schemaVersion !== 1 ||
    structure.nodes.length > STRUCTURE_LIMITS.nodes
  )
    throw new Error("Versión o tamaño de snapshot inválido");
  assertStructure(structure.nodes);
  const byId = new Map(structure.nodes.map((node) => [node.nodeId, node]));
  const accumulated = new Map(
    structure.nodes.map((node) => [node.nodeId, emptyAccumulator()]),
  );
  for (const item of structure.nodes) {
    if (item.kind !== "ITEM" || isArchived(item)) continue;
    const cell = item.amount!;
    const cents = cell.state === "CARGADO" ? centsOf(cell.value!) : 0n;
    let parentId = item.parentId;
    while (parentId !== null) {
      const acc = accumulated.get(parentId)!;
      acc.total++;
      if (cell.state === "CARGADO") {
        acc.loaded++;
        acc.cents += cents;
      }
      parentId = byId.get(parentId)!.parentId;
    }
  }
  const blocks = ROOTS.map((root) => {
    const node = structure.nodes.find(
      (candidate) => candidate.code === root.code,
    )!;
    return scope(node, accumulated.get(node.nodeId)!);
  });
  const categories: CategoryResult[] = [];
  function visit(parent: StructureNode, depth: number): void {
    const children = structure!.nodes
      .filter(
        (node) => node.parentId === parent.nodeId && node.kind === "CATEGORY",
      )
      .sort(compareNodes);
    for (const child of children) {
      categories.push({
        ...scope(child, accumulated.get(child.nodeId)!),
        parentNodeId: parent.nodeId,
        parentCode: parent.code,
        depth,
        position: child.position,
      });
      visit(child, depth + 1);
    }
  }
  for (const block of blocks) visit(byId.get(block.nodeId)!, 1);
  const [income, cost, expense] = blocks as [
    ScopeResult,
    ScopeResult,
    ScopeResult,
  ];
  const incomeCents = accumulated.get(income.nodeId)!.cents;
  const grossCents = incomeCents - accumulated.get(cost.nodeId)!.cents;
  const expenseCents = accumulated.get(expense.nodeId)!.cents;
  const totals = totalsMetrics(
    incomeCents,
    accumulated.get(cost.nodeId)!.cents,
    expenseCents,
  );
  const grossReason = unavailable([income, cost]);
  const netReason = unavailable([income, cost, expense]);
  const grossMargin = grossReason
    ? blocked("ARS", grossReason)
    : totals.grossMargin;
  const netResult = netReason ? blocked("ARS", netReason) : totals.netResult;
  const baseProjections = projections(
    [income, cost, expense], incomeCents, grossCents, expenseCents, goal,
  );
  return {
    calculationVersion: CALCULATION_VERSION,
    initialized: true,
    currency: MONEY.currency,
    blocks,
    categories,
    projections: {
      ...baseProjections,
      ...calculateGoalIndicators(
        income.status === "COMPLETE" ? monetary(incomeCents) : blocked("ARS", income.status === "EMPTY" ? "EMPTY_INPUT" : "PENDING_INPUTS"),
        baseProjections.breakEvenSales,
        baseProjections.targetSales,
      ),
    },
    metrics: {
      grossMargin,
      grossMarginPercent: grossReason
        ? blocked("PERCENT", grossReason)
        : totals.grossMarginPercent,
      netResult,
      netResultPercent: netReason
        ? blocked("PERCENT", netReason)
        : totals.netResultPercent,
    },
  };
}
