const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadTsModule } = require('./helpers/load-ts-module.cjs');

const { formatRoom } = loadTsModule(path.join(__dirname, '../lib/format.ts'));

test('numeric rooms get the "ауд." prefix', () => {
  assert.equal(formatRoom('309'), 'ауд. 309');
  assert.equal(formatRoom('ауд. 411'), 'ауд. 411');
});

test('named rooms are shown with one consistent capitalisation', () => {
  assert.equal(formatRoom('спортивний комплекс'), 'Спортивний комплекс');
  assert.equal(formatRoom('Спортивний комплекс'), 'Спортивний комплекс');
  assert.equal(formatRoom('дистанційно'), 'Дистанційно');
});
