const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

const {
  readPlan, pendingDeadlines, roomNames, roomAvailability, compareDay, weekConflicts, gradeTrend,
} = loadTsModule("lib/schedule/study.ts");

// Bring arrays created by the TypeScript VM into this test realm.
const same = (actual, expected) => assert.deepEqual(structuredClone(actual), expected);

const date = "2026-12-08";
const first = { id: 15, group_id: 1, teacher_id: 8, lesson_number: 1, time: "09:00–09:50", room: "101" };
const second = { id: 16, group_id: 2, group_name: "КІ-22", second_teacher_id: 8,
  lesson_number: 2, time: "09:40–10:20", room_override: "101/202" };
const day = { date, lessons: [first], is_shortened_day: true };

test("local plan survives corrupted or partial browser storage", () => {
  const item = { id: "1", text: "Звіт", note: "Таблиця", date, done: false };
  same(readPlan(JSON.stringify([null, { ...item, date: "2026-02-30" }, item])), [item]);
  same(readPlan(null), []);
  same(readPlan("["), []);
});

test("deadlines keep only dated, pending work in chronological order", () => {
  const task = { dueDateIso: date, state: "CREATED", deadline: {} };
  const tasks = [task, { ...task, dueDateIso: "2026-12-04" }, { ...task, dueDateIso: null },
    ...["TURNED_IN", "RETURNED", "MANUAL_DONE", "UNKNOWN"].map(state => ({ ...task, state }))];
  same(pendingDeadlines(tasks).map(t => t.date), ["2026-12-04", date]);
});

test("rooms normalize numeric tokens, subgroups, overrides and unrelated links", () => {
  same(roomNames({ ...second, room: "108" }), ["101", "202"]);
  same(roomNames({ teacher_room: "Аудиторія 112б", second_teacher_room: "каб. 203" }), ["112Б", "203"]);
  same(roomNames({ room: "онлайн, https://example.org/112, ауд. 44" }), ["44"]);
});

test("room estimates exclude occupied rooms on overlapping slots and report missing rooms", () => {
  const busy = { date, lessons: [first, second, { ...first, room: null }, { ...first, room: null, is_online: true },
    { ...first, room: "211", is_cancelled: true }] };
  const other = { lessons: [{ ...first, room: "211/109" }] };
  same(roomAvailability([busy, other], busy, 1),
    { free: ["109", "211"], unknown: 1, time: first.time });
  assert.equal(roomAvailability([busy], { date, lessons: [] }, 1), null);
});

test("comparison uses actual intervals and short bells for gaps, ignoring cancellations", () => {
  const slots = compareDay(day, { date, lessons: [second, { ...first, is_cancelled: true }] });
  same(slots[0].right, [second]);
  assert.equal(slots[2].time, "11:00–11:50");
  same(slots.filter(s => !s.left.length && !s.right.length).map(s => s.number), [3, 4]);
  same(compareDay(day, { date, lessons: [{ ...second, time: "09:50–10:20" }] })[0].right, []);
});

test("admin review finds overlaps for both teachers and rooms but respects streams", () => {
  const check = (a, b) => weekConflicts([{ date, lessons: [a] }], [{ date, lessons: [a, b] }]);
  same(check(first, second)[0].issues,
    ["Викладач має пару в групі КІ-22", "Ауд. 101 також у групи КІ-22"]);
  assert.equal(check(first, { ...second, group_id: 1 })[0].issues.length, 3);
  same(check({ ...first, stream_id: 5 }, { ...second, stream_id: 5 }), []);
  same(check(first, { ...second, is_cancelled: true }), []);
  same(check(first, { ...second, is_relevant_this_week: false }), []);
});

test("grade trend groups Sunday with the preceding Monday and skips undated work", () => {
  const trend = gradeTrend([{ date: "2026-12-14", grade5: 4 }, { date, grade5: 5 },
    { publishedAt: "2026-12-13T12:00:00Z", grade5: 3 }, { grade5: 5 }]);
  same(trend, [
    { date: "2026-12-07", count: 2, average: 4 },
    { date: "2026-12-14", count: 1, average: 4 },
  ]);
});

test("admin quick search keeps each role within its navigation", () => {
  const { adminNavigation } = loadTsModule("lib/admin/navigation.ts");
  const links = (role, query = "") => adminNavigation(role, query).flatMap(section => section.links.map(item => item.id));
  same(links("viewer"), ["schedule"]);
  same(links("editor"), ["schedule", "groups"]);
  same(links("editor", "імпорт"), []);
  same(links("admin", "СЕСІ"), ["periods"]);
  same(links("admin", "авто викладач"), ["constraints"]);
  same(links("admin", "відновити"), ["history"]);
  same(links("admin", "сервер"), ["system"]);
  assert.equal(new Set(links("admin")).size, 15);
});

test("custom room window uses exact bounds and treats missing times conservatively", () => {
  const times = {...day, lessons: [first, second, {...second, time:"", room_override:"302"}]};
  same(roomAvailability([times], times, 1, "09:50-10:20").free, []);
  same(roomAvailability([times], times, 1, "10:20-10:30").free, ["101","202"]);
  assert.equal(roomAvailability([times], times, 1, "09:50-09:50"), null);
});
