const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts-module.cjs");

const monday = "2026-12-07";
const schedule = (lessons) => Array.from({ length: 5 }, (_, i) => ({
  date: "2026-12-" + String(7 + i).padStart(2, "0"),
  lessons: i === 0 ? lessons : [],
}));
const first = {
  group_id: 3, group_name: "КІ-23", teacher_name: "Коваль",
  lesson_number: 1, subject_name: "Математика", time: "09:00-10:20", room: "101", week_type: "both",
};
const other = { ...first, subject_name: "Фізика", lesson_number: 2, time: "10:40-12:00" };
const key = "student:3:" + monday;
const history = loadTsModule("lib/schedule/weekChanges.ts");
const week = lessons => history.snapshotForWeek(key, monday, schedule(lessons));
const compare = (before, after) => history.compareWeeks(week(before), week(after));

test("a swap on the same day yields two moves, even when room and times also changed", () => {
  const result = compare([first, other], [
    { ...other, lesson_number: 1, time: first.time, room: "302" },
    { ...first, lesson_number: 2, time: other.time },
  ]);
  assert.deepEqual(Array.from(result, c => c.kind), ["Перенесено", "Перенесено"]);
  assert.match(result[0].details.join(" "), /101 → 302/);
  assert.doesNotMatch(JSON.stringify(result), /Заміна/);
});

test("teacher streams preserve parallel groups, detecting changes to just one of them", () => {
  const parallel = { ...first, group_name: "ІПЗ-24", group_id: 2 };
  const changed = { ...parallel, teacher_name: "Левченко", is_replacement: true, time: "09:00–09:50" };
  const changes = compare([first, parallel], [changed, first]);
  assert.equal(changes.length, 1);
  assert.equal(history.changeForLesson(changes, monday, first), undefined);
  assert.equal(history.changeForLesson(changes, monday, changed).kind, "Змінено");
  assert.match(changes[0].details.join(", "), /Коваль → Левченко.*09:50.*Заміна/);
});

test("added, removed, cancelled and restored lessons are distinct", () => {
  assert.equal(compare([first], [first, other])[0].kind, "Додано");
  assert.equal(compare([first, other], [first])[0].kind, "Прибрано");
  const cancelled = { ...first, is_cancelled: true };
  assert.equal(compare([first], [cancelled])[0].kind, "Скасовано");
  assert.equal(compare([cancelled], [first])[0].kind, "Відновлено");
  assert.equal(compare([{ ...first, id: 9 }], [{ ...first, id: 20, time: "09:00 – 10:20" }]).length, 0);
});

test("only complete real weeks can be compared, and only for the same owner", () => {
  const days = schedule([first]);
  assert.equal(history.snapshotForWeek(key, monday, days.slice(0, 4)), null);
  assert.equal(history.snapshotForWeek(key, "2026-12-14", days), null);
  days[2].estimatedFrom = monday;
  assert.equal(history.snapshotForWeek(key, monday, days), null);
  assert.equal(history.compareWeeks(week([first]), { ...week([]), key: "teacher:3:" + monday }).length, 0);
});

test("review history stores no notes, links, authentication or classroom content", () => {
  const linked = { ...first, room: "ауд. 101 / https://meet.google.com/private",
    note: "private note", teacher_room: "private", teacher: "private", is_online: true };
  assert.doesNotMatch(JSON.stringify(week([linked])), /private|https|google/);
  assert.equal(compare([linked], [{ ...first, has_protected_link: true }]).length, 0);
});

test("review history keeps only the last twelve weeks, replaces a key and handles unreadable storage", () => {
  const data = new Map([["other", "keep"]]);
  const store = loadTsModule("lib/schedule/weekChanges.ts", { window: { localStorage: {
    getItem: k => data.get(k), setItem: (k,v) => data.set(k, v),
  } } });
  for (let i = 1; i <= 14; i++) store.markReviewed({ ...week([first]), key: String(i) });
  store.markReviewed({ ...week([other]), key: "12" });
  assert.equal(store.reviewedWeeks().length, 12);
  assert.equal(store.reviewedWeeks()[0].rows[0].subject, "Фізика");
  assert.equal(data.get("other"), "keep");
  assert.equal(history.markReviewed(week([first])), false);
  assert.equal(history.reviewedWeeks().length, 0);
});

