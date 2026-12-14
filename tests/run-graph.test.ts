import assert from 'node:assert/strict';
import test from 'node:test';
import { readGraph } from '../src/shared/runGraph';
import { layoutGraph } from '../src/renderer/components/GraphCanvas';

test('joins parallel branches and deduplicates projection edges', () => {
  const nodes = readGraph({
    nodes: [
      { id: 'join', depends_on: ['left', 'unknown', 'join'], status: 'failed', failure_reason: 'timeout' },
      { id: 'left', depends_on: ['start'] },
      { id: 'right' },
      { id: 'start' },
    ],
    edges: [
      { from: 'left', to: 'join' },
      { from: 'right', to: 'join' },
      { from: 'start', to: 'right' },
    ],
  });
  assert.deepEqual(nodes[0].dependencies, ['left', 'right']);
  assert.equal(nodes[0].detail, 'timeout');
  const { points } = layoutGraph(nodes);
  assert.equal(points.get('left')!.y, points.get('right')!.y);
  assert.notEqual(points.get('left')!.x, points.get('right')!.x);
  assert.ok(points.get('start')!.y < points.get('left')!.y);
  assert.ok(points.get('join')!.y > points.get('right')!.y);
});

test('ignores unavailable projections and keeps cyclic snapshots bounded', () => {
  assert.deepEqual(readGraph({ nodes: {} }), []);
  assert.deepEqual(readGraph(null), []);
  const nodes = readGraph({ nodes: [null, {}, { id: 'a', depends_on: ['b'] }, { id: 'b', depends_on: ['a'] }] });
  assert.equal(layoutGraph(nodes).points.size, 2);
});
