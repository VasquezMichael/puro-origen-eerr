import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  aggregateEerr,
  aggregateCategoryValues,
  calculateEerr,
  calculateConsolidatedGoal,
  DEFAULT_CONSOLIDATED_TARGET_NET_MARGIN,
  CALCULATION_VERSION,
  compareMetricValues,
  compareEerrItems,
} from '@puro-origen/calculation-engine';
import type {
  AnalysisCalculation,
  AggregateSource,
  AggregateMetric,
  CategoryResult,
} from '@puro-origen/calculation-engine';
import {
  dashboardPopulation,
  businessMonthAt,
  EERR_TIME_ZONE,
  ROOTS,
} from '@puro-origen/domain';
import type { EerrPeriod } from '@puro-origen/domain';
import type {
  DashboardBranch,
  DashboardResponse,
  ComparisonBranch,
  ComparisonMetricName,
  ComparisonMetrics,
  BranchTableResponse,
  BranchPeriodComparisonResponse,
  TwoBranchComparisonResponse,
  ConsolidatedPeriodComparisonResponse,
  GoalComparisonMetrics,
  ChartSeriesResponse,
  ChartSeriesMetrics,
  ChartCategoryPoint,
} from '@puro-origen/shared-types';
import type { AuthenticatedRequest } from '../auth/auth.guard.js';
import { BranchesService } from '../branches/branches.service.js';
import { UsersService } from '../users/users.service.js';
import type { BranchRole } from '../users/user-role.js';
import { Eerr, type EerrDocument } from './schemas/eerr.schema.js';
import { ACTIVE_EERR_FILTER } from './eerr-lifecycle.js';
import { EerrClock } from './eerr-clock.js';
import { Optional } from '@nestjs/common';
import type { ChartSeriesQueryDto } from './dto/eerr.dto.js';
import {
  publicStructure,
  type StoredStructure,
} from './schemas/structure.schema.js';
import { publicSalesGoal, type StoredSalesGoal } from './schemas/sales-goal.schema.js';

type Viewer = NonNullable<AuthenticatedRequest['user']>;
type Principal = {
  isAdmin: boolean;
  branchAccesses: { branchId: string; role: BranchRole }[];
};
type Branch = { id: string; name: string; active: boolean; startDate: Date };
type Row = {
  _id: string;
  branchId: { toString(): string };
  year?: number;
  month?: number;
  revision?: number;
  structure?: StoredStructure | null;
  loadStatus?: DashboardBranch['loadStatus'];
  lifecycleStatus?: DashboardBranch['lifecycleStatus'];
  salesGoal?: StoredSalesGoal | null;
};
const MAX_BRANCHES = 200;
const fullFields = '_id branchId revision structure loadStatus lifecycleStatus salesGoal';
const revisionFields = '_id branchId revision';
const seriesFullFields = `${fullFields} year month`;
const seriesRevisionFields = `${revisionFields} year month`;
const metricNames: ComparisonMetricName[] = [
  'income',
  'costs',
  'grossMargin',
  'grossMarginPercent',
  'expenses',
  'netResult',
  'netResultPercent',
  'breakEvenSales',
];
const percentageNames = new Set<ComparisonMetricName>([
  'grossMarginPercent',
  'netResultPercent',
]);
type Snapshot = { response: DashboardResponse; invalid: Set<string>; structures: Map<string, StoredStructure | null> };

const appliedMargin = (value?: string): string => {
  if (value === undefined) return DEFAULT_CONSOLIDATED_TARGET_NET_MARGIN;
  const [integer, fractional = ''] = value.split('.');
  return `${integer}.${fractional.padEnd(4, '0')}`;
};

@Injectable()
export class AnalyticsService {
  constructor(
    @InjectModel(Eerr.name) private readonly eerrs: Model<EerrDocument>,
    private readonly branchesService: BranchesService,
    private readonly users: UsersService,
    @Optional() private readonly clock: EerrClock = new EerrClock(),
  ) {}

