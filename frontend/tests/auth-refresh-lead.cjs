const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadTsModule } = require('./helpers/load-ts-module.cjs');

const storage = loadTsModule(path.join(__dirname, '../lib/api/authStorage.ts'), { atob });

function jwtWithLifetime(seconds) {
  const iat = 1_800_000_000;
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${encode({ alg: 'HS256' })}.${encode({ iat, exp: iat + seconds })}.signature`;
}

test('30-day admin tokens keep the two-day renewal lead', () => {
  assert.equal(storage.refreshLeadSeconds(jwtWithLifetime(30 * 86400)), 2 * 86400);
});

test('one-hour tokens renew 15 minutes ahead instead of on every page load', () => {
  assert.equal(storage.refreshLeadSeconds(jwtWithLifetime(3600)), 900);
});

test('very short tokens never use a lead below one minute', () => {
  assert.equal(storage.refreshLeadSeconds(jwtWithLifetime(120)), 60);
});

test('malformed or legacy tokens fall back to the safe two-day lead', () => {
  assert.equal(storage.refreshLeadSeconds('not-a-jwt'), 2 * 86400);
  assert.equal(storage.refreshLeadSeconds(null), 2 * 86400);
  const noIat = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ exp: 1 })).toString('base64url')}.x`;
  assert.equal(storage.refreshLeadSeconds(noIat), 2 * 86400);
});
