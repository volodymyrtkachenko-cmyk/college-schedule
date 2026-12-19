const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadTsModule } = require('./helpers/load-ts-module.cjs');

const state = loadTsModule(path.join(__dirname, '../lib/notFoundState.ts'));

test('404 flag notifies subscribers only on real changes', () => {
  let calls = 0;
  const unsubscribe = state.subscribeNotFound(() => { calls += 1; });
  assert.equal(state.isNotFoundActive(), false);
  state.setNotFoundActive(true);
  state.setNotFoundActive(true);
  assert.equal(state.isNotFoundActive(), true);
  assert.equal(calls, 1);
  state.setNotFoundActive(false);
  assert.equal(calls, 2);
  unsubscribe();
  state.setNotFoundActive(true);
  assert.equal(calls, 2);
  state.setNotFoundActive(false);
});
