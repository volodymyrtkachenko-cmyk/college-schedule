"""Note writes join the same transaction/lock as schedule mutations."""
from datetime import timedelta
import time as _time
from fastapi import HTTPException
from sqlalchemy import select
from app.models import (Group, User, Schedule, ScheduleVersion, ScheduleOverride,
                        ImportedScheduleChange, SchedulePeriodSlot, LessonOccurrenceNote, LessonNoteRevision)
from app.models.lesson_notes import utcnow
from app.services.projection import build_projection
from app.models import Subject
from app.services.settings import settings_service
from app.services.week import get_week_type

_NOTES_CACHE: dict[tuple, tuple[float, object]] = {}
_NOTES_CACHE_TTL = 60.0
_NOTES_CACHE_MAX = 512


def invalidate_notes_cache(group_id: int | None = None) -> None:
    if group_id is None:
        _NOTES_CACHE.clear()
        return
    stale = [k for k in _NOTES_CACHE if group_id in k[2]]
    for k in stale:
        _NOTES_CACHE.pop(k, None)


def reject(code, message, status=409):
    raise HTTPException(status, detail={"code": code, "msg": message})


async def authorize_group(db, user, group_id):
    if user.role == "admin":
        return
    if user.role != "editor":
        reject("note_forbidden", "Недостатньо прав", 403)
    allowed = await db.scalar(select(Group.id).join(Group.managers).where(Group.id == group_id, User.id == user.id))
    if allowed is None:
        reject("note_group_forbidden", "Немає доступу до цієї групи", 403)


async def active_note(db, group_id, note_date, lesson_number):
    return await db.scalar(select(LessonOccurrenceNote).where(
        LessonOccurrenceNote.group_id == group_id,
        LessonOccurrenceNote.note_date == note_date,
        LessonOccurrenceNote.lesson_number == lesson_number,
        LessonOccurrenceNote.archived.is_(False),
    ).with_for_update())


async def occurrence(db, group_id, note_date, lesson_number):
    if note_date.isoweekday() > 5:
        reject("note_weekday_invalid", "Примітки доступні для навчальних днів", 422)
    
    # Use unified projection
    projection = await build_projection(db, target_date=note_date, group_id=group_id)
    
    matches = [
        item for item in projection 
        if item.group_id == group_id and item.date == note_date and item.lesson_number == lesson_number
    ]
    if len(matches) != 1:
        reject("note_occurrence_missing_or_ambiguous", "Заняття відсутнє або неоднозначне. Оновіть розклад.")
    item = matches[0]
    
    # For subject_name we need to fetch subject name since EffectiveLesson only has subject_id
    subject_name = await db.scalar(select(Subject.name).where(Subject.id == item.subject_id))
    setattr(item, "subject", type("Subj", (), {"name": subject_name}))
    
    return item


async def snapshot_revision(db, row, event, actor_id):
    await db.flush()
    actor = await db.get(User, actor_id) if actor_id is not None else None
    db.add(LessonNoteRevision(
        note_id=row.id, revision=row.revision, group_id=row.group_id,
        note_date=row.note_date, lesson_number=row.lesson_number, event=event,
        actor_id=actor_id, snapshot={
            "group_id": row.group_id, "note_date": row.note_date.isoformat(),
            "lesson_number": row.lesson_number, "subject_id": row.subject_id,
            "subject_name": row.subject_name, "note": row.note, "archived": row.archived,
            "actor_id": actor_id, "actor_name": actor.name if actor else None,
        },
    ))


async def archive_note(db, row, event, actor_id):
    row.archived = True
    row.revision += 1
    row.updated_by = actor_id
    row.updated_at = utcnow()
    invalidate_notes_cache(row.group_id)
    await snapshot_revision(db, row, event, actor_id)


import re

_AUTO_LINE_RE = re.compile(
    r"https?://(?:meet\.google\.com|(?:[a-z0-9-]+\.)*zoom\.us|teams\.microsoft\.com|teams\.live\.com)/[^\s<>\"')|]+",
    re.IGNORECASE,
)


async def delete_or_strip_user_note(db, row, actor_id):
    """Strip only manual note text when auto-synced [TASK] or meeting links remain; otherwise archive."""
    preserved_auto = [
        line.strip()
        for line in (row.note or "").split("\n")
        if line.strip() and (
            line.strip().startswith("[TASK]")
            or _AUTO_LINE_RE.search(line)
        )
    ]
    if preserved_auto:
        row.note = "\n".join(preserved_auto)[:10000]
        row.revision += 1
        row.updated_by = actor_id
        row.updated_at = utcnow()
        invalidate_notes_cache(row.group_id)
        await snapshot_revision(db, row, "deleted", actor_id)
    else:
        await archive_note(db, row, "deleted", actor_id)


