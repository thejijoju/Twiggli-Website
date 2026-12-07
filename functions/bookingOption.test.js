// node --test functions/bookingOption.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optionPrice } from './bookingOption.js';

const opts = [{ label: 'Kleines Glas', price: 45 }, { label: 'Großes Glas', price: 65.5 }];

test('no options: the date price, whatever was sent', () => {
  assert.deepEqual(optionPrice(undefined, undefined, 40), { price: 40, label: '' });
  assert.deepEqual(optionPrice([], '1', 40), { price: 40, label: '' });
});
test('pick by index or by name', () => {
  assert.deepEqual(optionPrice(opts, 1, 40), { price: 65.5, label: 'Großes Glas' });
  assert.deepEqual(optionPrice(opts, '0', 40), { price: 45, label: 'Kleines Glas' });
  assert.deepEqual(optionPrice(opts, ' großes glas ', 40), { price: 65.5, label: 'Großes Glas' });
});
test('options but no pick: the date price', () => {
  assert.deepEqual(optionPrice(opts, undefined, 40), { price: 40, label: '' });
  assert.deepEqual(optionPrice(opts, '', 40), { price: 40, label: '' });
});
test('an unknown pick: refused', () => {
  assert.equal(optionPrice(opts, 2, 40), null);
  assert.equal(optionPrice(opts, 'Riesiges Glas', 40), null);
  assert.equal(optionPrice(opts, -1, 40), null);
});