test("favorites use separate group and teacher ids and discard malformed and duplicate entries", () => {
  const { parseFavorites, toggleFavorite, isFavorite } = loadTsModule("lib/schedule/favorites.ts");
  const items = parseFavorites('[{"mode":"student","id":5},{"mode":"student","id":5},{"mode":"x","id":2},null,{"mode":"teacher","id":-1}]');
  assert.equal(items.length, 1);
  const both = toggleFavorite(items, "teacher", 5);
  assert.equal(both.length, 2);
  assert.equal(isFavorite(toggleFavorite(both, "student", 5), "teacher", 5), true);
  assert.equal(parseFavorites("bad json").length, 0);
});

test("the editor uses the clicked template day and pair, while a dated replacement keeps its calendar day", () => {
  const { initialLessonDraft } = loadTsModule("lib/admin/lessonEditor.ts");
  const template = initialLessonDraft(undefined, "", "student", 5, null, "numerator", 4, 3);
  assert.equal(template.lesson_number, 3);
  assert.equal(template.day_of_week, 4);
  assert.equal(template.is_replacement, false);
  const dated = initialLessonDraft({ ...first, day_of_week: 3 }, monday, "student", 3, null, "denominator");
  assert.equal(dated.day_of_week, 1);
  assert.equal(dated.is_replacement, true);
  assert.equal(dated.week_type, "denominator");
});

test("conflicts use individual room tokens and skip self, cancellations and nonoverlapping weeks", () => {
  const { occupiedRooms, roomConflict } = loadTsModule("lib/admin/lessonEditor.ts");
  const edited = { ...first, id: 2 };
  const rooms = occupiedRooms(schedule([edited, { ...first, id: 5, room: "201 / 202" },
    { ...first, id: 6, room: "203", is_cancelled: true }, { ...first, id: 7, room: "204", week_type: "numerator" },
    { ...other, room: "205" }]), 1, 1, "denominator", edited);
  assert.equal(roomConflict(rooms, "101 / 203 / 204 / 205"), "");
  assert.equal(roomConflict(rooms, "ауд. 202 / 304"), first.group_name);
  const nextWeek = [{ ...schedule([first])[0], date: "2026-12-14" }];
  assert.equal(occupiedRooms(nextWeek, 1, 1, "both", undefined, monday).size, 0);
});

test("local archive keeps five reviews per week, isolates groups and ignores duplicates", () => {
  const data = new Map();
  const store = loadTsModule("lib/schedule/weekChanges.ts", {window: {localStorage: {
    getItem: k => data.get(k), setItem: (k,v) => data.set(k,v)
  }}});
  for (let i=0;i<8;i++) store.markReviewed(week([{...first, room:String(101+i)}]));
  store.markReviewed(week([{...first,room:"108"}]));
  assert.equal(store.reviewLog("student:3").length, 5);
  assert.equal(store.reviewLog("student:3")[0].changes[0].row.room, "108");
  assert.equal(store.reviewLog("teacher:3").length, 0);
});

test("visibility hides an occurrence only, leaving replacements, moved lessons and the source intact", () => {
  const {visibleDay,visibilityId,hiddenIds} = loadTsModule("lib/schedule/visibility.ts");
  const original = schedule([first,other])[0];
  const id = visibilityId(monday,first);
  const ids = hiddenIds(JSON.stringify([id,null]));
  assert.equal(ids.size,1);
  assert.equal(visibleDay(original,ids).lessons.length,1);
  assert.equal(original.lessons.length,2);
  assert.equal(visibleDay({...original,date:"2026-12-08"},ids).lessons.length,2);
  for(const changes of [{is_replacement:true},{is_cancelled:true},{time:"12:00-13:00"},{teacher_id:99}]){
    assert.equal(visibleDay({...original,lessons:[{...first,...changes}]},ids).lessons.length,1);
  }
  assert.equal(visibleDay(original,hiddenIds("{")),original);
});

test("workload includes zero weeks, partial weeks and no weekends across calendar years", () => {
  const {loadSummary} = loadTsModule("lib/schedule/loadSummary.ts");
  const result = loadSummary({"2026-12-25":6,"2026-12-26":8,"2027-01-04":2,"2027-01-07":2},"2026-12-25","2027-01-05");
  assert.equal(result.days,2);
  assert.deepEqual(Array.from(result.weekdays),[2,0,0,0,6]);
  assert.deepEqual(Array.from(result.weeks,x=>x.hours),[6,0,2]);
});
