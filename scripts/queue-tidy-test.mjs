// Tests for the tidier queue: ordering (active first, done last) and auto-prune
// of finished items so the list never piles up.
import assert from 'node:assert';

// mirror the panel's logic
const STATE_ORDER = { working: 0, pending: 1, error: 2, done: 3 };
const sortFn = (queue) =>
  [...queue].sort((a, b) => {
    const s = (STATE_ORDER[a.state] ?? 9) - (STATE_ORDER[b.state] ?? 9);
    if (s !== 0) return s;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });

function pruneDone(queue, keep = 3) {
  const done = queue.filter((x) => x.state === 'done');
  if (done.length <= keep) return queue;
  const keepIds = new Set(
    done.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, keep).map((x) => x.id),
  );
  return queue.filter((x) => x.state !== 'done' || keepIds.has(x.id));
}

// 1) ordering: working > pending > error > done; newest first within a group
{
  const q = [
    { id: 'd1', state: 'done', createdAt: 5 },
    { id: 'p1', state: 'pending', createdAt: 3 },
    { id: 'w1', state: 'working', createdAt: 1 },
    { id: 'd2', state: 'done', createdAt: 9 },
    { id: 'e1', state: 'error', createdAt: 2 },
    { id: 'p2', state: 'pending', createdAt: 8 },
  ];
  const order = sortFn(q).map((x) => x.id);
  assert.deepEqual(order, ['w1', 'p2', 'p1', 'e1', 'd2', 'd1']);
  console.log('  ✓ active on top, newest-first, finished at the bottom:', order.join(' '));
}

// 2) prune keeps only the newest N done items, never touches active ones
{
  const q = [
    { id: 'a', state: 'working', createdAt: 1 },
    { id: 'p', state: 'pending', createdAt: 2 },
    ...Array.from({ length: 6 }, (_, i) => ({ id: 'd' + i, state: 'done', createdAt: i + 1 })),
  ];
  const out = pruneDone(q, 3);
  const doneIds = out.filter((x) => x.state === 'done').map((x) => x.id);
  assert.equal(doneIds.length, 3, 'keeps only 3 done');
  assert.deepEqual(doneIds.sort(), ['d3', 'd4', 'd5'], 'keeps the newest 3');
  assert.ok(out.some((x) => x.id === 'a') && out.some((x) => x.id === 'p'), 'active untouched');
  console.log('  ✓ prune keeps newest 3 done, preserves active items');
}

// 3) prune is a no-op when few done
{
  const q = [{ id: 'd', state: 'done', createdAt: 1 }];
  assert.deepEqual(pruneDone(q, 3), q);
  console.log('  ✓ prune is a no-op below the threshold');
}

console.log('\nQUEUE TIDY TESTS PASSED');
