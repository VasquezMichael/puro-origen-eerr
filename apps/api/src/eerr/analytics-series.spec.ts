import { randomUUID } from 'node:crypto';
import { BadRequestException, NotFoundException, ConflictException } from '@nestjs/common';
import { ROOTS, type EerrStructure } from '@puro-origen/domain';
import { storedStructure } from './schemas/structure.schema.js';
import { AnalyticsService } from './analytics.service.js';
import { EerrClock } from './eerr-clock.js';
import type { ChartSeriesQueryDto } from './dto/eerr.dto.js';

const actor = '555555555555555555555555';
const first = '111111111111111111111111';
const second = '222222222222222222222222';
const categoryCode = randomUUID();
const branch = (id: string, name: string) => ({ id, name, active: true, startDate: new Date('2024-01-01T03:00:00Z') });
const money = (value: string | null) => ({ state: value === null ? 'SIN_CARGAR' as const : 'CARGADO' as const,
  input: null, value, currency: 'ARS' as const, scale: 2 as const });
function structure(income: string | null, categoryName = 'Ventas', code: string = categoryCode, withCategory = true): EerrStructure {
  const roots = ROOTS.map((root, position) => ({ ...root, nodeId: randomUUID(), parentId: null,
    position, kind: 'BLOCK' as const }));
  const category = { nodeId: randomUUID(), code, parentId: roots[0]!.nodeId,
    position: 0, name: categoryName, kind: 'CATEGORY' as const };
  const entries = [income, '40.00', '20.00'].map((value, index) => ({ nodeId: randomUUID(),
    code: randomUUID(), parentId: index === 0 && withCategory ? category.nodeId : roots[index]!.nodeId,
    position: 0, name: `Ítem ${index}`, kind: 'ITEM' as const, amount: money(value) }));
  return { schemaVersion: 1, structureVersion: 1, initializedAt: '2026-08-01T03:00:00Z',
    initializedBy: actor, nodes: [...roots, ...(withCategory ? [category] : []), ...entries] };
}
type Row = { _id: string; branchId: string; year: number; month: number; revision: number;
  structure: ReturnType<typeof storedStructure>; deletedAt?: Date };
const query = (months: number, scope: ChartSeriesQueryDto['scope'] = 'BRANCH'): ChartSeriesQueryDto => ({
  scope, branchId: scope === 'BRANCH' ? first : undefined,
  fromYear: 2025, fromMonth: 1, toYear: 2025 + Math.floor((months - 1) / 12),
  toMonth: ((months - 1) % 12) + 1,
});

