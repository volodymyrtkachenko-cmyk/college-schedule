from datetime import date
from typing import List, Dict, Any
from sqlalchemy import select
from sqlalchemy.orm import joinedload
from sqlalchemy.ext.asyncio import AsyncSession
from app.models import Schedule, Subject, Teacher, Group
from app.services.importer.parsers.kre_parser import ParsedWeek
from app.services.importer.normalizer import EntityNormalizer, clean_name, name_key

MAX_GROUP_NAME_LEN = 100
MAX_SUBJECT_NAME_LEN = 255
MAX_TEACHER_NAME_LEN = 255
MAX_ROOM_LEN = 100
VALID_WEEK_TYPES = {"numerator", "denominator", "both"}


def sanitize_room(room: str | None) -> str | None:
    if not isinstance(room, str):
        return None
    cleaned = clean_name(room)[:MAX_ROOM_LEN]
    return cleaned or None


class ScheduleDiffer:
    def __init__(self, db: AsyncSession, normalizer: EntityNormalizer):
        self.db = db
        self.normalizer = normalizer
        self.unresolved_entities = []

    async def diff(self, parsed_week: ParsedWeek) -> dict:
        substitutions = []
        unresolved_substitutions = []
        cancelled = []
        base_schedule_slots = []
        skipped_base_slots = []
        week_type = parsed_week.week_type if parsed_week.week_type in VALID_WEEK_TYPES else "both"

        # --- Auto-create missing entities in a single batch flush ---
        pending_groups: list[tuple[str, str, Group]] = []
        pending_subjects: list[tuple[str, str, Subject]] = []
        pending_teachers: list[tuple[str, str, Teacher]] = []
        seen_new_groups: set[str] = set()
        seen_new_subjects: set[str] = set()
        seen_new_teachers: set[str] = set()

        for lesson in parsed_week.lessons:
            if lesson.group_name:
                cleaned_group = clean_name(lesson.group_name)[:MAX_GROUP_NAME_LEN]
                g_key = name_key(cleaned_group) if cleaned_group else ""
                if cleaned_group and not self.normalizer.normalize_group(cleaned_group) and g_key not in seen_new_groups:
                    seen_new_groups.add(g_key)
                    new_group = Group(name=cleaned_group, is_active=True)
                    self.db.add(new_group)
                    pending_groups.append((lesson.group_name, cleaned_group, new_group))

            if lesson.subject_name:
                cleaned_subj = clean_name(lesson.subject_name)[:MAX_SUBJECT_NAME_LEN]
                s_key = name_key(cleaned_subj) if cleaned_subj else ""
                if cleaned_subj and not self.normalizer.normalize_subject(cleaned_subj) and s_key not in seen_new_subjects:
                    seen_new_subjects.add(s_key)
                    new_subj = Subject(name=cleaned_subj, is_active=True)
                    self.db.add(new_subj)
                    pending_subjects.append((lesson.subject_name, cleaned_subj, new_subj))

            if lesson.teacher_name:
                for t in lesson.teacher_name.split("/"):
                    t_name = clean_name(t)[:MAX_TEACHER_NAME_LEN]
                    t_key = name_key(t_name) if t_name else ""
                    if t_name and not self.normalizer.normalize_teacher(t_name) and t_key not in seen_new_teachers:
                        seen_new_teachers.add(t_key)
                        new_teacher = Teacher(name=t_name, is_active=True)
                        self.db.add(new_teacher)
                        pending_teachers.append((t.strip(), t_name, new_teacher))

        # Flush once for the entire batch: entities are committed together with the import result
        if pending_groups or pending_subjects or pending_teachers:
            await self.db.flush()
            for raw_g, cleaned_g, g_obj in pending_groups:
                self.normalizer.remember("group", raw_g, g_obj.id)
                self.normalizer.remember("group", cleaned_g, g_obj.id)
                self.unresolved_entities.append({"type": "group", "raw": cleaned_g, "actual_id": g_obj.id})
            for raw_s, cleaned_s, s_obj in pending_subjects:
                self.normalizer.remember("subject", raw_s, s_obj.id)
                self.normalizer.remember("subject", cleaned_s, s_obj.id)
                self.unresolved_entities.append({"type": "subject", "raw": cleaned_s, "actual_id": s_obj.id})
            for raw_t, cleaned_t, t_obj in pending_teachers:
                self.normalizer.remember("teacher", raw_t, t_obj.id)
                self.normalizer.remember("teacher", cleaned_t, t_obj.id)
                self.unresolved_entities.append({"type": "teacher", "raw": cleaned_t, "actual_id": t_obj.id})

        for lesson in parsed_week.lessons:
            if not isinstance(lesson.date, date):
                continue
            if lesson.date.isoweekday() not in range(1, 6):
                continue
            if not isinstance(lesson.lesson_number, int) or isinstance(lesson.lesson_number, bool) or not (1 <= lesson.lesson_number <= 4):
                continue

            group_id = None
            if lesson.group_name:
                group_id = self.normalizer.normalize_group(clean_name(lesson.group_name)[:MAX_GROUP_NAME_LEN])

            subject_id = None
            if lesson.subject_name:
                subject_id = self.normalizer.normalize_subject(clean_name(lesson.subject_name)[:MAX_SUBJECT_NAME_LEN])

            teacher_id = None
            second_teacher_id = None

            if lesson.teacher_name:
                t_names = [clean_name(t)[:MAX_TEACHER_NAME_LEN] for t in lesson.teacher_name.split("/")]
                if len(t_names) > 0 and t_names[0]:
                    teacher_id = self.normalizer.normalize_teacher(t_names[0])
                if len(t_names) > 1 and t_names[1]:
                    second_teacher_id = self.normalizer.normalize_teacher(t_names[1])
                if second_teacher_id is not None and second_teacher_id == teacher_id:
                    second_teacher_id = None

            sanitized_room = sanitize_room(lesson.room)
            teacher_unresolved = bool(lesson.teacher_name) and (teacher_id is None)

            if getattr(lesson, "is_cancelled", False):
                if group_id:
                    cancelled.append({
                        "date": lesson.date.isoformat(),
                        "lesson_number": lesson.lesson_number,
                        "group_id": group_id,
                        "week_type": week_type,
                    })
                continue

            if lesson.is_substitution:
                if subject_id and group_id and not teacher_unresolved:
                    substitutions.append({
                        "date": lesson.date.isoformat(),
                        "lesson_number": lesson.lesson_number,
                        "subject_id": subject_id,
                        "teacher_id": teacher_id,
                        "second_teacher_id": second_teacher_id,
                        "room": sanitized_room,
                        "group_id": group_id,
                        "week_type": week_type,
                        "is_explicit_substitution": True,
                    })
                else:
                    unresolved_substitutions.append({
                        "date": lesson.date.isoformat(),
                        "lesson_number": lesson.lesson_number,
                        "group": clean_name(lesson.group_name or "")[:MAX_GROUP_NAME_LEN] or None,
                        "subject": clean_name(lesson.subject_name or "")[:MAX_SUBJECT_NAME_LEN] or None,
                        "teacher": clean_name(lesson.teacher_name or "")[:MAX_TEACHER_NAME_LEN] or None,
                    })
            else:
                if subject_id and group_id and not teacher_unresolved:
                    base_schedule_slots.append({
                        "date": lesson.date.isoformat(),
                        "day_of_week": lesson.date.isoweekday(),
                        "lesson_number": lesson.lesson_number,
                        "group_id": group_id,
                        "subject_id": subject_id,
                        "teacher_id": teacher_id,
                        "second_teacher_id": second_teacher_id,
                        "room": sanitized_room,
                        "week_type": week_type,
                        "is_explicit_substitution": False,
                    })
                elif subject_id and group_id and teacher_unresolved:
                    skipped_base_slots.append({
                        "date": lesson.date.isoformat(),
                        "lesson_number": lesson.lesson_number,
                        "group": clean_name(lesson.group_name or "")[:MAX_GROUP_NAME_LEN] or None,
                        "subject": clean_name(lesson.subject_name or "")[:MAX_SUBJECT_NAME_LEN] or None,
                        "teacher": clean_name(lesson.teacher_name or "")[:MAX_TEACHER_NAME_LEN] or None,
                    })

        return {
            "unresolved": list({v['raw']: v for v in self.unresolved_entities}.values()),
            "unresolved_substitutions": unresolved_substitutions,
            "substitutions": substitutions,
            "cancelled": cancelled,
            "base_slots": base_schedule_slots,
            "skipped_base_slots": skipped_base_slots,
        }