async def write_note(db, user, group_id, note_date, lesson_number, payload):
    await authorize_group(db, user, group_id)
    item = await occurrence(db, group_id, note_date, lesson_number)
    if item.subject_id != payload.subject_id:
        reject("note_subject_changed", "Предмет змінився. Оновіть розклад перед збереженням.")
    current = await active_note(db, group_id, note_date, lesson_number)
    matching = current is not None and current.subject_id == item.subject_id
    revision = current.revision if matching else 0
    if payload.expected_revision != revision:
        reject("note_revision_changed", "Примітку вже змінили. Ваш текст не втрачено; оновіть розклад.")
    if current and not matching:
        await archive_note(db, current, "subject_changed", user.id)
        await db.flush()
        current = None
    if current is None:
        current = LessonOccurrenceNote(
            group_id=group_id, note_date=note_date, lesson_number=lesson_number,
            subject_id=item.subject_id, subject_name=item.subject.name,
            note=payload.note, revision=1, archived=False,
            origin_kind='imported' if item.source_kind == 'import' else 'period' if item.source_kind == 'practice' else 'schedule',
            origin_id=item.source_ref_id or 0, created_by=user.id, updated_by=user.id,
        )
        db.add(current)
        event = "created"
    else:
        # Зберігаємо існуючі авто-посилання Classroom та [TASK], якщо редактор редагував лише текстову примітку
        preserved_auto = [
            line.strip()
            for line in current.note.split("\n")
            if line.strip() and (
                line.strip().startswith("[TASK]")
                or (_AUTO_LINE_RE.search(line) and not _AUTO_LINE_RE.search(payload.note))
            )
        ]
        combined_note = "\n".join(preserved_auto + [payload.note.strip()]).strip()
        current.note = combined_note[:10000]
        current.revision += 1
        current.updated_by = user.id
        current.updated_at = utcnow()
        event = "updated"
    await snapshot_revision(db, current, event, user.id)
    invalidate_notes_cache(group_id)
    return current


async def attach_notes(db, target_date, items):
    if not items:
        return items
    groups_tuple = tuple(sorted({item.group_id for item in items if item.group_id}))
    if not groups_tuple:
        return items
    can_use_cache = not db.new and not db.dirty and not db.deleted
    from app.services import cache_rev
    rev_sig = (cache_rev.global_rev, tuple(cache_rev.group_rev.get(g, 0) for g in groups_tuple))
    ordinary = tuple(sorted(item.id for item in items if item.id > 0 and not item.is_replacement))
    cache_key = ("day", target_date, groups_tuple, rev_sig, ordinary)
    now_mono = _time.monotonic()

    cached_val = _NOTES_CACHE.get(cache_key) if can_use_cache else None
    if cached_val is not None and (now_mono - cached_val[0]) < _NOTES_CACHE_TTL:
        indexed, changed = cached_val[1]
    else:
        rows = (await db.scalars(select(LessonOccurrenceNote).where(
            LessonOccurrenceNote.note_date == target_date,
            LessonOccurrenceNote.group_id.in_(groups_tuple),
            LessonOccurrenceNote.archived.is_(False),
        ))).all()
        indexed = {
            (row.group_id, row.lesson_number, row.subject_id): (row.note, row.id, row.revision)
            for row in rows
        }
        # Never expose the old subject's text when an unapplied legacy override changes it.
        overrides = (await db.scalars(select(ScheduleOverride).where(
            ScheduleOverride.date == target_date, ScheduleOverride.schedule_id.in_(ordinary),
            ScheduleOverride.subject_id.is_not(None),
        ))).all() if ordinary else []
        changed = {o.schedule_id: o.subject_id for o in overrides}
        if can_use_cache:
            if len(_NOTES_CACHE) >= _NOTES_CACHE_MAX:
                oldest_k = min(_NOTES_CACHE, key=lambda k: _NOTES_CACHE[k][0])
                _NOTES_CACHE.pop(oldest_k, None)
            _NOTES_CACHE[cache_key] = (now_mono, (indexed, changed))

    for item in items:
        row_data = indexed.get((item.group_id, item.lesson_number, item.subject_id))
        if row_data and changed.get(item.id, item.subject_id) == item.subject_id:
            item.note, item.note_id, item.note_revision = row_data
            item.note_date = target_date
    return items


