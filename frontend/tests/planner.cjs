const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

const { dayProgress, getDaySlots, parseLessonMinutes } = loadTsModule("lib/schedule/dayHelpers.ts");
const { buildCalendar } = loadTsModule("lib/schedule/calendarExport.ts");
const { filterWeek, weekEntries } = loadTsModule("lib/schedule/planner.ts");

const student = { mode: "student" };
const lesson = {
  id: 1, lesson_number: 1, subject_name: "Комп’ютерні мережі", group_name: "КІ-23",
  teacher_name: "Коваль О. В.", teacher_id: 2, room: "206", time: "9:00–09:50",
};
const day = { date: "2026-12-08", lessons: [lesson] };

test("day timeline counts stream lessons once and skips cancelled or inactive slots", () => {
  const slots = getDaySlots({ lessons: [
    { ...lesson, lesson_number: 3, time: "11:00-11:50" },
    { ...lesson, lesson_number: 2, time: "10:00-10:50", is_cancelled: true },
    { ...lesson, lesson_number: 4, time: "12:00-12:50", is_relevant_this_week: false },
    lesson, { ...lesson, group_name: "КІ-24" },
  ] });
  assert.equal(slots.length, 2);
  assert.equal(slots[0].lessons.length, 2);
  assert.equal(dayProgress(slots, null), null);
  assert.equal(dayProgress(slots, 539).status, "before");
  assert.equal(dayProgress(slots, 540).remaining, 50);
  assert.equal(dayProgress(slots, 590).status, "break");
  assert.equal(dayProgress(slots, 590).remaining, 70);
  assert.equal(dayProgress(slots, 660).status, "live");
  assert.equal(dayProgress(slots, 710).status, "finished");
  assert.equal(dayProgress([], 600), null);
});

test("finder combines Ukrainian words, room and week filters in date order", () => {
  const changed = { ...lesson, is_replacement: true, event_type: "exam" };
  const entries = weekEntries([day, { date: "2026-12-07", lessons: [changed] }], student);
  assert.equal(filterWeek(entries, "комп'ютерні 206 КОВАЛЬ", "changes")[0].date, "2026-12-07");
  assert.equal(filterWeek(entries, "КІ-23", "events").length, 1);
  assert.equal(filterWeek(entries, "компютерні", "all").length, 2);
  assert.equal(filterWeek(entries, "фізика", "all").length, 0);
});

test("calendar exports Kyiv winter and summer times, stable IDs and optional alarms", () => {
  const days = [day, { ...day, date: "2026-06-08" }];
  const result = buildCalendar(days, student, 15);
  assert.equal(result.count, 2);
  assert.match(result.content, /DTSTART:20261208T070000Z\r\nDTEND:20261208T075000Z/);
  assert.match(result.content, /DTSTART:20260608T060000Z\r\nDTEND:20260608T065000Z/);
  assert.equal(result.content.match(/TRIGGER:-PT15M/g).length, 2);
  const single = buildCalendar([day], student, 0);
  assert.ok(result.content.includes(single.content.match(/UID:.+/)[0]));
  assert.doesNotMatch(single.content, /VALARM/);
});

test("calendar escapes text, folds Ukrainian safely and omits meeting links and private notes", () => {
  const subject = "Предмет, тест;\r\nEND:VEVENT " + "Мережі 💻".repeat(20);
  const record = { ...lesson, subject_name: subject, room: "206 https://meet.google.com/secret", note: "Приватна нотатка" };
  const { content } = buildCalendar([{ ...day, lessons: [record] }], student, 0);
  assert.ok(content.split("\r\n").every(line => Buffer.byteLength(line) <= 75));
  const unfolded = content.replace(/\r\n /g, "");
  assert.ok(unfolded.includes("Предмет\\, тест\\;\\nEND:VEVENT " + "Мережі 💻".repeat(20)));
  assert.doesNotMatch(unfolded, /secret|meet.google|Приватна/);
  assert.ok(content.endsWith("END:VCALENDAR\r\n"));
});

test("calendar respects selected subgroup and teacher, ignores malformed times and duplicates", () => {
  const dual = { ...lesson, second_teacher_id: 3, teacher_name: "Коваль О. В., Петренко А. І.",
    room: "206, 304", teacher_room: "206", second_teacher_room: "304" };
  for (const time of ["24:20-25:20", "9:60–10:00", "11:00-10:00", "10:00", "Невідомо"]) {
    assert.equal(parseLessonMinutes(time), null);
  }
  const days = [{ ...day, lessons: [
    dual, dual, { ...lesson, id: 2, is_cancelled: true }, { ...lesson, id: 3, is_relevant_this_week: false },
    { ...lesson, id: 4, time: "Невідомо" },
  ] }];
  const result = buildCalendar(days, { ...student, subgroup: 2 }, 0);
  assert.equal(result.count, 1);
  assert.equal(result.skipped, 1);
  assert.match(result.content, /Петренко/);
  assert.match(result.content, /ауд. 304/);
  assert.doesNotMatch(result.content, /Коваль|206/);
  const inferred = buildCalendar(days, { ...student, personalTeachers: ["Петренко"] }, 0);
  assert.match(inferred.content, /ауд. 304/);
  assert.doesNotMatch(inferred.content, /Коваль/);
  const teacher = buildCalendar(days, { mode: "teacher", currentTeacherId: 2 }, 0);
  assert.match(teacher.content, /ауд. 206/);
  assert.match(teacher.content, /Група КІ-23/);
});
