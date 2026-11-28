import type { EerrStructure } from "@puro-origen/domain";
import type { SalesGoalValue } from "@puro-origen/domain";
import type {
  AggregateCalculation,
  AggregateMetric,
  ConsolidatedGoalCalculation,
  AnalysisCalculation,
  ComparisonMetric,
  ComparisonReason,
  ItemComparison,
} from "@puro-origen/calculation-engine";
import type { EerrPeriod } from "@puro-origen/domain";

export type EerrLifecycleStatus = "OPEN" | "CLOSED";
export type EerrAuditEventType =
  "EERR_CLOSED" | "EERR_REOPENED" | "EERR_DELETED" | "POST_CLOSE_EDIT";
export type EerrAuditChangedArea =
  | "VALUE"
  | "QUANTITY"
  | "NOTE"
  | "STRUCTURE"
  | "SALES_GOAL"
  | "IMPORT"
  | "COMPLETE_PENDING"
  | "GLOBAL_STRUCTURE";
export type EerrLifecycleState = {
  lifecycleStatus: EerrLifecycleStatus;
  everClosed: boolean;
  closedAt: string | null;
  closedBy: string | null;
  deletedAt: string | null;
  deletedBy: string | null;
};
export type EerrTransitionRequest = { expectedRevision: number };
export type EerrCapabilities = { softDeleteEnabled: boolean };
export type EerrTransitionResponse = EerrLifecycleState & {
  id: string;
  branchId: string;
  year: number;
  month: number;
  revision: number;
  loadStatus: "SIN_CARGAR" | "PARCIAL" | "CARGADO";
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  /** Solo en la respuesta de cierre; cuenta importes activos SIN_CARGAR. */
  pendingAmountCount?: number;
};
export type EerrAuditMetadata = {
  previousLifecycleStatus?: EerrLifecycleStatus;
  newLifecycleStatus?: EerrLifecycleStatus;
  previousRevision?: number;
  newRevision?: number;
  changedArea?: EerrAuditChangedArea;
  changedCount?: number;
};
export type EerrAuditEvent = {
  eventType: EerrAuditEventType;
  eerrId: string;
  branchId: string;
  actorUserId: string;
  occurredAt: string;
  revision: number;
  metadata?: EerrAuditMetadata;
};

export type {
  ComparisonMetric,
  ComparisonReason,
} from "@puro-origen/calculation-engine";
export type ComparisonMetricName =
  | "income"
  | "costs"
  | "grossMargin"
  | "grossMarginPercent"
  | "expenses"
  | "netResult"
  | "netResultPercent"
  | "breakEvenSales";
export type ComparisonMetrics = Record<ComparisonMetricName, ComparisonMetric>;
export type LocalGoalIndicators = Pick<
  AnalysisCalculation["projections"],
  "targetSales" | "targetDifference" | "targetCompliance" | "trafficLight"
>;
export type GoalComparisonMetrics = Record<
  "targetSales" | "targetDifference" | "targetCompliance",
  ComparisonMetric
>;
export type ComparisonSourceStatus =
  DashboardBranch["analysisStatus"] | "INVALID";