describe('GRF-01 series históricas', () => {
  let rows: Row[];
  let reads: number;
  let writes: number;
  let changeAfterRead: (() => void) | null;
  let admin: boolean;
  let service: AnalyticsService;
  beforeEach(() => {
    rows = []; reads = 0; writes = 0; changeAfterRead = null; admin = true;
    const model = { find: (filter: { branchId: { $in: string[] }; $or: { year: number; month: number }[] }) => ({
      select() { return this; }, lean() { return this; }, exec: async () => {
        reads++;
        const result = rows.filter(row => !row.deletedAt && filter.branchId.$in.includes(row.branchId) &&
          filter.$or.some(period => period.year === row.year && period.month === row.month)).map(row => ({ ...row }));
        changeAfterRead?.();
        return result;
      },
    }), create: () => { writes++; throw Error('write'); }, updateOne: () => { writes++; throw Error('write'); } };
    const branches = { list: async (principal: { isAdmin: boolean }) =>
      principal.isAdmin ? [branch(first, 'Centro'), branch(second, 'Norte')] : [branch(first, 'Centro')] };
    const users = { findActiveById: async () => ({ isAdmin: admin,
      branchAccesses: admin ? [] : [{ branchId: first, role: 'READER' }] }) };
    service = new AnalyticsService(model as never, branches as never, users as never,
      { now: () => new Date('2026-11-15T12:00:00Z') } as EerrClock);
  });
  const add = (branchId: string, year: number, month: number, income: string | null,
    name?: string, code?: string) => rows.push({ _id: randomUUID(), branchId, year, month,
      revision: 1, structure: storedStructure(structure(income, name, code)) });
  const moveCategoryToCosts = (row: Row) => {
    const nodes = row.structure.nodes;
    const category = nodes.find(node => node.kind === 'CATEGORY')!;
    category.parentId = nodes.find(node => node.code === ROOTS[1]!.code)!.nodeId;
    nodes.find(node => node.kind === 'ITEM' && node.parentId === category.parentId)!.position = 1;
  };
  const run = (input: ChartSeriesQueryDto) => service.series(input, { sub: actor } as never);

  it.each([3, 6, 12, 24])('devuelve %i meses explícitos con una consulta de datos y otra de revisión', async months => {
    const range = months === 24 ? { ...query(months), fromYear: 2024, fromMonth: 12, toYear: 2026, toMonth: 11 } : query(months);
    const response = await run(range);
    expect(response.months).toHaveLength(months);
    expect(response.months.every(month => month.status === 'MISSING')).toBe(true);
    expect(reads).toBe(2);
    expect(writes).toBe(0);
  });
  it('valida rangos, futuro y filtros contradictorios', async () => {
    await expect(run({ ...query(3), toYear: 2024 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ ...query(24), toYear: 2027, toMonth: 1 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ ...query(3), fromMonth: 4, toMonth: 2 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ ...query(3), branchIds: [first] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run({ ...query(3, 'CONSOLIDATED'), branchIds: [first, first] })).rejects.toBeInstanceOf(BadRequestException);
  });
  it('rechaza sucursales sin permiso y consolida solo las accesibles', async () => {
    admin = false;
    await expect(run({ ...query(1), branchId: second })).rejects.toBeInstanceOf(NotFoundException);
    await expect(run({ ...query(1, 'CONSOLIDATED'), branchIds: [second] })).rejects.toBeInstanceOf(NotFoundException);
    const result = await run(query(1, 'CONSOLIDATED'));
    expect(result.includedBranches.map(value => value.branchId)).toEqual([first]);
    expect(result.effectiveScope).toMatchObject({ type: 'ACCESSIBLE', baseType: 'ACCESSIBLE', authorizedCount: 1, includedCount: 1 });
  });
  it('preserva cero, pendiente, renombres y ausencia histórica por code', async () => {
    add(first, 2025, 1, '0.00', 'Ventas antiguas');
    add(first, 2025, 2, null, 'Ventas nuevas');
    add(first, 2025, 3, '100.00', 'Ventas nuevas');
    const response = await run(query(3));
    expect(response.months.map(month => month.status)).toEqual(['COMPLETE', 'PARTIAL', 'COMPLETE']);
    expect(response.months[0]!.branches[0]!.categories[0]).toMatchObject({ categoryCode,
      name: 'Ventas antiguas', status: 'COMPLETE', value: '0.00' });
    expect(response.months[1]!.branches[0]!.categories[0]).toMatchObject({ categoryCode,
      name: 'Ventas nuevas', status: 'PENDING', value: null });
    expect(response.months[2]!.branches[0]!.metrics?.netResult.value).toBe('40.00');
    expect(writes).toBe(0);
  });
  it('consolida bases y métricas derivadas del motor sin promediar porcentajes', async () => {
    add(first, 2025, 1, '100.00'); add(second, 2025, 1, '200.00');
    const response = await run({ ...query(1, 'CONSOLIDATED'), branchIds: [first, second] });
    expect(response.includedBranches.map(value => value.branchId)).toEqual([first, second]);
    expect(response.effectiveScope).toMatchObject({ type: 'FILTERED', baseType: 'GLOBAL', authorizedCount: 2, includedCount: 2 });
    const month = response.months[0]!;
    expect(month.consolidated).toMatchObject({ income: { value: '300.00' }, costs: { value: '80.00' },
      netResult: { value: '180.00' }, netResultPercent: { value: '60.0000' } });
    expect(month.consolidatedCategories[0]).toMatchObject({ categoryCode, status: 'COMPLETE', value: '300.00' });
  });
  it('distingue categoría ausente y resultado negativo sin fabricar métricas no calculables', async () => {
    add(first, 2025, 1, '10.00');
    rows.push({ _id: randomUUID(), branchId: first, year: 2025, month: 2,
      revision: 1, structure: storedStructure(structure('0.00', 'Ventas', categoryCode, false)) });
    const response = await run(query(2));
    expect(response.months[0]!.branches[0]!.metrics).toMatchObject({
      netResult: { value: '-50.00' },
      breakEvenSales: { status: 'BLOCKED', value: null, reason: 'NON_POSITIVE_CONTRIBUTION_MARGIN' },
    });
    expect(response.months[1]!.branches[0]!.categories[0]).toMatchObject({
      categoryCode, status: 'MISSING', value: null,
    });
  });
  it('no fusiona categorías con igual nombre pero code o jerarquía distintos', async () => {
    add(first, 2025, 1, '100.00'); add(second, 2025, 1, '100.00', 'Ventas', randomUUID());
    const month = (await run(query(1, 'CONSOLIDATED'))).months[0]!;
    expect(month.consolidatedCategories).toHaveLength(2);
    expect(month.consolidatedCategories.every(category => category.status === 'PARTIAL')).toBe(true);
  });
  it('marca incompatible un mismo code bajo bloques distintos', async () => {
    add(first, 2025, 1, '100.00'); add(second, 2025, 1, '100.00');
    moveCategoryToCosts(rows[1]!);
    const month = (await run(query(1, 'CONSOLIDATED'))).months[0]!;
    expect(month.consolidatedCategories).toHaveLength(2);
    expect(month.consolidatedCategories.every(category => category.categoryCode === categoryCode && category.status === 'INVALID' && category.value === null)).toBe(true);
    expect(month.branches.every(branch => branch.categories.some(category => category.categoryCode === categoryCode && category.status === 'COMPLETE'))).toBe(true);
  });
  it('separa dos jerarquías históricas del mismo code sin invalidar meses válidos', async () => {
    add(first, 2025, 1, '100.00'); add(second, 2025, 1, '200.00');
    add(first, 2025, 2, '150.00'); add(second, 2025, 2, '250.00');
    moveCategoryToCosts(rows[2]!); moveCategoryToCosts(rows[3]!);
    const response = await run({ ...query(2, 'CONSOLIDATED'), branchIds: [first, second] });
    const january = response.months[0]!.consolidatedCategories;
    const february = response.months[1]!.consolidatedCategories;
    expect(january).toHaveLength(2);
    expect(february).toHaveLength(2);
    expect(new Set(january.map(category => category.seriesKey)).size).toBe(2);
    expect(january.find(category => category.status === 'COMPLETE')).toMatchObject({ categoryCode, value: '300.00' });
    expect(january.find(category => category.status === 'MISSING')).toMatchObject({ categoryCode, value: null });
    expect(february.find(category => category.status === 'COMPLETE')).toMatchObject({ categoryCode, value: '400.00' });
    expect(february.find(category => category.status === 'MISSING')).toMatchObject({ categoryCode, value: null });
    expect(january.find(category => category.status === 'COMPLETE')!.seriesKey)
      .not.toBe(february.find(category => category.status === 'COMPLETE')!.seriesKey);
  });
  it('distingue consolidado global de subconjunto explícito del administrador', async () => {
    const global = await run(query(1, 'CONSOLIDATED'));
    const filtered = await run({ ...query(1, 'CONSOLIDATED'), branchIds: [first] });
    expect(global.effectiveScope).toMatchObject({ type: 'GLOBAL', baseType: 'GLOBAL', authorizedCount: 2, includedCount: 2 });
    expect(filtered.effectiveScope).toMatchObject({ type: 'FILTERED', baseType: 'GLOBAL', authorizedCount: 2, includedCount: 1, label: 'Consolidado filtrado' });
    expect(filtered.months[0]!.branches.map(branch => branch.branchId)).toEqual([first]);
  });
  it('responde 409 si cambian las revisiones en ambos intentos', async () => {
    add(first, 2025, 1, '100.00');
    changeAfterRead = () => { rows[0]!.revision++; };
    await expect(run(query(1))).rejects.toBeInstanceOf(ConflictException);
    expect(writes).toBe(0);
  });
  it('marca una fuente persistida inválida sin publicar métricas de ella', async () => {
    add(first, 2025, 1, '100.00');
    rows[0]!.structure.nodes[0]!.code = 'invalid';
    const month = (await run(query(1))).months[0]!;
    expect(month.status).toBe('INVALID');
    expect(month.branches[0]).toMatchObject({ status: 'INVALID', metrics: null });
  });
});
