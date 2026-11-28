import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aggregateCategoryValues } from '../dist/index.js';

const category = (value, overrides = {}) => ({
  nodeId: 'local', code: 'stable', name: 'Ventas', parentNodeId: 'local-parent',
  parentCode: 'income', depth: 1, position: 0, status: 'COMPLETE', value,
  completeness: { loadedCount: 1, pendingCount: 0, totalCount: 1, completenessPercent: '100.0000' },
  ...overrides,
});

test('agrega importes exactos y conserva cero explícito', () => {
  assert.deepEqual(aggregateCategoryValues([category('10000000000000.01'), category('0.00')]),
    { status: 'COMPLETE', value: '10000000000000.01' });
});
test('no publica un subtotal como definitivo si falta o está pendiente una fuente', () => {
  assert.deepEqual(aggregateCategoryValues([category('10.00'), null]), { status: 'PARTIAL', value: null });
  assert.deepEqual(aggregateCategoryValues([category('10.00'), category(null, { status: 'PENDING' })]),
    { status: 'PARTIAL', value: null });
  assert.deepEqual(aggregateCategoryValues([null, null]), { status: 'MISSING', value: null });
});
test('rechaza la agregación de identidades incompatibles aunque el nombre coincida', () => {
  assert.deepEqual(aggregateCategoryValues([category('10.00'), category('20.00', { parentCode: 'costs' })]),
    { status: 'INVALID', value: null });
});