export type ComparisonBranch = {
  branchId: string;
  name: string;
  active: boolean;
  temporal: DashboardBranch["temporal"];
  eerrId: string | null;
  revision: number | null;
  loadStatus: DashboardBranch["loadStatus"];
  status: ComparisonSourceStatus;
  reason: string | null;
  metrics: Record<ComparisonMetricName, string | null>;
  goalIndicators?: LocalGoalIndicators | null;
};
export type ComparisonScope = DashboardResponse["scope"];
export type BranchTableResponse = {
  period: EerrPeriod;
  timezone: string;
  calculationVersion: number;
  scope: ComparisonScope;
  coverage: DashboardResponse["coverage"];
  branches: ComparisonBranch[];
  sources: DashboardResponse["sources"];
  sourceSignature: string;
};
export type BranchPeriodComparisonResponse = {
  orientation: "CURRENT_MINUS_REFERENCE";
  timezone: string;
  current: {
    period: EerrPeriod;
    branch: ComparisonBranch;
    sourceSignature: string;
  };
  reference: {
    period: EerrPeriod;
    branch: ComparisonBranch;
    sourceSignature: string;
  };
  scope: ComparisonScope;
  calculationVersion: number;
  metrics: ComparisonMetrics;
  goalComparison?: GoalComparisonMetrics;
  itemComparison: ItemComparison | null;
};
export type TwoBranchComparisonResponse = {
  orientation: "CURRENT_MINUS_REFERENCE";
  timezone: string;
  period: EerrPeriod;
  current: ComparisonBranch;
  reference: ComparisonBranch;
  scope: ComparisonScope;
  sourceSignature: string;
  calculationVersion: number;
  metrics: ComparisonMetrics;
};
export type ConsolidatedPeriodComparisonResponse = {
  orientation: "CURRENT_MINUS_REFERENCE";
  timezone: string;
  current: {
    period: EerrPeriod;
    coverage: DashboardResponse["coverage"];
    consolidated: DashboardResponse["consolidated"];
    invalidSources: string[];
    sources: DashboardResponse["sources"];
    sourceSignature: string;
  };
  reference: {
    period: EerrPeriod;
    coverage: DashboardResponse["coverage"];
    consolidated: DashboardResponse["consolidated"];
    invalidSources: string[];
    sources: DashboardResponse["sources"];
    sourceSignature: string;
  };
  scope: ComparisonScope;
  calculationVersion: number;
  population: {
    inBoth: string[];
    onlyCurrent: string[];
    onlyReference: string[];
    changedExistence: string[];
    changedCompleteness: string[];
  };
  metrics: ComparisonMetrics;
  goalComparison: GoalComparisonMetrics;
};
export type AnalysisResponse = AnalysisCalculation & {
  eerrId: string;
  sourceRevision: number;
  salesGoal: (SalesGoalValue & { updatedAt: string; updatedBy: string }) | null;
};
export type DashboardBranch = {
  branchId: string;
  name: string;
  active: boolean;
  temporal: "EXPECTED" | "NOT_STARTED" | "INACTIVE_WITHOUT_HISTORY";
  eerrId: string | null;
  revision: number | null;
  loadStatus: "SIN_CARGAR" | "PARCIAL" | "CARGADO" | null;
  /** Estado del EERR individual; ausente en respuestas históricas. */
  lifecycleStatus?: EerrLifecycleStatus | null;
  analysisStatus:
    | "COMPLETE"
    | "PARTIAL"
    | "PENDING"
    | "EMPTY"
    | "UNINITIALIZED"
    | "NO_EERR"
    | "EXCLUDED";
  reason: string | null;
  blocks: AnalysisCalculation["blocks"] | null;
  metrics: AnalysisCalculation["metrics"] | null;
  breakEvenSales: AnalysisCalculation["projections"]["breakEvenSales"] | null;
  goalIndicators?: LocalGoalIndicators | null;
};
export type DashboardResponse = {
  year: number;
  month: number;
  timezone: string;
  calculationVersion: number;
  scope: {
    type: "GLOBAL" | "ACCESSIBLE";
    authorizedCount: number;
    expectedCount: number;
    label: string;
  };
  coverage: {
    expected: number;
    withEerr: number;
    withoutEerr: number;
    complete: number;
    partial: number;
    pending: number;
    empty: number;
    uninitialized: number;
    inactiveWithHistory: number;
    inactiveWithoutHistory: number;
    excludedNotStarted: number;
  };
  consolidated: Omit<AggregateCalculation, "targetSales"> &
    ConsolidatedGoalCalculation & {
      label: string;
      breakEvenAssumption: string | null;
    };
  branches: DashboardBranch[];
  sources: {
    branchId: string;
    eerrId: string | null;
    revision: number | null;
  }[];
  sourceSignature: string;
};

