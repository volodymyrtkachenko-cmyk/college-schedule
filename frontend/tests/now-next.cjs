const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadTsModule } = require('./helpers/load-ts-module.cjs');

const { resolveNowNext, describeNowNext, formatDuration, formatClock } = loadTsModule(
  path.join(__dirname, '../lib/schedule/nowNext.ts'),
);

// Реальні дзвінки ДФКР: 09:00–10:20, 10:40–12:00, 12:30–13:50, 14:00–15:20.
const lesson = (n, time, subject, extra = {}) => ({
  id: n, lesson_number: n, time, subject_name: subject, room: `30${n}`,
  is_cancelled: false, is_relevant_this_week: true, ...extra,
});
const day = {
  date: '2026-12-21',
  lessons: [
    lesson(1, '09:00-10:20', 'Схемотехніка'),
    lesson(2, '10:40-12:00', 'Дискретна математика'),
    lesson(3, '12:30-13:50', 'Філософія'),
  ],
};
const at = (h, m, date = day.date) => ({ dateIso: date, minutes: h * 60 + m });

test('hidden for another day, no lessons, or after the last pair', () => {
  assert.equal(resolveNowNext(day, at(10, 0, '2026-12-22')), null);
  assert.equal(resolveNowNext({ date: day.date, lessons: [] }, at(10, 0)), null);
  assert.equal(resolveNowNext(day, at(13, 50)), null);
  assert.equal(resolveNowNext(day, null), null);
  // 02:00 — до першої пари 7 год, відлік ще не потрібен.
  assert.equal(resolveNowNext(day, at(2, 0)), null);
});

test('before the first pair shows the countdown and the first pair', () => {
  const state = resolveNowNext(day, at(8, 30));
  assert.equal(state.status, 'before');
  assert.equal(state.remaining, 30);
  assert.equal(state.next.subject, 'Схемотехніка');
  assert.equal(state.next.room, '301');
  assert.equal(state.lessonsLeft, 3);
  assert.equal(describeNowNext(state), 'До початку пар · 30 хв');
});

test('during a pair shows time left and what comes next', () => {
  const state = resolveNowNext(day, at(9, 40));
  assert.equal(state.status, 'live');
  assert.equal(state.remaining, 40);
  assert.equal(state.current.subject, 'Схемотехніка');
  assert.equal(state.next.subject, 'Дискретна математика');
  assert.equal(state.next.start, 10 * 60 + 40);
  assert.equal(state.fraction, 0.5);
  assert.equal(state.lessonsLeft, 2);
});

test('the last pair has no "next"', () => {
  const state = resolveNowNext(day, at(13, 0));
  assert.equal(state.status, 'live');
  assert.equal(state.next, null);
  assert.equal(state.lessonsLeft, 0);
});

test('break between pairs counts down to the next start', () => {
  const state = resolveNowNext(day, at(12, 10));
  assert.equal(state.status, 'break');
  assert.equal(state.remaining, 20);
  assert.equal(state.next.subject, 'Філософія');
  assert.ok(Math.abs(state.fraction - 1 / 3) < 1e-9);
  assert.equal(describeNowNext(state), 'Перерва · ще 20 хв');
});

test('cancelled pairs are skipped', () => {
  const withCancel = { ...day, lessons: [lesson(1, '09:00-10:20', 'A', { is_cancelled: true }), lesson(2, '10:40-12:00', 'B')] };
  const state = resolveNowNext(withCancel, at(9, 30));
  assert.equal(state.status, 'before');
  assert.equal(state.next.subject, 'B');
});

test('duration and clock formatting', () => {
  assert.equal(formatDuration(65), '1 год 5 хв');
  assert.equal(formatDuration(120), '2 год');
  assert.equal(formatDuration(7), '7 хв');
  assert.equal(formatClock(9 * 60), '09:00');
});