async def attach_week_notes(db, days_items: list[tuple]):
    """Attach occurrence notes for multiple (target_date, items) pairs in a single query."""
    all_dates = tuple(sorted({d for d, items in days_items if items}))
    all_groups = tuple(sorted({item.group_id for _, items in days_items for item in items if item.group_id}))
    if not all_dates or not all_groups:
        return

    can_use_cache = not db.new and not db.dirty and not db.deleted
    from app.services import cache_rev
    rev_sig = (cache_rev.global_rev, tuple(cache_rev.group_rev.get(g, 0) for g in all_groups))
    cache_key = ("week", all_dates, all_groups, rev_sig)
    now_mono = _time.monotonic()

    cached_val = _NOTES_CACHE.get(cache_key) if can_use_cache else None
    if cached_val is not None and (now_mono - cached_val[0]) < _NOTES_CACHE_TTL:
        indexed = cached_val[1]
    else:
        rows = (
            await db.scalars(
                select(LessonOccurrenceNote).where(
                    LessonOccurrenceNote.note_date.in_(all_dates),
                    LessonOccurrenceNote.group_id.in_(all_groups),
                    LessonOccurrenceNote.archived.is_(False),
                )
            )
        ).all()
        indexed = {
            (r.note_date, r.group_id, r.lesson_number, r.subject_id): (r.note, r.id, r.revision)
            for r in rows
        }
        if can_use_cache:
            if len(_NOTES_CACHE) >= _NOTES_CACHE_MAX:
                oldest_k = min(_NOTES_CACHE, key=lambda k: _NOTES_CACHE[k][0])
                _NOTES_CACHE.pop(oldest_k, None)
            _NOTES_CACHE[cache_key] = (now_mono, indexed)

    for target_date, items in days_items:
        for item in items:
            row_data = indexed.get((target_date, item.group_id, item.lesson_number, item.subject_id))
            if row_data:
                item.note, item.note_id, item.note_revision = row_data
                item.note_date = target_date


async def reconcile_template_notes(db, item, *, group_id, subject_id, day, lesson_number, week_type, actor_id):
    """Current PATCH edits a recurring template; move its dated notes within each week.

    Date-only moves and publish mapping remain a separate reviewed 2B step.
    """
    geometry_changed = (group_id, day, lesson_number) != (item.group_id, item.day_of_week, item.lesson_number)
    if not geometry_changed and subject_id == item.subject_id and week_type == item.week_type:
        return
    from app.services.import_slot_safety import version_for_date, coverage
    candidates = (await db.scalars(select(LessonOccurrenceNote).where(
        LessonOccurrenceNote.group_id == item.group_id,
        LessonOccurrenceNote.lesson_number == item.lesson_number,
        LessonOccurrenceNote.subject_id == item.subject_id,
        LessonOccurrenceNote.origin_kind == "schedule",
        LessonOccurrenceNote.archived.is_(False),
    ).with_for_update())).all()
    start = await settings_service.get_semester_start(db)
    for row in candidates:
        if row.note_date.isoweekday() != item.day_of_week:
            continue
        if await version_for_date(db, row.note_date) != item.version_id:
            continue
        week = get_week_type(row.note_date, start)
        if week not in coverage(item.week_type):
            continue
        if subject_id != item.subject_id:
            await archive_note(db, row, "subject_changed", actor_id)
        elif week not in coverage(week_type):
            await archive_note(db, row, "week_changed", actor_id)
        elif geometry_changed:
            destination = row.note_date + timedelta(days=day-item.day_of_week)
            if await version_for_date(db, destination) != item.version_id:
                reject("note_move_outside_version", "Нова дата виходить за межі версії розкладу. Перенесення не виконано.")
            occupied = await active_note(db, group_id, destination, lesson_number)
            if occupied and occupied.id != row.id:
                reject("note_destination_occupied", "У цільовій парі вже є примітка. Перенесення не виконано.")
            row.group_id, row.note_date, row.lesson_number = group_id, destination, lesson_number
            row.revision += 1
            row.updated_by, row.updated_at = actor_id, utcnow()
            invalidate_notes_cache(item.group_id)
            invalidate_notes_cache(group_id)
            await snapshot_revision(db, row, "moved", actor_id)


async def archive_template_notes(db, item, actor_id):
    from app.services.import_slot_safety import version_for_date, coverage
    rows = (await db.scalars(select(LessonOccurrenceNote).where(
        LessonOccurrenceNote.group_id == item.group_id,
        LessonOccurrenceNote.lesson_number == item.lesson_number,
        LessonOccurrenceNote.subject_id == item.subject_id,
        LessonOccurrenceNote.origin_kind == "schedule",
        LessonOccurrenceNote.archived.is_(False),
    ).with_for_update())).all()
    start = await settings_service.get_semester_start(db)
    for row in rows:
        if (row.note_date.isoweekday() == item.day_of_week
                and await version_for_date(db, row.note_date) == item.version_id
                and get_week_type(row.note_date, start) in coverage(item.week_type)):
            await archive_note(db, row, "lesson_deleted", actor_id)