/** Cada punto conserva estados del motor; null nunca significa importe cero. */
export type ChartSeriesMetrics = {
  income: AggregateMetric;
  costs: AggregateMetric;
  expenses: AggregateMetric;
  grossMargin: AggregateMetric;
  grossMarginPercent: AggregateMetric;
  netResult: AggregateMetric;
  netResultPercent: AggregateMetric;
  breakEvenSales: AggregateMetric;
  targetSales: AggregateMetric;
  targetCompliance: AggregateMetric;
  trafficLight: ConsolidatedGoalCalculation['trafficLight'];
};
export type ChartCategoryPoint = {
  /** Identidad de la serie histórica: code + parentCode + blockCode. */
  seriesKey: string;
  categoryCode: string;
  parentCode: string;
  blockCode: string;
  name: string;
  status: 'COMPLETE' | 'PARTIAL' | 'PENDING' | 'EMPTY' | 'MISSING' | 'INVALID' | 'EXCLUDED';
  value: string | null;
  branchIds: string[];
};
export type ChartSeriesBranch = {
  branchId: string;
  name: string;
  eerrId: string | null;
  revision: number | null;
  status: DashboardBranch['analysisStatus'] | 'INVALID';
  metrics: ChartSeriesMetrics | null;
  categories: ChartCategoryPoint[];
};
export type ChartSeriesMonth = {
  year: number;
  month: number;
  status: 'COMPLETE' | 'PARTIAL' | 'MISSING' | 'INVALID' | 'EXCLUDED';
  coverage: DashboardResponse['coverage'];
  sources: DashboardResponse['sources'];
  branches: ChartSeriesBranch[];
  consolidated: ChartSeriesMetrics | null;
  consolidatedCategories: ChartCategoryPoint[];
};
export type ChartSeriesResponse = {
  scope: 'BRANCH' | 'CONSOLIDATED';
  effectiveScope: Omit<DashboardResponse['scope'], 'type'> & {
    type: 'GLOBAL' | 'ACCESSIBLE' | 'FILTERED';
    /** Alcance anterior al filtro explícito. */
    baseType: DashboardResponse['scope']['type'];
    /** Sucursales efectivamente incluidas en esta consulta. */
    includedCount: number;
  };
  from: { year: number; month: number };
  to: { year: number; month: number };
  timezone: string;
  calculationVersion: number;
  includedBranches: { branchId: string; name: string }[];
  sourceSignature: string;
  months: ChartSeriesMonth[];
};
export type SalesGoalRequest = {
  expectedRevision: number;
  goal: SalesGoalValue | null;
};
export type SalesGoalResponse = {
  eerrId: string;
  revision: number;
  salesGoal: AnalysisResponse["salesGoal"];
};
export type StructureResponse = {
  id: string;
  revision: number;
  note?: string | null;
  structure: EerrStructure | null;
  progress: {
    total: number;
    loaded: number;
    pending: number;
    status: "SIN_CARGAR" | "PARCIAL" | "CARGADO";
  };
};
export type CategoryPreviewResponse = {
  previewId: string;
  operation: "CREATE" | "RENAME";
  name: string;
  parent: { code: string; name: string };
  year: number;
  month: number;
  expiresAt: string;
  affected: number;
  initialized: number;
  uninitialized: number;
  warning: string;
};
export type AmountRequest = { expectedRevision: number } & (
  { state: "CARGADO"; input: string } | { state: "SIN_CARGAR" }
);
export type QuantityRequest = { expectedRevision: number } & (
  { state: "CARGADO"; input: string } | { state: "SIN_CARGAR" }
);
export type NoteRequest = { expectedRevision: number; note: string };
export type ItemArchiveRequest = { expectedRevision: number };

export type ItemMoveRequest = {
  expectedRevision: number;
  parentId: string;
  position: number;
};

export type CategoryMoveRequest = ItemMoveRequest & { nodeId: string };
export type CategoryMovePreviewResponse = {
  previewId: string;
  name: string;
  year: number;
  month: number;
  expiresAt: string;
  from: { name: string; code: string; position: number };
  to: { name: string; code: string; position: number };
  block: { name: string; code: string };
  affected: number;
  initialized: number;
  uninitialized: number;
  accessibleEerrs: string[];
  warning: string;
  noOp: boolean;
};

export type CloneMode = import("@puro-origen/domain").CloneMode;
export type CloneCounts = ReturnType<
  typeof import("@puro-origen/domain").cloneSourceCounts
>;
export type CloneContext = {
  id: string;
  branchId: string;
  branchName: string;
  year: number;
  month: number;
};
export type CloneSource = CloneContext & {
  loadStatus: string;
  initialized: true;
  categories: number;
  items: number;
  loadedAmounts: number;
  sameBranch: boolean;
  samePeriod: boolean;
};
export type ClonePreviewRequest = { sourceEerrId: string; mode: CloneMode };
export type CloneConfirmRequest = ClonePreviewRequest & {
  previewToken: string;
  confirmCrossBranchValues?: boolean;
};
export type ClonePreviewResponse = {
  source: CloneContext;
  destination: CloneContext;
  mode: CloneMode;
  counts: CloneCounts;
  destinationCategories: number;
  compatible: boolean;
  issues: string[];
  seedTemplate: boolean;
  crossBranchWarning: string | null;
  laterPeriodWarning: string | null;
  included: string[];
  excluded: string[];
  revisions: { source: number; destination: number; template: number | null };
  previewToken: string | null;
  expiresAt: string;
};

export type ImportPreviewResponse = Omit<
  ReturnType<typeof import("@puro-origen/domain").importPlan>,
  "changes"
> & {
  destination: CloneContext;
  fileName: string;
  format: "csv" | "xlsx";
  warnings: string[];
  revision: number;
  structuralRevision: number;
  previewToken: string | null;
  expiresAt: string;
};
export type ImportConfirmResponse = {
  result: StructureResponse;
  affectedItems: number;
  changedFields: number;
};

export type CompletePendingPreviewResponse = Omit<
  ReturnType<typeof import("@puro-origen/domain").completePendingPlan>,
  "changes"
> & {
  destination: CloneContext;
  revision: number;
  previewToken: string | null;
  expiresAt: string;
};
export type CompletePendingConfirmRequest = { previewToken: string };
export type CompletePendingConfirmResponse = {
  result: StructureResponse;
  affectedItems: number;
};
