from app.services.terms import get_active_term
from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload, load_only

from app.models import (
    Curriculum,
    Group,
    Schedule,
    ScheduleOverride,
    SchedulePeriod,
    SchedulePeriodSlot,
    ImportedScheduleChange,
    Teacher, Subject,
)
from app.models.lesson_notes import LessonOccurrenceNote
from app.services.settings import settings_service
from app.services.week import get_week_type


async def group_statistics(
    db: AsyncSession,
    group: Group,
    semester_start: date,
    through_date: date,
) -> dict:
    active_term = await get_active_term(db)
    group_curr_filters = [Curriculum.group_id == group.id]
    if active_term:
        group_curr_filters.append(Curriculum.term_id == active_term.id)
    curricula = (await db.execute(
        select(Curriculum.subject_id, Subject.name, func.sum(Curriculum.total_hours))
        .join(Subject, Curriculum.subject_id == Subject.id).where(*group_curr_filters)
        .group_by(Curriculum.subject_id, Subject.name)
    )).all()
    scheduled, total_hours, _, weekly_hours, daily_hours = await _scheduled_hours(
        db, semester_start, through_date, group_id=group.id
    )

    notes_rows = (
        await db.execute(
            select(LessonOccurrenceNote.subject_id, func.count(LessonOccurrenceNote.id))
            .where(
                LessonOccurrenceNote.group_id == group.id,
                LessonOccurrenceNote.archived.is_(False),
                LessonOccurrenceNote.note_date >= semester_start,
                LessonOccurrenceNote.note_date <= through_date,
            )
            .group_by(LessonOccurrenceNote.subject_id)
        )
    ).all()
    notes_by_subject = {subj_id: cnt for subj_id, cnt in notes_rows}

    planned_by_subject = {sid: hours for sid, _, hours in curricula}
    names = {sid: name for sid, name, _ in curricula}

    subject_ids = set(planned_by_subject) | set(scheduled)
    entries = [
        {
            "id": subject_id,
            "name": names[subject_id] if subject_id in names else scheduled[subject_id]["name"],
            "completed_hours": scheduled.get(subject_id, {}).get("hours", 0),
            "planned_hours": planned_by_subject.get(subject_id, 0),
            "progress_percent": (
                scheduled.get(subject_id, {}).get("hours", 0) * 100 / planned_by_subject[subject_id]
                if planned_by_subject.get(subject_id, 0) > 0
                else None
            ),
            "notes_count": notes_by_subject.get(subject_id, 0),
            "cancelled_count": scheduled.get(subject_id, {}).get("cancelled_count", 0),
            "replaced_count": scheduled.get(subject_id, {}).get("replaced_count", 0),
        }
        for subject_id in subject_ids
    ]
    entries.sort(key=lambda item: item["name"].casefold())

    return {
        "mode": "student",
        "semester_start": semester_start,
        "through_date": through_date,
        "total_hours": total_hours,
        "planned_hours": sum(planned_by_subject.values()),
        "weekly_hours": weekly_hours,
        "daily_hours": daily_hours,
        "entries": entries,
    }


