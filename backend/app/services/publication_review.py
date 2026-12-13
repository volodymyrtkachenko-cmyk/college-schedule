"""Project draft assignments without changing the stored timetable."""
from collections import defaultdict
from datetime import date
from hashlib import sha256
import json
import re

from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.core.time import today_local
from app.models import (Group, Teacher, Subject, Schedule, ScheduleSlot,
                        ScheduleOverride, ImportedScheduleChange)
from app.services.import_slot_safety import coverage, version_for_date
from app.services.settings import settings_service
from app.services.week import get_week_type


def import_rows(data, mode):
    substitutions = [
        s for s in data.get("substitutions", [])
        if not s.get("is_equal_to_base") and (mode != "explicit_only" or
            s.get("is_explicit_substitution") or s.get("is_substitution"))
    ]
    return substitutions, data.get("cancelled", []) if mode == "all" else []


def assignment(item):
    return dict(subject_id=item.subject_id, teacher_id=item.teacher_id,
                second_teacher_id=item.second_teacher_id, stream_id=getattr(item, "stream_id", None),
                room=getattr(item, "room_override", None) or getattr(item, "room", None))


def rooms(row, defaults):
    values = [row.get("room")] if row.get("room") else [
        defaults.get(row.get(field)) for field in ("teacher_id", "second_teacher_id")]
    return sorted({token.upper() for value in values for token in
                   re.split(r"[,/;\s]+", value or "") if re.fullmatch(
                       r"[а-яіїєa-z]?-?\d{1,4}(?:[-.]?[а-яіїєa-z0-9])?", token, re.I)})


def resources(key, row, defaults):
    when, number, _ = key
    for teacher in {row.get("teacher_id"), row.get("second_teacher_id")} - {None, 0}:
        yield when, number, "teacher", teacher
    for room in rooms(row, defaults):
        yield when, number, "room", room


def collisions(after, touched, defaults):
    busy = defaultdict(list)
    for key, row in after.items():
        for resource in resources(key, row, defaults):
            busy[resource].append(key)
    issues = set()
    for key in touched:
        row = after.get(key)
        if not row:
            continue
        for resource in resources(key, row, defaults):
            for other in busy[resource]:
                if other == key or (row.get("stream_id") and row["stream_id"] == after[other].get("stream_id")):
                    continue
                issues.add((*resource, *sorted((key[2], other[2]))))
    return sorted(issues)


def describe_when(when):
    if isinstance(when, date):
        return when.strftime("%d.%m.%Y")
    day, week = when
    return ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Нд"][day-1] + (
        " · чисельник" if week == "numerator" else " · знаменник")


async def review(db, draft, target=None, mode="all"):
    data = draft.data or {}
    imported = draft.draft_type == "import"
    if imported and "base_version_id" in data:
        target = data["base_version_id"]
    elif target is None:
        target = await version_for_date(db, today_local())
    base = (await db.scalars(select(Schedule).where(
        Schedule.version_id == target, Schedule.is_active.is_(True)))).all()
    before, after = {}, {}
    touched = set()
    protected = set()
    if imported:
        subs, cancelled = import_rows(data, mode)
        incoming = subs + cancelled
        scope = data.get("import_scope") or {}
        days = {date.fromisoformat(d) for d in scope.get("dates", []) if d}
        groups = set(map(int, scope.get("group_ids", [])))
        groups = groups or {r["group_id"] for r in incoming}
        incoming_days = {date.fromisoformat(r["date"]) for r in incoming}
        retired_days = days or incoming_days
        days = days | incoming_days
        start = await settings_service.get_semester_start(db)
        for day in days:
            week = get_week_type(day, start)
            for row in base:
                if row.day_of_week == day.isoweekday() and row.week_type in (week, "both"):
                    before[day, row.lesson_number, row.group_id] = assignment(row)
        after = before.copy()
        existing = (await db.scalars(select(ImportedScheduleChange).where(
            ImportedScheduleChange.is_published.is_(True), ImportedScheduleChange.date.in_(days)
        ).order_by(ImportedScheduleChange.version))).all()
        overrides = (await db.scalars(select(ScheduleOverride).where(ScheduleOverride.date.in_(days)))).all()
        for row in [*existing, *overrides]:
            key = row.date, row.lesson_number, row.group_id
            manual = isinstance(row, ScheduleOverride) or row.manually_edited
            if manual:
                protected.add(key)
            removed = row.cancelled if isinstance(row, ScheduleOverride) else row.kind == "cancelled"
            retire = (not manual and row.group_id in groups and row.date in retired_days
                      and (bool(incoming) or mode == "all"))
            for mapping in ([before] if retire else [before, after]):
                if removed:
                    mapping.pop(key, None)
                else:
                    mapping[key] = assignment(row)
            if retire:
                touched.add(key)
        for entries, remove in ((subs, False), (cancelled, True)):
            for row in entries:
                key = date.fromisoformat(row["date"]), row["lesson_number"], row["group_id"]
                if key in protected:
                    continue
                touched.add(key)
                if remove:
                    after.pop(key, None)
                else:
                    after[key] = {k: row.get(k) for k in ("teacher_id", "second_teacher_id", "subject_id", "room", "stream_id")}
    else:
        slots = (await db.scalars(select(ScheduleSlot).where(ScheduleSlot.draft_id == draft.id)
                                  .options(selectinload(ScheduleSlot.curriculum)))).all()
        groups = {s.curriculum.group_id for s in slots}
        for row in base:
            for week in coverage(row.week_type):
                key = (row.day_of_week, week), row.lesson_number, row.group_id
                before[key] = assignment(row)
                if row.group_id in groups:
                    touched.add(key)
                else:
                    after[key] = before[key]
        for slot in slots:
            c = slot.curriculum
            for week in coverage(slot.week_type):
                key = (slot.day_of_week, week), slot.lesson_number, c.group_id
                touched.add(key)
                after[key] = {**assignment(c), "room": slot.room_override,
                              "stream_id": c.stream_id if c.is_stream else None}

    names = dict((await db.execute(select(Group.id, Group.name))).all())
    subjects = dict((await db.execute(select(Subject.id, Subject.name))).all())
    teachers = (await db.execute(select(Teacher.id, Teacher.name, Teacher.room))).all()
    defaults = {i: room for i, _, room in teachers}
    staff = {i: name for i, name, _ in teachers}

    def label(row):
        if not row:
            return "—"
        return " · ".join(filter(None, [subjects.get(row.get("subject_id")), staff.get(row.get("teacher_id")),
            staff.get(row.get("second_teacher_id")), " / ".join(rooms(row, defaults))])) or "Заняття"

    changes = []
    changed = set()
    for key in sorted(touched, key=str):
        when, number, group = key
        if key in protected or before.get(key) == after.get(key):
            continue
        changed.add(key)
        changes.append({"slot": f"{describe_when(when)} · №{number} · {names.get(group, group)}",
                        "before": label(before.get(key)), "after": label(after.get(key))})
    warnings = []
    for when, number, kind, item, a, b in collisions(after, changed, defaults):
        what = f"Викладач {staff.get(item, item)}" if kind == "teacher" else f"Аудиторія {item}"
        warnings.append(f"{describe_when(when)} · №{number} · {what} · групи {names.get(a, a)} і {names.get(b, b)}")
    summary = {"changes": changes, "warnings": warnings, "version": target, "mode": mode,
               "draft": draft.id, "revision": draft.revision}
    summary["fingerprint"] = sha256(json.dumps(summary, sort_keys=True).encode()).hexdigest()
    return summary
