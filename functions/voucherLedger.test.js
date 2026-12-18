// node --test functions/voucherLedger.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOLD_MS, holdLive, heldCents, freeCents, takeCents } from './voucherLedger.js';

const now = Date.UTC(2026, 11, 18, 15);

test('holds lapse after 7 days, or at their own end', () => {
  assert.equal(holdLive({ cents: 100, at: now - 1000 }, now), true);
  assert.equal(holdLive({ cents: 100, at: now - HOLD_MS - 1 }, now), false);
  assert.equal(holdLive({ cents: 100, at: now - 1000, until: now + 1000 }, now), true);
  assert.equal(holdLive({ cents: 100, at: now - 1000, until: now - 1 }, now), false);
});

test('other people\'s holds count, your own does not', () => {
  const v = { balance: 90, holds: { req1: { cents: 4500, at: now }, ck1: { cents: 3000, at: now, until: now + 60000 }, old: { cents: 9000, at: now - HOLD_MS - 1 } } };
  assert.equal(heldCents(v, '', now), 7500);
  assert.equal(heldCents(v, 'req1', now), 3000);
  assert.equal(freeCents(v, '', now), 1500);
  assert.equal(freeCents(v, 'req1', now), 6000);
});

test('a fully used voucher gives nothing', () => {
  assert.deepEqual(takeCents({ balance: 0 }, 'b1', 9000, now), { take: 0, balanceCents: 0 });
});

test('a booking takes its own hold, never more than is left', () => {
  const v = { balance: 90, holds: { req1: { cents: 9000, at: now } } };
  // The request that holds the €90 takes it all.
  assert.deepEqual(takeCents(v, 'req1', 9000, now), { take: 9000, balanceCents: 0 });
  // Anyone else gets nothing while it is held.
  assert.deepEqual(takeCents(v, 'other', 9000, now), { take: 0, balanceCents: 9000 });
});

test('two bookings on one code: the second only gets what is left', () => {
  let v = { balance: 90 };
  const first = takeCents(v, 'a', 6000, now);
  v = { balance: first.balanceCents / 100 };
  const second = takeCents(v, 'b', 6000, now);
  assert.equal(first.take, 6000);
  assert.equal(second.take, 3000);
  assert.equal(second.balanceCents, 0);
  // A third finds it used up.
  assert.equal(takeCents({ balance: 0 }, 'c', 6000, now).take, 0);
});

test('cents stay exact', () => {
  assert.deepEqual(takeCents({ balance: 59.9 }, 'x', 1990, now), { take: 1990, balanceCents: 4000 });
});
