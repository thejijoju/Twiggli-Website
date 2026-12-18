// node --test functions/earningsReport.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reportRange, reportData, rangeLabel, reportMail } from './earningsReport.js';

test('preset ranges', () => {
  assert.deepEqual(reportRange('lastMonth', '2026-12-18'), { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(reportRange('lastMonth', '2026-01-02'), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(reportRange('lastQuarter', '2026-12-18'), { from: '2026-07-01', to: '2026-09-30' });
  assert.deepEqual(reportRange('lastQuarter', '2026-01-02'), { from: '2025-10-01', to: '2025-12-31' });
  assert.deepEqual(reportRange('ytd', '2026-12-18'), { from: '2026-01-01', to: '2026-12-18' });
  assert.deepEqual(reportRange('lastYear', '2026-12-18'), { from: '2025-01-01', to: '2025-12-31' });
});

const lines = [
  { day: '2026-11-07', what: 'Vulva painting', people: 3, paid: 12000, fee: 1800, payout: 10200, how: 'stripe', at: Date.UTC(2026, 10, 5, 10) },
  { day: '2026-12-02', what: 'Gutschein', people: 0, paid: 5000, fee: 750, payout: 4250, how: 'voucher-bank', at: Date.UTC(2026, 11, 2, 10) },
  { day: '2026-09-02', what: 'Vulva painting', people: 2, paid: 8000, fee: 1200, payout: 6800, how: 'stripe', at: Date.UTC(2026, 8, 2, 10) },
];
const workshops = [{ title: 'Vulva painting', keys: ['vulva-painting'] }, { title: 'Private group', keys: ['private-group'] }];

test('totals, workshops, months, payouts', () => {
  const d = reportData({ lines, from: '2026-10-01', to: '2026-12-18', workshops });
  assert.deepEqual(d.sum, { gross: 17000, adj: 0, fee: 2550, total: 14450, n: 2 });
  assert.deepEqual(d.byWs.map((w) => [w.name, w.total]), [['Vulva painting', 10200], ['Private group', 0], [null, 4250]]);
  assert.deepEqual(d.byMonth.map((m) => [m.m, m.partial, m.gross]), [[10, false, 0], [11, false, 12000], [12, true, 5000]]);
  assert.deepEqual(d.payouts.map((p) => [p.how, p.amount]), [['stripe', 10200], ['bank', 0], ['twiggli', 4250]]);
  assert.equal(d.stats.bookings, 1); assert.equal(d.stats.vouchers, 1);
});

test('only the chosen workshops, without vouchers', () => {
  const d = reportData({ lines, from: '2026-01-01', to: '2026-12-31', workshops, pick: ['private-group'], other: false });
  assert.equal(d.sum.gross, 0);
  assert.equal(d.picked, 1); assert.equal(d.of, 2);
});

test('labels and email', () => {
  assert.equal(rangeLabel('2026-01-01', '2026-12-18', 'de'), '1. Jan. – 18. Dez. 2026');
  const m = reportMail(reportData({ lines, from: '2026-10-01', to: '2026-12-31' }), { kind: 'quarterly', lang: 'en', link: 'https://x/?report=1' });
  assert.equal(m.subject, 'Your Twiggli earnings report: Q4 2026');
  assert.match(m.html, /Earnings report/);
});