async def teacher_statistics(
    db: AsyncSession,
    teacher: Teacher,
    semester_start: date,
    through_date: date,
) -> dict:
    scheduled, total_hours, teacher_subjects, weekly_hours, daily_hours = await _scheduled_hours(
        db, semester_start, through_date, teacher_id=teacher.id
    )
    entries = [
        {
            "id": group_id,
            "name": item["name"],
            "completed_hours": item["hours"],
        }
        for group_id, item in scheduled.items()
    ]
    entries.sort(key=lambda item: item["name"].casefold())

    groups = [
        {
            "id": group_id,
            "name": item["name"],
            "completed_hours": item["hours"],
            "lessons_count": item["hours"] // 2,
            "subject_names": sorted(list(item.get("subject_names", []))),
        }
        for group_id, item in scheduled.items()
    ]
    groups.sort(key=lambda item: item["name"].casefold())

    active_term = await get_active_term(db)
    teacher_curr_filters = [or_(Curriculum.teacher_id == teacher.id, Curriculum.second_teacher_id == teacher.id)]
    if active_term:
        teacher_curr_filters.append(Curriculum.term_id == active_term.id)
    planned_by_subject = dict((await db.execute(
        select(Curriculum.subject_id, func.sum(Curriculum.total_hours))
        .where(*teacher_curr_filters).group_by(Curriculum.subject_id)
    )).all())
    planned_hours_val = sum(planned_by_subject.values())
    planned_hours = planned_hours_val if planned_hours_val > 0 else None

    subjects_list = [
        {
            "id": s_id,
            "name": s_data["name"],
            "completed_hours": s_data["hours"],
            "lessons_count": s_data["hours"] // 2,
            "planned_hours": planned_by_subject.get(s_id) or None,
            "cancelled_count": s_data.get("cancelled_count", 0),
            "replaced_count": s_data.get("replaced_count", 0),
            "groups": sorted(list(s_data["groups"])),
        }
        for s_id, s_data in teacher_subjects.items()
    ]
    subjects_list.sort(key=lambda item: item["completed_hours"], reverse=True)

    return {
        "mode": "teacher",
        "semester_start": semester_start,
        "through_date": through_date,
        "total_hours": total_hours,
        "planned_hours": planned_hours,
        "weekly_hours": weekly_hours,
        "daily_hours": daily_hours,
        "entries": entries,
        "groups": groups,
        "subjects": subjects_list,
    }