  async series(query: ChartSeriesQueryDto, viewer: Viewer): Promise<ChartSeriesResponse> {
    const start = (query.fromYear - 1) * 12 + query.fromMonth - 1;
    const end = (query.toYear - 1) * 12 + query.toMonth - 1;
    const current = businessMonthAt(this.clock.now());
    if (end < start || end - start >= 24 ||
        end > (current.year - 1) * 12 + current.month - 1)
      throw new BadRequestException('Rango de períodos inválido, futuro o mayor a 24 meses');
    if (query.scope === 'BRANCH' ? !query.branchId || query.branchIds !== undefined : query.branchId !== undefined)
      throw new BadRequestException('Filtros de sucursal contradictorios o incompletos');
    if (query.branchIds && (query.branchIds.length === 0 ||
        new Set(query.branchIds.map(id => id.toLowerCase())).size !== query.branchIds.length))
      throw new BadRequestException('branchIds contiene duplicados o está vacío');
    const periods = Array.from({ length: end - start + 1 }, (_, index) => {
      const absolute = start + index;
      return { year: Math.floor(absolute / 12) + 1, month: absolute % 12 + 1 };
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      const principal = await this.principal(viewer.sub);
      const accessible = await this.branches(principal);
      const requested = query.scope === 'BRANCH' ? [query.branchId!] : query.branchIds;
      const selected = requested === undefined ? accessible : requested.map(id => {
        const branch = accessible.find(candidate => candidate.id.toLowerCase() === id.toLowerCase());
        if (!branch) throw new NotFoundException('Sucursal no disponible');
        return branch;
      });
      const rows = await this.seriesRows(periods, selected, true);
      const groups = periods.map(period => rows.filter(row => row.year === period.year && row.month === period.month));
      const keys = periods.map((period, index) => this.sourceKey(period, principal, selected, groups[index]!));
      const snapshots = periods.map((period, index) => {
        const invalid = new Set<string>();
        const valid = groups[index]!.map(row => {
          if (!row.structure) return row;
          try {
            calculateEerr(publicStructure(row.structure), publicSalesGoal(row.salesGoal));
            return row;
          } catch {
            invalid.add(row.branchId.toString());
            return { ...row, structure: null };
          }
        });
        return { period, invalid, rows: valid, dashboard: this.build(period, principal, selected, valid) };
      });
      const checkedPrincipal = await this.principal(viewer.sub);
      const checkedAccessible = await this.branches(checkedPrincipal);
      const accessibleKey = (items: Branch[]) => JSON.stringify([...items].sort((a, b) => a.id.localeCompare(b.id)));
      if (accessibleKey(accessible) !== accessibleKey(checkedAccessible)) continue;
      const checkedSelected = requested === undefined ? checkedAccessible : requested.map(id => {
        const branch = checkedAccessible.find(candidate => candidate.id.toLowerCase() === id.toLowerCase());
        if (!branch) throw new NotFoundException('Sucursal no disponible');
        return branch;
      });
      const checkedRows = await this.seriesRows(periods, checkedSelected, false);
      if (!periods.every((period, index) => keys[index] === this.sourceKey(period, checkedPrincipal, checkedSelected,
        checkedRows.filter(row => row.year === period.year && row.month === period.month)))) continue;
      return this.seriesResponse(query, periods, selected, accessible.length, snapshots, keys);
    }
    throw new ConflictException({ statusCode: 409, code: 'ANALYTICS_SOURCES_CHANGED', message: 'Cambiaron las fuentes de la serie; actualizá y volvé a intentar' });
  }

  async dashboard(
    period: EerrPeriod,
    viewer: Viewer,
    targetNetMargin?: string,
  ): Promise<DashboardResponse> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const principal = await this.principal(viewer.sub);
      const branches = await this.branches(principal);
      const rows = await this.rows(period, branches, true);
      const response = this.build(period, principal, branches, rows, appliedMargin(targetNetMargin));
      const checkedPrincipal = await this.principal(viewer.sub);
      const checkedBranches = await this.branches(checkedPrincipal);
      const checkedRows = await this.rows(period, checkedBranches, false);
      if (
        this.sourceKey(period, principal, branches, rows) ===
        this.sourceKey(period, checkedPrincipal, checkedBranches, checkedRows)
      )
        return response;
    }
    throw new ConflictException({
      statusCode: 409,
      code: 'ANALYTICS_SOURCES_CHANGED',
      message:
        'Cambiaron las fuentes del Dashboard; actualizá y volvé a intentar',
    });
  }

  async branchTable(
    period: EerrPeriod,
    viewer: Viewer,
  ): Promise<BranchTableResponse> {
    const [snapshot] = await this.snapshots([period], viewer);
    const response = snapshot!;
    return {
      period,
      timezone: response.response.timezone,
      calculationVersion: CALCULATION_VERSION,
      scope: response.response.scope,
      coverage: response.response.coverage,
      branches: response.response.branches.map((branch) =>
        this.comparisonBranch(branch, response.invalid, true),
      ),
      sources: response.response.sources,
      sourceSignature: response.response.sourceSignature,
    };
  }

  async branchPeriods(
    branchId: string,
    current: EerrPeriod,
    reference: EerrPeriod,
    viewer: Viewer,
  ): Promise<BranchPeriodComparisonResponse> {
    const [currentSnapshot, referenceSnapshot] = await this.snapshots(
      [current, reference],
      viewer,
    );
    const currentBranch = this.authorizedBranch(currentSnapshot!, branchId, true);
    const referenceBranch = this.authorizedBranch(referenceSnapshot!, branchId, true);
    const currentStructure = currentSnapshot!.structures.get(branchId);
    const referenceStructure = referenceSnapshot!.structures.get(branchId);
    return {
      orientation: 'CURRENT_MINUS_REFERENCE',
      timezone: EERR_TIME_ZONE,
      current: {
        period: current,
        branch: currentBranch,
        sourceSignature: currentSnapshot!.response.sourceSignature,
      },
      reference: {
        period: reference,
        branch: referenceBranch,
        sourceSignature: referenceSnapshot!.response.sourceSignature,
      },
      scope: currentSnapshot!.response.scope,
      calculationVersion: CALCULATION_VERSION,
      metrics: this.comparisonMetrics(currentBranch, referenceBranch),
      goalComparison: this.goalComparison(currentBranch, referenceBranch),
      itemComparison: currentStructure && referenceStructure
        ? compareEerrItems(
            { period: current, structure: publicStructure(currentStructure)! },
            { period: reference, structure: publicStructure(referenceStructure)! },
          )
        : null,
    };
  }

  async twoBranches(
    currentId: string,
    referenceId: string,
    period: EerrPeriod,
    viewer: Viewer,
  ): Promise<TwoBranchComparisonResponse> {
    if (currentId.toLowerCase() === referenceId.toLowerCase())
      throw new BadRequestException('Las sucursales deben ser diferentes');
    const [snapshot] = await this.snapshots([period], viewer);
    const current = this.authorizedBranch(snapshot!, currentId);
    const reference = this.authorizedBranch(snapshot!, referenceId);
    return {
      orientation: 'CURRENT_MINUS_REFERENCE',
      timezone: EERR_TIME_ZONE,
      period,
      current,
      reference,
      scope: snapshot!.response.scope,
      sourceSignature: snapshot!.response.sourceSignature,
      calculationVersion: CALCULATION_VERSION,
      metrics: this.comparisonMetrics(current, reference),
    };
  }

  async consolidatedPeriods(
    current: EerrPeriod,
    reference: EerrPeriod,
    viewer: Viewer,
    targetNetMargin?: string,
  ): Promise<ConsolidatedPeriodComparisonResponse> {
    const [a, b] = await this.snapshots([current, reference], viewer, appliedMargin(targetNetMargin));
    const currentResponse = a!.response;
    const referenceResponse = b!.response;
    const currentIds = new Set(
      currentResponse.branches
        .filter((branch) => branch.temporal === 'EXPECTED')
        .map((branch) => branch.branchId),
    );
    const referenceIds = new Set(
      referenceResponse.branches
        .filter((branch) => branch.temporal === 'EXPECTED')
        .map((branch) => branch.branchId),
    );
    const currentById = new Map(
      currentResponse.branches.map((branch) => [branch.branchId, branch]),
    );
    const referenceById = new Map(
      referenceResponse.branches.map((branch) => [branch.branchId, branch]),
    );
    const inBoth = [...currentIds].filter((id) => referenceIds.has(id)).sort();
    const definitive =
      currentResponse.consolidated.definitive &&
      referenceResponse.consolidated.definitive;
    const metrics = Object.fromEntries(
      metricNames.map((name) => [
        name,
        compareMetricValues(
          definitive ? currentResponse.consolidated[name].value : null,
          definitive ? referenceResponse.consolidated[name].value : null,
          percentageNames.has(name) ? 'PERCENT' : 'ARS',
          !currentResponse.consolidated.definitive
            ? 'CURRENT_SUBTOTAL'
            : !referenceResponse.consolidated.definitive
              ? 'REFERENCE_SUBTOTAL'
              : 'CURRENT_NOT_CALCULABLE',
        ),
      ]),
    ) as ComparisonMetrics;
    return {
      orientation: 'CURRENT_MINUS_REFERENCE',
      timezone: EERR_TIME_ZONE,
      current: {
        period: current,
        coverage: currentResponse.coverage,
        consolidated: currentResponse.consolidated,
        invalidSources: [...a!.invalid].sort(),
        sources: currentResponse.sources,
        sourceSignature: currentResponse.sourceSignature,
      },
      reference: {
        period: reference,
        coverage: referenceResponse.coverage,
        consolidated: referenceResponse.consolidated,
        invalidSources: [...b!.invalid].sort(),
        sources: referenceResponse.sources,
        sourceSignature: referenceResponse.sourceSignature,
      },
      scope: currentResponse.scope,
      calculationVersion: CALCULATION_VERSION,
      goalComparison: Object.fromEntries((['targetSales', 'targetDifference', 'targetCompliance'] as const).map((name) => [name,
        compareMetricValues(
          currentResponse.consolidated[name].value,
          referenceResponse.consolidated[name].value,
          name === 'targetCompliance' ? 'PERCENT' : 'ARS',
          !currentResponse.consolidated.definitive ? 'CURRENT_SUBTOTAL'
            : !referenceResponse.consolidated.definitive ? 'REFERENCE_SUBTOTAL'
              : currentResponse.consolidated[name].value === null ? 'CURRENT_NOT_CALCULABLE' : 'REFERENCE_NOT_CALCULABLE',
        ),
      ])) as GoalComparisonMetrics,
      population: {
        inBoth,
        onlyCurrent: [...currentIds]
          .filter((id) => !referenceIds.has(id))
          .sort(),
        onlyReference: [...referenceIds]
          .filter((id) => !currentIds.has(id))
          .sort(),
        changedExistence: inBoth.filter(
          (id) =>
            !!currentById.get(id)?.eerrId !== !!referenceById.get(id)?.eerrId,
        ),
        changedCompleteness: inBoth.filter(
          (id) =>
            currentById.get(id)?.analysisStatus !==
            referenceById.get(id)?.analysisStatus,
        ),
      },
      metrics,
    };
  }

  private authorizedBranch(snapshot: Snapshot, id: string, includeGoals = false): ComparisonBranch {
    const branch = snapshot.response.branches.find(
      (item) => item.branchId === id.toLowerCase(),
    );
    if (!branch) throw new NotFoundException('Sucursal no disponible');
    return this.comparisonBranch(branch, snapshot.invalid, false, includeGoals);
  }

  private comparisonBranch(
    branch: DashboardBranch,
    invalid: Set<string>,
    showAvailable = false,
    includeGoals = false,
  ): ComparisonBranch {
    const complete =
      branch.analysisStatus === 'COMPLETE' && !invalid.has(branch.branchId);
    const available =
      (complete || showAvailable) && !invalid.has(branch.branchId);
    const block = (code: string) =>
      available
        ? (branch.blocks?.find((item) => item.code === code)?.value ?? null)
        : null;
    return {
      branchId: branch.branchId,
      name: branch.name,
      active: branch.active,
      temporal: branch.temporal,
      eerrId: branch.eerrId,
      revision: branch.revision,
      loadStatus: branch.loadStatus,
      status: invalid.has(branch.branchId) ? 'INVALID' : branch.analysisStatus,
      reason: invalid.has(branch.branchId) ? 'INVALID' : branch.reason,
      ...(includeGoals ? { goalIndicators: invalid.has(branch.branchId) ? null : branch.goalIndicators } : {}),
      metrics: {
        income: block(ROOTS[0].code),
        costs: block(ROOTS[1].code),
        expenses: block(ROOTS[2].code),
        grossMargin: available
          ? (branch.metrics?.grossMargin.value ?? null)
          : null,
        grossMarginPercent: available
          ? (branch.metrics?.grossMarginPercent.value ?? null)
          : null,
        netResult: available ? (branch.metrics?.netResult.value ?? null) : null,
        netResultPercent: available
          ? (branch.metrics?.netResultPercent.value ?? null)
          : null,
        breakEvenSales: available
          ? (branch.breakEvenSales?.value ?? null)
          : null,
      },
    };
  }

  private comparisonMetrics(
    current: ComparisonBranch,
    reference: ComparisonBranch,
  ): ComparisonMetrics {
    const reason =
      current.status !== 'COMPLETE'
        ? `CURRENT_${current.status}`
        : reference.status !== 'COMPLETE'
          ? `REFERENCE_${reference.status}`
          : null;
    return Object.fromEntries(
      metricNames.map((name) => [
        name,
        compareMetricValues(
          current.metrics[name],
          reference.metrics[name],
          percentageNames.has(name) ? 'PERCENT' : 'ARS',
          (reason ??
            (current.metrics[name] === null
              ? 'CURRENT_NOT_CALCULABLE'
              : 'REFERENCE_NOT_CALCULABLE')) as Parameters<
            typeof compareMetricValues
          >[3],
        ),
      ]),
    ) as ComparisonMetrics;
  }

  private goalComparison(
    current: ComparisonBranch,
    reference: ComparisonBranch,
  ): GoalComparisonMetrics {
    const names = ['targetSales', 'targetDifference', 'targetCompliance'] as const;
    return Object.fromEntries(names.map((name) => [name, compareMetricValues(
      current.goalIndicators?.[name].value ?? null,
      reference.goalIndicators?.[name].value ?? null,
      name === 'targetCompliance' ? 'PERCENT' : 'ARS',
      current.goalIndicators?.[name].value === null || !current.goalIndicators
        ? 'CURRENT_NOT_CALCULABLE' : 'REFERENCE_NOT_CALCULABLE',
    )])) as GoalComparisonMetrics;
  }

  private async snapshots(
    periods: EerrPeriod[],
    viewer: Viewer,
    targetNetMargin = DEFAULT_CONSOLIDATED_TARGET_NET_MARGIN,
  ): Promise<Snapshot[]> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const principal = await this.principal(viewer.sub);
      const branches = await this.branches(principal);
      const rows = await Promise.all(
        periods.map((period) => this.rows(period, branches, true)),
      );
      const initialKeys = periods.map((period, index) =>
        this.sourceKey(period, principal, branches, rows[index]!),
      );
      const snapshots = periods.map((period, index) => {
        const invalid = new Set<string>();
        const validRows = rows[index]!.map((row) => {
          if (!row.structure) return row;
          try {
            calculateEerr(publicStructure(row.structure), publicSalesGoal(row.salesGoal));
            return row;
          } catch {
            invalid.add(row.branchId.toString());
            return { ...row, structure: null };
          }
        });
        return {
          response: this.build(period, principal, branches, validRows, targetNetMargin),
          invalid,
          structures: new Map(validRows.map(row => [row.branchId.toString(), row.structure ?? null])),
        };
      });
      const checkedPrincipal = await this.principal(viewer.sub);
      const checkedBranches = await this.branches(checkedPrincipal);
      const checkedRows = await Promise.all(
        periods.map((period) => this.rows(period, checkedBranches, false)),
      );
      if (
        periods.every(
          (period, index) =>
            initialKeys[index] ===
            this.sourceKey(
              period,
              checkedPrincipal,
              checkedBranches,
              checkedRows[index]!,
            ),
        )
      )
        return snapshots;
    }
    throw new ConflictException({
      statusCode: 409,
      code: 'ANALYTICS_SOURCES_CHANGED',
      message:
        'Cambiaron las fuentes de comparacion; actualiza y vuelve a intentar',
    });
  }

  private async principal(id: string): Promise<Principal> {
    const user = await this.users.findActiveById(id);
    if (!user) throw new UnauthorizedException('Sesión inválida o vencida');
    return {
      isAdmin: user.isAdmin,
      branchAccesses: user.branchAccesses.map((access) => ({
        branchId: access.branchId.toLowerCase(),
        role: access.role,
      })),
    };
  }

  private async branches(principal: Principal): Promise<Branch[]> {
    const result = await this.branchesService.list(principal);
    if (result.length > MAX_BRANCHES)
      throw new BadRequestException(
        `El Dashboard admite hasta ${MAX_BRANCHES} sucursales accesibles`,
      );
    return result.map(({ id, name, active, startDate }) => ({
      id,
      name,
      active,
      startDate,
    }));
  }

  private async rows(
    period: EerrPeriod,
    branches: Branch[],
    full: boolean,
  ): Promise<Row[]> {
    if (branches.length === 0) return [];
    const rows = await this.eerrs
      .find({
        ...ACTIVE_EERR_FILTER,
        year: period.year,
        month: period.month,
        branchId: { $in: branches.map((branch) => branch.id) },
      })
      .select(full ? fullFields : revisionFields)
      .lean()
      .exec();
    return rows as unknown as Row[];
  }

  private async seriesRows(periods: EerrPeriod[], branches: Branch[], full: boolean): Promise<Row[]> {
    if (branches.length === 0) return [];
    const rows = await this.eerrs.find({
      ...ACTIVE_EERR_FILTER,
      branchId: { $in: branches.map(branch => branch.id) },
      $or: periods.map(({ year, month }) => ({ year, month })),
    }).select(full ? seriesFullFields : seriesRevisionFields).lean().exec();
    return rows as unknown as Row[];
  }

  private seriesResponse(
    query: ChartSeriesQueryDto,
    periods: EerrPeriod[],
    branches: Branch[],
    authorizedCount: number,
    snapshots: { period: EerrPeriod; invalid: Set<string>; rows: Row[]; dashboard: DashboardResponse }[],
    keys: string[],
  ): ChartSeriesResponse {
    const categoryNames = new Map<string, { categoryCode: string; parentCode: string; blockCode: string; name: string }>();
    const seriesKey = (code: string, parentCode: string, blockCode: string) =>
      JSON.stringify([code, parentCode, blockCode]);
    const categoriesByMonth = snapshots.map(snapshot => {
      const byBranch = new Map<string, Map<string, { source: CategoryResult; blockCode: string }>>();
      for (const branch of snapshot.dashboard.branches) {
        const row = snapshot.rows.find(candidate => candidate.branchId.toString() === branch.branchId);
        if (!row?.structure || branch.analysisStatus === 'EXCLUDED') continue;
        const analysis = calculateEerr(publicStructure(row.structure), publicSalesGoal(row.salesGoal));
        const byCode = new Map(analysis.categories.map(category => [category.code, category]));
        const data = new Map<string, { source: CategoryResult; blockCode: string }>();
        for (const category of analysis.categories) {
          let parent = category.parentCode;
          const seen = new Set<string>([category.code]);
          while (!ROOTS.some(root => root.code === parent)) {
            if (seen.has(parent)) throw this.invalidSource();
            seen.add(parent);
            const ancestor = byCode.get(parent);
            if (!ancestor) throw this.invalidSource();
            parent = ancestor.parentCode;
          }
          const key = seriesKey(category.code, category.parentCode, parent);
          data.set(key, { source: category, blockCode: parent });
          if (!categoryNames.has(key))
            categoryNames.set(key, { categoryCode: category.code, parentCode: category.parentCode, blockCode: parent, name: category.name });
        }
        byBranch.set(branch.branchId, data);
      }
      return byBranch;
    });
    const keysByIdentity = [...categoryNames.keys()].sort();
    const months = snapshots.map((snapshot, index) => {
      const dashboard = snapshot.dashboard;
      const branchPoints = dashboard.branches.map(branch => {
        const categoryMap = categoriesByMonth[index]!.get(branch.branchId);
        const categories: ChartCategoryPoint[] = keysByIdentity.map(key => {
          const entry = categoryMap?.get(key);
          const canonical = categoryNames.get(key)!;
          return {
            seriesKey: key,
            categoryCode: canonical.categoryCode,
            parentCode: entry?.source.parentCode ?? canonical.parentCode,
            blockCode: entry?.blockCode ?? canonical.blockCode,
            name: entry?.source.name ?? canonical.name,
            status: branch.analysisStatus === 'EXCLUDED' ? 'EXCLUDED' :
              snapshot.invalid.has(branch.branchId) ? 'INVALID' : entry?.source.status ?? 'MISSING',
            value: entry?.source.status === 'COMPLETE' ? entry.source.value : null,
            branchIds: entry ? [branch.branchId] : [],
          };
        });
        const block = (code: string): AggregateMetric => {
          const source = branch.blocks?.find(candidate => candidate.code === code);
          return source?.status === 'COMPLETE' && source.value !== null
            ? { status: 'COMPLETE', value: source.value, unit: 'ARS', reason: null }
            : { status: 'BLOCKED', value: null, unit: 'ARS', reason: source?.status === 'EMPTY' ? 'EMPTY_INPUT' : 'PENDING_INPUTS' };
        };
        const metrics: ChartSeriesMetrics | null = !snapshot.invalid.has(branch.branchId) && branch.metrics && branch.goalIndicators && branch.breakEvenSales ? {
          income: block(ROOTS[0]!.code), costs: block(ROOTS[1]!.code), expenses: block(ROOTS[2]!.code),
          ...branch.metrics,
          breakEvenSales: branch.breakEvenSales,
          targetSales: branch.goalIndicators.targetSales,
          targetCompliance: branch.goalIndicators.targetCompliance,
          trafficLight: branch.goalIndicators.trafficLight,
        } : null;
        return { branchId: branch.branchId, name: branch.name, eerrId: branch.eerrId,
          revision: branch.revision, status: snapshot.invalid.has(branch.branchId) ? 'INVALID' as const : branch.analysisStatus,
          metrics, categories };
      });
      const consolidated = query.scope === 'CONSOLIDATED' ? dashboard.consolidated : null;
      const consolidatedCategories: ChartCategoryPoint[] = query.scope === 'CONSOLIDATED' ? keysByIdentity.map(key => {
        const canonical = categoryNames.get(key)!;
        const present = branchPoints.filter(branch => branch.categories.find(category => category.seriesKey === key)?.status !== 'EXCLUDED');
        const values = present.map(branch => {
          const entry = categoriesByMonth[index]!.get(branch.branchId)?.get(key);
          return entry?.source ?? null;
        });
        const result = aggregateCategoryValues(values);
        const identities = present.map(branch => ({ branchId: branch.branchId,
          entry: categoriesByMonth[index]!.get(branch.branchId)?.get(key) }))
          .filter((value): value is { branchId: string; entry: { source: CategoryResult; blockCode: string } } => value.entry !== undefined);
        const incompatible = identities.length > 0 && present.some(branch => [...(categoriesByMonth[index]!.get(branch.branchId)?.values() ?? [])]
          .some(({ source, blockCode }) => source.code === canonical.categoryCode &&
            seriesKey(source.code, source.parentCode, blockCode) !== key));
        return { seriesKey: key, categoryCode: canonical.categoryCode,
          parentCode: identities[0]?.entry.source.parentCode ?? canonical.parentCode,
          blockCode: identities[0]?.entry.blockCode ?? canonical.blockCode,
          name: identities[0]?.entry.source.name ?? canonical.name,
          status: incompatible ? 'INVALID' as const : result.status,
          value: incompatible ? null : result.value,
          branchIds: identities.map(({ branchId }) => branchId),
        };
      }) : [];
      const status = snapshot.invalid.size ? 'INVALID' : dashboard.coverage.expected === 0 ? 'EXCLUDED' :
        dashboard.coverage.withEerr === 0 ? 'MISSING' :
        (query.scope === 'CONSOLIDATED' ? dashboard.consolidated.status === 'COMPLETE' : branchPoints[0]?.status === 'COMPLETE') ? 'COMPLETE' : 'PARTIAL';
      return { year: snapshot.period.year, month: snapshot.period.month, status: status as ChartSeriesResponse['months'][number]['status'],
        coverage: dashboard.coverage, sources: dashboard.sources, branches: branchPoints,
        consolidated: consolidated ? {
          income: consolidated.income, costs: consolidated.costs, expenses: consolidated.expenses,
          grossMargin: consolidated.grossMargin, grossMarginPercent: consolidated.grossMarginPercent,
          netResult: consolidated.netResult, netResultPercent: consolidated.netResultPercent,
          breakEvenSales: consolidated.breakEvenSales, targetSales: consolidated.targetSales,
          targetCompliance: consolidated.targetCompliance, trafficLight: consolidated.trafficLight,
        } : null,
        consolidatedCategories };
    });
    const dashboardScope = snapshots[0]!.dashboard.scope;
    const filtered = query.scope === 'BRANCH' || query.branchIds !== undefined;
    return { scope: query.scope, effectiveScope: {
      ...dashboardScope,
      type: filtered ? 'FILTERED' : dashboardScope.type,
      baseType: dashboardScope.type,
      authorizedCount,
      includedCount: branches.length,
      label: !filtered ? dashboardScope.label : query.scope === 'BRANCH'
        ? 'Sucursal seleccionada' : 'Consolidado filtrado',
    },
      from: periods[0]!, to: periods[periods.length - 1]!, timezone: EERR_TIME_ZONE,
      calculationVersion: CALCULATION_VERSION,
      includedBranches: branches.map(branch => ({ branchId: branch.id, name: branch.name })),
      sourceSignature: createHash('sha256').update(keys.join('|')).digest('hex'), months };
  }

  private sourceKey(
    period: EerrPeriod,
    principal: Principal,
    branches: Branch[],
    rows: Row[],
  ): string {
    const byId = new Map<string, Row>();
    for (const row of rows) {
      const branchId = row.branchId.toString();
      if (byId.has(branchId)) throw this.invalidSource();
      byId.set(branchId, row);
    }
    return JSON.stringify({
      period: { year: period.year, month: period.month },
      calculationVersion: CALCULATION_VERSION,
      isAdmin: principal.isAdmin,
      accesses: [...principal.branchAccesses].sort(
        (a, b) =>
          a.branchId.localeCompare(b.branchId) || a.role.localeCompare(b.role),
      ),
      branches: [...branches]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((branch) => {
          const row = byId.get(branch.id);
          const revision = row ? (row.revision ?? 0) : null;
          if (
            revision !== null &&
            (!Number.isSafeInteger(revision) || revision < 0)
          )
            throw this.invalidSource();
          const startDate = new Date(branch.startDate);
          if (!Number.isFinite(startDate.getTime())) throw this.invalidSource();
          return {
            id: branch.id,
            name: branch.name,
            active: branch.active,
            startDate: startDate.toISOString(),
            population: dashboardPopulation(
              period,
              startDate,
              branch.active,
              !!row,
            ),
            eerrId: row?._id ?? null,
            revision,
          };
        }),
    });
  }

  private build(
    period: EerrPeriod,
    principal: Principal,
    branches: Branch[],
    rows: Row[],
    targetNetMargin = DEFAULT_CONSOLIDATED_TARGET_NET_MARGIN,
  ): DashboardResponse {
    const key = this.sourceKey(period, principal, branches, rows);
    const byId = new Map(rows.map((row) => [row.branchId.toString(), row]));
    const coverage: DashboardResponse['coverage'] = {
      expected: 0,
      withEerr: 0,
      withoutEerr: 0,
      complete: 0,
      partial: 0,
      pending: 0,
      empty: 0,
      uninitialized: 0,
      inactiveWithHistory: 0,
      inactiveWithoutHistory: 0,
      excludedNotStarted: 0,
    };
    const sources: DashboardResponse['sources'] = [];
    const items: DashboardBranch[] = [];
    const aggregateSources: AggregateSource[] = [];
    for (const branch of [...branches].sort((a, b) =>
      a.id.localeCompare(b.id),
    )) {
      const row = byId.get(branch.id);
      const revision = row ? (row.revision ?? 0) : null;
      sources.push({ branchId: branch.id, eerrId: row?._id ?? null, revision });
      const temporal = dashboardPopulation(
        period,
        new Date(branch.startDate),
        branch.active,
        !!row,
      );
      if (temporal === 'NOT_STARTED') coverage.excludedNotStarted++;
      else if (temporal === 'INACTIVE_WITHOUT_HISTORY')
        coverage.inactiveWithoutHistory++;
      else {
        coverage.expected++;
        if (!branch.active) coverage.inactiveWithHistory++;
        if (row) coverage.withEerr++;
        else coverage.withoutEerr++;
      }
      let analysis: AnalysisCalculation | null = null;
      let analysisStatus: DashboardBranch['analysisStatus'] =
        temporal === 'EXPECTED' ? 'NO_EERR' : 'EXCLUDED';
      if (temporal === 'EXPECTED' && row) {
        try {
          analysis = calculateEerr(publicStructure(row.structure), publicSalesGoal(row.salesGoal));
        } catch {
          throw this.invalidSource();
        }
        if (!analysis.initialized) analysisStatus = 'UNINITIALIZED';
        else if (analysis.blocks.some((block) => block.status === 'EMPTY'))
          analysisStatus = 'EMPTY';
        else if (analysis.blocks.some((block) => block.status === 'PARTIAL'))
          analysisStatus = 'PARTIAL';
        else if (analysis.blocks.some((block) => block.status === 'PENDING'))
          analysisStatus = 'PENDING';
        else analysisStatus = 'COMPLETE';
        coverage[
          analysisStatus.toLowerCase() as
            'complete' | 'partial' | 'pending' | 'empty' | 'uninitialized'
        ]++;
      }
      if (temporal === 'EXPECTED')
        aggregateSources.push({ branchId: branch.id, analysis });
      const reason =
        temporal !== 'EXPECTED'
          ? temporal
          : analysisStatus === 'COMPLETE'
            ? null
            : analysisStatus;
      items.push({
        branchId: branch.id,
        name: branch.name,
        active: branch.active,
        temporal,
        eerrId: row?._id ?? null,
        revision,
        loadStatus: row?.loadStatus ?? null,
        lifecycleStatus: row ? row.lifecycleStatus ?? 'OPEN' : null,
        analysisStatus,
        reason,
        blocks: analysis?.blocks ?? null,
        metrics: analysis?.metrics ?? null,
        breakEvenSales: analysis?.projections.breakEvenSales ?? null,
        goalIndicators: analysis ? {
          targetSales: analysis.projections.targetSales,
          targetDifference: analysis.projections.targetDifference,
          targetCompliance: analysis.projections.targetCompliance,
          trafficLight: analysis.projections.trafficLight,
        } : null,
      });
    }
    const calculation = aggregateEerr(aggregateSources);
    return {
      year: period.year,
      month: period.month,
      timezone: EERR_TIME_ZONE,
      calculationVersion: CALCULATION_VERSION,
      scope: {
        type: principal.isAdmin ? 'GLOBAL' : 'ACCESSIBLE',
        authorizedCount: branches.length,
        expectedCount: coverage.expected,
        label: principal.isAdmin
          ? 'Consolidado global'
          : 'Consolidado de mis sucursales accesibles',
      },
      coverage,
      consolidated: {
        ...calculation,
        ...calculateConsolidatedGoal(calculation, targetNetMargin),
        label: calculation.definitive
          ? 'Consolidado definitivo'
          : `Subtotal de ${calculation.includedCount} de ${coverage.expected} sucursales esperadas`,
        breakEvenAssumption:
          calculation.breakEvenSales.value === null
            ? null
            : 'Supone que se mantiene la mezcla observada de ventas y costos variables.',
      },
      branches: items,
      sources,
      sourceSignature: createHash('sha256').update(key).digest('hex'),
    };
  }

  private invalidSource() {
    return new InternalServerErrorException({
      statusCode: 500,
      code: 'INVALID_PERSISTED_DATA',
      message: 'No se pudo calcular el Dashboard con los datos guardados',
    });
  }
}