async def _scheduled_hours(
    db: AsyncSession,
    semester_start: date,
    through_date: date,
    *,
    group_id: int | None = None,
    teacher_id: int | None = None,
) -> tuple[dict[int, dict], int, dict[int, dict], int | None, dict[str, int]]:
    if group_id is not None:
        schedule_filter = Schedule.group_id == group_id
    else:
        schedule_filter = or_(
            Schedule.teacher_id == teacher_id,
            Schedule.second_teacher_id == teacher_id,
        )

    schedules = (
        await db.scalars(
            select(Schedule)
            .where(Schedule.is_active.is_(True), schedule_filter)
            .options(joinedload(Schedule.group).load_only(Group.name), joinedload(Schedule.subject).load_only(Subject.name))
        )
    ).unique().all()
    periods = (
        await db.scalars(
            select(SchedulePeriod)
            .where(
                SchedulePeriod.start_date <= through_date,
                SchedulePeriod.end_date >= semester_start,
            )
            .options(
                selectinload(SchedulePeriod.groups).load_only(Group.id),
                selectinload(SchedulePeriod.slots).joinedload(SchedulePeriodSlot.group).load_only(Group.name),
                selectinload(SchedulePeriod.slots).joinedload(SchedulePeriodSlot.subject).load_only(Subject.name),
            )
        )
    ).unique().all()
    teacher_groups = {s.group_id for s in schedules} if teacher_id is not None else set()

    imp_conds = [
        ImportedScheduleChange.date >= semester_start,
        ImportedScheduleChange.date <= through_date,
        ImportedScheduleChange.is_published.is_(True),
    ]
    if group_id is not None:
        imp_conds.append(ImportedScheduleChange.group_id == group_id)
    elif teacher_id is not None:
        t_imp_filters = [
            ImportedScheduleChange.teacher_id == teacher_id,
            ImportedScheduleChange.second_teacher_id == teacher_id,
        ]
        if teacher_groups:
            t_imp_filters.append(ImportedScheduleChange.group_id.in_(teacher_groups))
        imp_conds.append(or_(*t_imp_filters))

    imported_changes = (
        await db.scalars(
            select(ImportedScheduleChange)
            .where(*imp_conds)
            .options(
                joinedload(ImportedScheduleChange.group).load_only(Group.name),
                joinedload(ImportedScheduleChange.subject).load_only(Subject.name),
            )
        )
    ).unique().all()
    latest_changes: dict[tuple[date, int, int], ImportedScheduleChange] = {}
    for item in imported_changes:
        key = (item.date, item.group_id, item.lesson_number)
        current = latest_changes.get(key)
        if current is None or item.version > current.version:
            latest_changes[key] = item

    ovr_conds = [
        ScheduleOverride.date >= semester_start,
        ScheduleOverride.date <= through_date,
    ]
    if group_id is not None:
        ovr_conds.append(ScheduleOverride.group_id == group_id)
    elif teacher_id is not None:
        t_ovr_filters = [
            ScheduleOverride.teacher_id == teacher_id,
            ScheduleOverride.second_teacher_id == teacher_id,
        ]
        if teacher_groups:
            t_ovr_filters.append(ScheduleOverride.group_id.in_(teacher_groups))
        ovr_conds.append(or_(*t_ovr_filters))

    manual_overrides = (
        await db.scalars(
            select(ScheduleOverride)
            .where(*ovr_conds)
            .options(
                joinedload(ScheduleOverride.group).load_only(Group.name),
                joinedload(ScheduleOverride.subject).load_only(Subject.name),
            )
        )
    ).unique().all()
    overrides_by_cell: dict[tuple[date, int, int], ScheduleOverride] = {
        (ovr.date, ovr.group_id, ovr.lesson_number): ovr
        for ovr in manual_overrides
        if ovr.lesson_number is not None
    }

    schedules_by_dow: dict[int, list[Schedule]] = defaultdict(list)
    for s in schedules:
        if s.day_of_week is not None:
            schedules_by_dow[s.day_of_week].append(s)

    changes_by_date: dict[date, list[ImportedScheduleChange]] = defaultdict(list)
    for ch in latest_changes.values():
        changes_by_date[ch.date].append(ch)

    overrides_by_date: dict[date, list[ScheduleOverride]] = defaultdict(list)
    for ovr in overrides_by_cell.values():
        overrides_by_date[ovr.date].append(ovr)

    from app.models.entities import ScheduleVersion
    active_versions = (await db.scalars(select(ScheduleVersion).where(ScheduleVersion.is_active.is_(True)).options(
        load_only(ScheduleVersion.id, ScheduleVersion.valid_from, ScheduleVersion.valid_until)
    ).order_by(ScheduleVersion.valid_from.desc()))).all()
    semester_end = await settings_service.get_configured_semester_end(db)
    sem_week_end = semester_start + timedelta(days=6)
    version_window_end = (
        max(through_date, sem_week_end, semester_end)
        if semester_end is not None
        else max(through_date, sem_week_end)
    )
    allow_unversioned = not any(
        (v.valid_from <= version_window_end and v.valid_until >= semester_start)
        or v.valid_from <= through_date
        for v in active_versions
    )

    result: dict[int, dict] = {}
    unique_lessons: set[tuple] = set()
    teacher_subjects: dict[int, dict] = {}
    unique_subject_lessons: set[tuple] = set()
    current_date = semester_start
    while current_date <= through_date:
        weekday = current_date.isoweekday()
        if weekday <= 5:
            week_type = get_week_type(current_date, semester_start)
            active_periods = [
                period
                for period in periods
                if period.start_date <= current_date <= period.end_date
            ]
            holidays = [period for period in active_periods if period.period_type in ("holiday", "session", "diploma", "attestation")]
            if not any(not period.groups for period in holidays):
                holiday_group_ids = {
                    item.id for period in holidays for item in period.groups
                }
                practice_periods = [
                    period for period in active_periods if period.period_type == "practice"
                ]
                practice_group_ids = {
                    item.id for period in practice_periods for item in period.groups
                }
                blocked_ids = holiday_group_ids | practice_group_ids
                active_version_id = None
                for v in active_versions:
                    if v.valid_from <= current_date <= v.valid_until:
                        active_version_id = v.id
                        break

                if active_version_id is not None or allow_unversioned:
                    for item in schedules_by_dow.get(weekday, ()):
                        cell_key = (current_date, item.group_id, item.lesson_number)
                        if (
                            item.week_type not in ("both", week_type)
                            or item.group_id in blocked_ids
                            or cell_key in latest_changes
                            or cell_key in overrides_by_cell
                            or item.version_id != active_version_id
                            or (item.effective_from is not None and item.effective_from > current_date)
                            or (item.effective_until is not None and item.effective_until < current_date)
                        ):
                            continue
                        # Regular base lesson
                        _record_lesson(
                            result,
                            unique_lessons,
                            item.group_id,
                            item.group.name,
                            item.subject_id,
                            item.subject.name,
                            current_date,
                            item.lesson_number,
                            item.id,
                            item.stream_id,
                            teacher_id is not None,
                            teacher_subjects=teacher_subjects,
                            unique_subject_lessons=unique_subject_lessons,
                        )

                for change in changes_by_date.get(current_date, ()):
                    cell_key = (current_date, change.group_id, change.lesson_number)
                    if cell_key in overrides_by_cell:
                        continue
                    if (
                        change.kind != "substitution"
                        or change.subject_id is None
                        or change.group_id in blocked_ids
                        or (group_id is not None and change.group_id != group_id)
                        or (
                            teacher_id is not None
                            and teacher_id
                            not in (change.teacher_id, change.second_teacher_id)
                        )
                    ):
                        continue
                    # Substituted lesson
                    _record_lesson(
                        result,
                        unique_lessons,
                        change.group_id,
                        change.group.name,
                        change.subject_id,
                        change.subject.name,
                        current_date,
                        change.lesson_number,
                        change.id,
                        None,
                        teacher_id is not None,
                        replaced=True,
                        teacher_subjects=teacher_subjects,
                        unique_subject_lessons=unique_subject_lessons,
                    )

                for change in changes_by_date.get(current_date, ()):
                    cell_key = (current_date, change.group_id, change.lesson_number)
                    if cell_key in overrides_by_cell:
                        continue
                    if (
                        change.kind != "cancelled"
                        or change.group_id in blocked_ids
                        or (group_id is not None and change.group_id != group_id)
                        or (
                            teacher_id is not None
                            and teacher_id
                            not in (change.teacher_id, change.second_teacher_id)
                        )
                    ):
                        continue
                    if change.subject_id is not None:
                        _record_lesson(
                            result,
                            unique_lessons,
                            change.group_id,
                            change.group.name,
                            change.subject_id,
                            change.subject.name,
                            current_date,
                            change.lesson_number,
                            change.id,
                            None,
                            teacher_id is not None,
                            cancelled=True,
                            teacher_subjects=teacher_subjects,
                            unique_subject_lessons=unique_subject_lessons,
                        )

                for ovr in overrides_by_date.get(current_date, ()):
                    if (
                        ovr.group_id in blocked_ids
                        or ovr.subject_id is None
                        or ovr.group is None
                        or ovr.subject is None
                        or (group_id is not None and ovr.group_id != group_id)
                        or (
                            teacher_id is not None
                            and teacher_id not in (ovr.teacher_id, ovr.second_teacher_id)
                        )
                    ):
                        continue
                    _record_lesson(
                        result,
                        unique_lessons,
                        ovr.group_id,
                        ovr.group.name,
                        ovr.subject_id,
                        ovr.subject.name,
                        current_date,
                        ovr.lesson_number,
                        ovr.id,
                        ovr.stream_id,
                        teacher_id is not None,
                        replaced=not ovr.cancelled,
                        cancelled=ovr.cancelled,
                        teacher_subjects=teacher_subjects,
                        unique_subject_lessons=unique_subject_lessons,
                    )

                for period in practice_periods:
                    for slot in period.slots:
                        if (
                            slot.day_of_week != weekday
                            or slot.group_id in holiday_group_ids
                            or (
                                teacher_id is not None
                                and teacher_id
                                not in (slot.teacher_id, slot.second_teacher_id)
                            )
                            or (
                                group_id is not None
                                and slot.group_id != group_id
                            )
                        ):
                            continue
                        _record_lesson(
                            result,
                            unique_lessons,
                            slot.group_id,
                            slot.group.name,
                            slot.subject_id,
                            slot.subject.name,
                            current_date,
                            slot.lesson_number,
                            slot.id,
                            None,
                            teacher_id is not None,
                            teacher_subjects=teacher_subjects,
                            unique_subject_lessons=unique_subject_lessons,
                        )
        current_date += timedelta(days=1)

    total_hours = (
        len(unique_lessons) * 2
        if teacher_id is not None
        else sum(item["hours"] for item in result.values())
    )

    weekly_hours: int | None = None
    if teacher_id is not None or group_id is not None:
        through_version = next(
            (v for v in active_versions if v.valid_from <= through_date <= v.valid_until),
            None,
        )
        if through_version is None:
            through_version = next(
                (v for v in active_versions if v.valid_from <= through_date),
                None,
            )
        through_version_id = through_version.id if through_version else None
        if through_version_id is not None or allow_unversioned:
            target_schedules = [
                s
                for s in schedules
                if s.version_id == through_version_id
                and (s.effective_from is None or s.effective_from <= through_date)
                and (s.effective_until is None or s.effective_until >= through_date)
            ]
        else:
            target_schedules = []
        if target_schedules:
            seen_slots = set()
            half_pairs = 0
            for s in target_schedules:
                if s.lesson_number is None or s.day_of_week is None:
                    continue
                if group_id is not None:
                    slot_key = (s.day_of_week, s.lesson_number, s.week_type, s.subject_id)
                else:
                    slot_key = (s.day_of_week, s.lesson_number, s.week_type, s.stream_id if s.stream_id else f"slot_{s.id}")
                if slot_key not in seen_slots:
                    seen_slots.add(slot_key)
                    if s.week_type == "both":
                        half_pairs += 2
                    else:
                        half_pairs += 1
            if half_pairs > 0:
                weekly_hours = half_pairs

        if not weekly_hours and total_hours > 0:
            weeks_count = max(1, (through_date - semester_start).days // 7)
            weekly_hours = round(total_hours / weeks_count)

    daily_hours = defaultdict(int)
    for key in unique_lessons:
        daily_hours[key[0].isoformat()] += 2
    return result, total_hours, teacher_subjects, weekly_hours, dict(sorted(daily_hours.items()))


def _record_lesson(
    result: dict[int, dict],
    unique_lessons: set[tuple],
    group_id: int,
    group_name: str,
    subject_id: int,
    subject_name: str,
    lesson_date: date,
    lesson_number: int,
    lesson_id: int,
    stream_id: str | None,
    is_teacher: bool,
    *,
    cancelled: bool = False,
    replaced: bool = False,
    teacher_subjects: dict[int, dict] | None = None,
    unique_subject_lessons: set[tuple] | None = None,
) -> None:
    key = group_id if is_teacher else subject_id
    name = group_name if is_teacher else subject_name
    entry = result.setdefault(
        key,
        {"name": name, "hours": 0, "notes_count": 0, "cancelled_count": 0, "replaced_count": 0, "subject_names": set()},
    )
    if is_teacher and subject_name:
        entry.setdefault("subject_names", set()).add(subject_name)

    if cancelled:
        entry["cancelled_count"] += 1
        if is_teacher and teacher_subjects is not None:
            subj_entry = teacher_subjects.setdefault(
                subject_id,
                {"id": subject_id, "name": subject_name, "hours": 0, "groups": set(), "cancelled_count": 0, "replaced_count": 0}
            )
            subj_entry["groups"].add(group_name)
            subj_entry["cancelled_count"] += 1
        return

    if not is_teacher:
        lesson_key = (lesson_date, lesson_number, subject_id)
        if lesson_key in unique_lessons:
            return
        unique_lessons.add(lesson_key)

    entry["hours"] += 2
    if replaced:
        entry["replaced_count"] += 1
    if is_teacher:
        unique_lessons.add(
            (lesson_date, lesson_number, "stream", stream_id)
            if stream_id
            else (lesson_date, "lesson", lesson_id)
        )
        if teacher_subjects is not None:
            subj_entry = teacher_subjects.setdefault(
                subject_id,
                {"id": subject_id, "name": subject_name, "hours": 0, "groups": set(), "cancelled_count": 0, "replaced_count": 0}
            )
            subj_entry["groups"].add(group_name)
            subj_lesson_key = (lesson_date, lesson_number, subject_id, stream_id if stream_id else f"lesson_{lesson_id}")
            if unique_subject_lessons is not None:
                if subj_lesson_key not in unique_subject_lessons:
                    unique_subject_lessons.add(subj_lesson_key)
                    subj_entry["hours"] += 2
                    if replaced:
                        subj_entry["replaced_count"] += 1
            else:
                subj_entry["hours"] += 2
                if replaced:
                    subj_entry["replaced_count"] += 1
