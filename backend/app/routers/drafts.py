from fastapi import APIRouter, Depends, HTTPException, status, Query
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, delete, update, or_, and_, func
from sqlalchemy.orm import selectinload

from app.database import get_db
from app.models import (
    ScheduleDraft,
    ScheduleSlot,
    Curriculum,
    Schedule,
    ScheduleOverride,
    Group,
    Subject,
    Teacher,
    ImportedScheduleChange,
)
from app.schemas.draft import (
    ScheduleDraftResponse,
    ScheduleSlotResponse,
    SlotMoveRequest,
    SlotSwapRequest,
    SlotLockRequest,
)
from app.core.security import require_roles
from app.services.settings import settings_service
from app.services.week import get_week_type
from datetime import datetime, date, timezone
_dt = datetime

from app.services.notes_reconciliation import reconcile_notes_after_publish
from app.services.import_slot_safety import normalize_base_slots, version_for_import
from app.services.versions import lock_versions
from app.services.publication_review import review, import_rows
from typing import Literal

router = APIRouter(prefix="/drafts", tags=["Drafts"])

from app.models.entities import User
from fastapi import HTTPException
async def _check_draft_access(db, draft, user):
    if user.role == "admin":
        return
    u = await db.scalar(select(User).options(selectinload(User.allowed_groups)).where(User.id == user.id))
    allowed = {g.id for g in u.allowed_groups} if u else set()
    
    # Extract draft groups
    draft_groups = set()
    if draft.draft_type == "import" and draft.data:
        import_scope = draft.data.get("import_scope") or {}
        draft_groups = {int(v) for v in import_scope.get("group_ids", [])}
        for field in ("substitutions", "cancelled"):
            draft_groups.update(int(item["group_id"]) for item in draft.data.get(field, []) if item.get("group_id"))
    else:
        slots = (await db.scalars(select(ScheduleSlot).where(ScheduleSlot.draft_id == draft.id).options(selectinload(ScheduleSlot.curriculum)))).all()
        draft_groups = {s.curriculum.group_id for s in slots if s.curriculum}
        
    if not draft_groups or not draft_groups.issubset(allowed):
        raise HTTPException(403, "Ви не маєте доступу до однієї або кількох груп у цій чернетці")



@router.patch("/{id}/import-changes")
async def update_import_changes(
    id: int,
    payload: dict,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor")),
):
    await lock_versions(db)
    draft = await db.get(ScheduleDraft, id)
    if not draft:
        raise HTTPException(status_code=404, detail="Чернетку розкладу не знайдено")
    await _check_draft_access(db, draft, current_user)
    if draft.draft_type != "import" or draft.status in {"published", "archived"}:
        raise HTTPException(status_code=409, detail="Зміни імпорту можна редагувати лише в активній чернетці імпорту")
    substitutions = payload.get("substitutions", [])
    cancelled = payload.get("cancelled", [])
    if not isinstance(substitutions, list) or not isinstance(cancelled, list):
        raise HTTPException(status_code=422, detail="Некоректний формат змін імпорту")
    for item in [*substitutions, *cancelled]:
        try:
            if not isinstance(item, dict) or type(item["group_id"]) is not int or type(item["lesson_number"]) is not int:
                raise ValueError()
            if not 1 <= item["lesson_number"] <= 4 or date.fromisoformat(item["date"]).weekday() >= 5:
                raise ValueError()
            if any(item.get(f) is not None and type(item[f]) is not int for f in ("teacher_id","second_teacher_id","subject_id")):
                raise ValueError()
            if item.get("room") is not None and not isinstance(item["room"], str):
                raise ValueError()
        except (ValueError, KeyError, TypeError):
            raise HTTPException(422, "Перевірте формат даних, дату та номер пари") from None
    for item in substitutions:
        required = ("date", "lesson_number", "group_id", "subject_id", "teacher_id")
        if any(item.get(key) in (None, "", 0) for key in required):
            raise HTTPException(status_code=422, detail="Заміна має містити дату, групу, предмет, викладача та номер пари")
        item["kind"] = "substitution"
    for item in cancelled:
        required = ("date", "lesson_number", "group_id")
        if any(item.get(key) in (None, "", 0) for key in required):
            raise HTTPException(status_code=422, detail="Скасування має містити дату, групу та номер пари")
        item["kind"] = "cancelled"
    cells = [
        (item["date"], item["group_id"], item["lesson_number"])
        for item in [*substitutions, *cancelled]
    ]
    if len(cells) != len(set(cells)):
        raise HTTPException(status_code=422, detail="Для однієї клітинки може бути лише одна імпортована зміна")
    draft.data = {**(draft.data or {}), "substitutions": substitutions, "cancelled": cancelled}
    with db.no_autoflush:
        await _check_draft_access(db, draft, current_user)
    draft.revision += 1
    await db.commit()
    return {"status": "saved"}

@router.get("/", response_model=list[ScheduleDraftResponse])
async def list_drafts(
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor"))
):
    query = select(ScheduleDraft).order_by(ScheduleDraft.created_at.desc())
    if current_user.role == "editor":
        u = await db.scalar(select(User).options(selectinload(User.allowed_groups)).where(User.id == current_user.id))
        allowed = {g.id for g in u.allowed_groups} if u else set()
        drafts = (await db.scalars(query)).all()
        visible = []
        for d in drafts:
            draft_groups = set()
            if d.draft_type == "import" and d.data:
                import_scope = d.data.get("import_scope") or {}
                draft_groups = {int(v) for v in import_scope.get("group_ids", [])}
                for field in ("substitutions", "cancelled"):
                    draft_groups.update(int(item["group_id"]) for item in d.data.get(field, []) if item.get("group_id"))
            else:
                slots = (await db.scalars(select(ScheduleSlot).where(ScheduleSlot.draft_id == d.id).options(selectinload(ScheduleSlot.curriculum)))).all()
                draft_groups = {s.curriculum.group_id for s in slots if s.curriculum}
            if draft_groups and draft_groups.issubset(allowed):
                visible.append(d)
        return visible
    result = await db.execute(query)
    return result.scalars().all()


@router.get("/{id}", response_model=ScheduleDraftResponse)
async def get_draft(
    id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor"))
):
    draft = await db.get(ScheduleDraft, id)
    if not draft:
        raise HTTPException(status_code=404, detail="Чернетку розкладу не знайдено")
    await _check_draft_access(db, draft, current_user)
    return draft



@router.get("/{id}/preview")
async def get_draft_preview(
    id: int,
    target_version_id: int | None = None,
    mode: Literal["all", "explicit_only", "substitutions_only"] = "all",
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor"))
):
    draft = await db.get(ScheduleDraft, id)
    if not draft:
        raise HTTPException(status_code=404, detail="Чернетку розкладу не знайдено")
    await _check_draft_access(db, draft, current_user)
        
    return {
        **await review(db, draft, target_version_id, mode),
        "id": draft.id,
        "name": draft.name,
        "draft_type": draft.draft_type,
        "status": draft.status,
        "revision": draft.revision,
    }

@router.delete("/{id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_draft(
    id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor"))
):
    draft = await db.get(ScheduleDraft, id)
    if not draft:
        raise HTTPException(status_code=404, detail="Чернетку розкладу не знайдено")
    await _check_draft_access(db, draft, current_user)
    if draft.status in {"GENERATING", "generating"} or (
        draft.status == "published" and draft.draft_type != "import"
    ):
        raise HTTPException(status_code=409, detail="Опубліковану або активну чернетку не можна видалити")
    await db.execute(delete(ScheduleSlot).where(ScheduleSlot.draft_id == id))
    created_curriculum_ids = (draft.data or {}).get("created_curriculum_ids", [])
    if created_curriculum_ids:
        await db.execute(
            delete(Curriculum).where(Curriculum.id.in_(created_curriculum_ids))
        )
    await db.delete(draft)
    await db.commit()
    return None

@router.get("/{id}/substitutions")
async def list_draft_substitutions(
    id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor"))
):
    """Заміни та скасовані пари, знайдені імпортом (зберігаються в draft.data, не в слотах)."""
    draft = await db.get(ScheduleDraft, id)
    if not draft:
        raise HTTPException(status_code=404, detail="Чернетку розкладу не знайдено")
    await _check_draft_access(db, draft, current_user)
    data = draft.data or {}
    subs = data.get("substitutions", [])
    cancelled = data.get("cancelled", [])
    if not subs and not cancelled:
        return []

    semester_start = await settings_service.get_semester_start(db)
    groups = {g.id: g.name for g in (await db.scalars(select(Group))).all()}
    subjects = {s.id: s.name for s in (await db.scalars(select(Subject))).all()}
    teachers = {t.id: t.name for t in (await db.scalars(select(Teacher))).all()}

    def to_date(value):
        return _dt.strptime(value, "%Y-%m-%d").date() if isinstance(value, str) else value

    result = []
    for item in subs:
        d = to_date(item["date"])
        result.append({
            "kind": "substitution",
            "date": d.isoformat(),
            "day_of_week": d.isoweekday(),
            "week_type": get_week_type(d, semester_start),
            "lesson_number": item["lesson_number"],
            "group_id": item["group_id"],
            "group_name": groups.get(item["group_id"]),
            "subject_name": subjects.get(item["subject_id"]),
            "teacher_name": " / ".join(
                t for t in (teachers.get(item.get("teacher_id")), teachers.get(item.get("second_teacher_id"))) if t
            ) or None,
            "room": item.get("room"),
            "teacher_id": item.get("teacher_id"),
            "second_teacher_id": item.get("second_teacher_id"),
            "is_explicit_substitution": item.get("is_explicit_substitution", True),
            "is_equal_to_base": item.get("is_equal_to_base", False),
            "change_type": item.get("change_type", "substitution"),
            "is_swap": item.get("is_swap", False),
            "swap_with_lesson": item.get("swap_with_lesson"),
            "is_move": item.get("is_move", False),
            "moved_from_lesson": item.get("moved_from_lesson"),
            "note": item.get("note"),
        })
    for item in cancelled:
        d = to_date(item["date"])
        result.append({
            "kind": "cancelled",
            "date": d.isoformat(),
            "day_of_week": d.isoweekday(),
            "week_type": get_week_type(d, semester_start),
            "lesson_number": item["lesson_number"],
            "group_id": item["group_id"],
            "group_name": groups.get(item["group_id"]),
            "subject_name": None,
            "teacher_name": None,
            "room": None,
            "teacher_id": None,
            "second_teacher_id": None,
        })
    result.sort(key=lambda x: (x["date"], x["lesson_number"], x["group_name"] or ""))
    return result

@router.get("/{id}/slots", response_model=list[ScheduleSlotResponse])
async def list_draft_slots(
    id: int,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor"))
):
    draft = await db.get(ScheduleDraft, id)
    if not draft:
        raise HTTPException(status_code=404, detail="Чернетку розкладу не знайдено")
    await _check_draft_access(db, draft, current_user)
    query = (
        select(ScheduleSlot)
        .where(ScheduleSlot.draft_id == id)
        .options(
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.group),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.subject),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.teacher),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.second_teacher)
        )
    )
    res = await db.execute(query)
    return res.scalars().all()

@router.patch("/slots/{slot_id}", response_model=ScheduleSlotResponse)
async def move_slot(
    slot_id: int,
    payload: SlotMoveRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor"))
):
    slot = await db.get(ScheduleSlot, slot_id, options=[selectinload(ScheduleSlot.curriculum)])
    if not slot:
        raise HTTPException(404, "Заняття в чернетці не знайдено")
    draft = await db.get(ScheduleDraft, slot.draft_id)
    if not draft or draft.status not in {"pending", "DRAFT", "draft"}:
        raise HTTPException(status_code=409, detail="Змінювати можна лише активну чернетку")
    await _check_draft_access(db, draft, current_user)
    if slot.is_locked:
        raise HTTPException(status_code=409, detail="Зафіксовану пару не можна переміщати")
        
    c = slot.curriculum
    # If this slot is part of a stream, locate all synchronized peer slots in the same draft
    moving_slots = [slot]
    if c.is_stream and c.stream_id:
        peer_slots = (
            await db.scalars(
                select(ScheduleSlot)
                .join(Curriculum)
                .where(
                    ScheduleSlot.draft_id == slot.draft_id,
                    ScheduleSlot.day_of_week == slot.day_of_week,
                    ScheduleSlot.lesson_number == slot.lesson_number,
                    ScheduleSlot.week_type == slot.week_type,
                    Curriculum.is_stream == True,
                    Curriculum.stream_id == c.stream_id,
                )
                .options(selectinload(ScheduleSlot.curriculum))
            )
        ).all()
        if peer_slots:
            moving_slots = list(peer_slots)

    moving_slot_ids = {s.id for s in moving_slots}
    moving_group_ids = {s.curriculum.group_id for s in moving_slots}
    moving_teacher_ids = {
        t_id
        for s in moving_slots
        for t_id in (s.curriculum.teacher_id, s.curriculum.second_teacher_id)
        if t_id is not None
    }

    # Check for conflicts in the same draft at the target time
    # Week type overlap: if moving to 'numerator', check 'both' or 'numerator'.
    # If moving to 'both', check any.
    week_overlap = ["both", payload.week_type] if payload.week_type != "both" else ["numerator", "denominator", "both"]

    conflict_conditions = [Curriculum.group_id.in_(moving_group_ids)]
    if moving_teacher_ids:
        conflict_conditions.append(Curriculum.teacher_id.in_(moving_teacher_ids))
        conflict_conditions.append(Curriculum.second_teacher_id.in_(moving_teacher_ids))

    conflict_query = (
        select(ScheduleSlot)
        .join(Curriculum)
        .where(
            ScheduleSlot.draft_id == slot.draft_id,
            ScheduleSlot.id.notin_(moving_slot_ids),
            ScheduleSlot.day_of_week == payload.day_of_week,
            ScheduleSlot.lesson_number == payload.lesson_number,
            ScheduleSlot.week_type.in_(week_overlap),
            or_(*conflict_conditions),
        )
    )
    conflicts = (await db.scalars(conflict_query)).all()
    if conflicts:
        raise HTTPException(status_code=409, detail="Переміщення створює накладку для групи або викладача")

    for ms in moving_slots:
        ms.day_of_week = payload.day_of_week
        ms.lesson_number = payload.lesson_number
        ms.week_type = payload.week_type
        ms.is_locked = True
    draft.revision += 1
    await db.commit()
    await db.refresh(slot, ["curriculum"])
    
    # Needs full join reloading for response
    refreshed = (await db.execute(
        select(ScheduleSlot)
        .where(ScheduleSlot.id == slot.id)
        .options(
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.group),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.subject),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.teacher),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.second_teacher)
        )
    )).scalars().first()
    return refreshed


@router.patch("/slots/{slot_id}/lock", response_model=ScheduleSlotResponse)
async def lock_slot(
    slot_id: int,
    payload: SlotLockRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor")),
):
    slot = await db.get(ScheduleSlot, slot_id)
    if not slot:
        raise HTTPException(404, "Заняття в чернетці не знайдено")
    draft = await db.get(ScheduleDraft, slot.draft_id)
    if not draft or draft.status not in {"pending", "DRAFT", "draft"}:
        raise HTTPException(status_code=409, detail="Фіксувати можна лише активну чернетку")
    await _check_draft_access(db, draft, current_user)
    slot.is_locked = payload.is_locked
    draft.revision += 1
    await db.commit()
    refreshed = (await db.execute(
        select(ScheduleSlot)
        .where(ScheduleSlot.id == slot_id)
        .options(
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.group),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.subject),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.teacher),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.second_teacher),
        )
    )).scalars().first()
    return refreshed


@router.post("/slots/swap", response_model=list[ScheduleSlotResponse])
async def swap_slots(
    payload: SlotSwapRequest,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor")),
):
    slot_a = await db.get(ScheduleSlot, payload.slot_a_id, options=[selectinload(ScheduleSlot.curriculum)])
    slot_b = await db.get(ScheduleSlot, payload.slot_b_id, options=[selectinload(ScheduleSlot.curriculum)])
    if not slot_a or not slot_b:
        raise HTTPException(404, "Одне або обидва заняття в чернетці не знайдено")
    if slot_a.draft_id != slot_b.draft_id:
        raise HTTPException(400, "Заняття належать різним чернеткам")
    draft = await db.get(ScheduleDraft, slot_a.draft_id)
    if not draft or draft.status not in {"pending", "DRAFT", "draft"}:
        raise HTTPException(status_code=409, detail="Змінювати можна лише активну чернетку")
    await _check_draft_access(db, draft, current_user)
    if slot_a.is_locked or slot_b.is_locked:
        raise HTTPException(status_code=409, detail="Зафіксовані пари не можна міняти місцями")

    target_week = payload.week_type
    opposite_week = "denominator" if target_week == "numerator" else "numerator"

    old_a_day, old_a_lesson = slot_a.day_of_week, slot_a.lesson_number
    old_b_day, old_b_lesson = slot_b.day_of_week, slot_b.lesson_number

    # Знаходимо всі слоти, що рухаються разом зі слотом A (потоки)
    cur_a = slot_a.curriculum
    moving_a = [slot_a]
    if cur_a.is_stream and cur_a.stream_id:
        peers_a = (
            await db.scalars(
                select(ScheduleSlot)
                .join(Curriculum)
                .where(
                    ScheduleSlot.draft_id == slot_a.draft_id,
                    ScheduleSlot.day_of_week == old_a_day,
                    ScheduleSlot.lesson_number == old_a_lesson,
                    ScheduleSlot.week_type.in_([target_week, "both"]),
                    Curriculum.is_stream == True,
                    Curriculum.stream_id == cur_a.stream_id,
                )
                .options(selectinload(ScheduleSlot.curriculum))
            )
        ).all()
        if peers_a:
            moving_a = list(peers_a)

    # Знаходимо всі слоти, що рухаються разом зі слотом B (потоки)
    cur_b = slot_b.curriculum
    moving_b = [slot_b]
    if cur_b.is_stream and cur_b.stream_id:
        peers_b = (
            await db.scalars(
                select(ScheduleSlot)
                .join(Curriculum)
                .where(
                    ScheduleSlot.draft_id == slot_b.draft_id,
                    ScheduleSlot.day_of_week == old_b_day,
                    ScheduleSlot.lesson_number == old_b_lesson,
                    ScheduleSlot.week_type.in_([target_week, "both"]),
                    Curriculum.is_stream == True,
                    Curriculum.stream_id == cur_b.stream_id,
                )
                .options(selectinload(ScheduleSlot.curriculum))
            )
        ).all()
        if peers_b:
            moving_b = list(peers_b)

    all_moving_ids = {s.id for s in moving_a} | {s.id for s in moving_b}

    teachers_a = {
        t_id
        for s in moving_a
        for t_id in (s.curriculum.teacher_id, s.curriculum.second_teacher_id)
        if t_id is not None
    }
    teachers_b = {
        t_id
        for s in moving_b
        for t_id in (s.curriculum.teacher_id, s.curriculum.second_teacher_id)
        if t_id is not None
    }

    week_overlap = ["both", target_week]
    # Перевіряємо колізії в точці B для викладачів A
    if teachers_a:
        conflicts_in_b = (
            await db.scalars(
                select(ScheduleSlot)
                .join(Curriculum)
                .where(
                    ScheduleSlot.draft_id == slot_a.draft_id,
                    ScheduleSlot.id.notin_(all_moving_ids),
                    ScheduleSlot.day_of_week == old_b_day,
                    ScheduleSlot.lesson_number == old_b_lesson,
                    ScheduleSlot.week_type.in_(week_overlap),
                    or_(
                        Curriculum.teacher_id.in_(teachers_a),
                        Curriculum.second_teacher_id.in_(teachers_a),
                    ),
                )
            )
        ).all()
        if conflicts_in_b:
            raise HTTPException(
                status_code=409,
                detail="Викладач першої пари вже зайнятий у цей час в іншій групі",
            )

    # Перевіряємо колізії в точці A для викладачів B
    if teachers_b:
        conflicts_in_a = (
            await db.scalars(
                select(ScheduleSlot)
                .join(Curriculum)
                .where(
                    ScheduleSlot.draft_id == slot_b.draft_id,
                    ScheduleSlot.id.notin_(all_moving_ids),
                    ScheduleSlot.day_of_week == old_a_day,
                    ScheduleSlot.lesson_number == old_a_lesson,
                    ScheduleSlot.week_type.in_(week_overlap),
                    or_(
                        Curriculum.teacher_id.in_(teachers_b),
                        Curriculum.second_teacher_id.in_(teachers_b),
                    ),
                )
            )
        ).all()
        if conflicts_in_a:
            raise HTTPException(
                status_code=409,
                detail="Викладач другої пари вже зайнятий у цей час в іншій групі",
            )

    # Розщеплення 'both' та оновлення координат
    for s_a in moving_a:
        if s_a.week_type == "both":
            split_copy = ScheduleSlot(
                draft_id=s_a.draft_id,
                curriculum_id=s_a.curriculum_id,
                day_of_week=old_a_day,
                lesson_number=old_a_lesson,
                week_type=opposite_week,
                room_override=s_a.room_override,
            )
            db.add(split_copy)
        s_a.day_of_week = old_b_day
        s_a.lesson_number = old_b_lesson
        s_a.week_type = target_week
        s_a.is_locked = True

    for s_b in moving_b:
        if s_b.week_type == "both":
            split_copy = ScheduleSlot(
                draft_id=s_b.draft_id,
                curriculum_id=s_b.curriculum_id,
                day_of_week=old_b_day,
                lesson_number=old_b_lesson,
                week_type=opposite_week,
                room_override=s_b.room_override,
            )
            db.add(split_copy)
        s_b.day_of_week = old_a_day
        s_b.lesson_number = old_a_lesson
        s_b.week_type = target_week
        s_b.is_locked = True

    draft.revision += 1
    await db.commit()

    query = (
        select(ScheduleSlot)
        .where(ScheduleSlot.draft_id == slot_a.draft_id)
        .options(
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.group),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.subject),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.teacher),
            selectinload(ScheduleSlot.curriculum).selectinload(Curriculum.second_teacher)
        )
    )
    res = await db.execute(query)
    return res.scalars().all()

@router.post("/{id}/publish")
async def publish_draft(
    id: int,
    target_version_id: int | None = None,
    expected_revision: int = Query(...),
    force: bool = Query(False),
    mode: str = Query("all", pattern="^(all|substitutions_only|explicit_only)$"),
    fingerprint: str | None = None,
    db: AsyncSession = Depends(get_db),
    current_user=Depends(require_roles("admin", "editor"))
):
    await lock_versions(db)
    draft = await db.get(ScheduleDraft, id)
    if not draft:
        raise HTTPException(status_code=404, detail="Чернетку розкладу не знайдено")
    await _check_draft_access(db, draft, current_user)
    
    if draft.revision != expected_revision:
        raise HTTPException(409, f"Чернетка була змінена (очікувалась ревізія {expected_revision}, але зараз {draft.revision}). Будь ласка, перегляньте її знову.")
    if draft.status in {"published", "archived"}:
        raise HTTPException(409, "Ця чернетка вже опублікована або заархівована")

    if draft.status not in {"DRAFT", "draft", "pending"}:
        raise HTTPException(status_code=400, detail="Цей розклад ще не готовий або не був успішно створений, тому його не можна опублікувати.")

    from app.core.time import today_local
    from app.models.entities import SchedulePublication, SchedulePublicationSnapshot, ScheduleVersion, ImportedScheduleChange
    from app.services.importer.hashing import import_payload_hash
    import json
    from datetime import datetime

    force_bool = force if isinstance(force, bool) else getattr(force, "default", False)
    mode_str = mode if isinstance(mode, str) else getattr(mode, "default", "all")
    if not isinstance(mode_str, str):
        mode_str = "all"

    latest = await review(db, draft, target_version_id, mode_str)
    if (fingerprint or latest["warnings"]) and fingerprint != latest["fingerprint"]:
        raise HTTPException(409, "Розклад змінився або є накладки. Перевірте попередній перегляд ще раз.")

    # 1. SPECIAL PATH: IMPORT DRAFTS NEVER TOUCH PERMANENT SCHEDULE (Schedule table)
    if draft.draft_type == "import":
        # Check anomaly guard: an anomaly draft cannot be published in 'all' mode without force=True
        is_anomaly = (draft.data or {}).get("is_anomaly", False)
        if is_anomaly and not force_bool and mode_str == "all":
            reasons = (draft.data or {}).get("anomaly_reasons", [])
            detail_msg = (
                f"Чернетку позначено як аномальну: {'; '.join(reasons)}. "
                "Публікацію зупинено. Для примусової повної публікації додайте force=true або виберіть публікацію тільки замін."
                if reasons else "Аномальна чернетка імпорту. Для публікації потрібне підтвердження (force=true)."
            )
            raise HTTPException(
                status_code=400,
                detail={"code": "anomaly_detected", "msg": detail_msg, "reasons": reasons}
            )

        anchored_import = "base_version_id" in (draft.data or {})
        if anchored_import:
            anchor = draft.data["base_version_id"]
            if target_version_id is not None and target_version_id != anchor:
                raise HTTPException(409, detail={"code": "import_target_version_mismatch", "msg": "Цільова версія не відповідає джерелу імпорту."})
            current_anchor = await version_for_import(db, (draft.data.get("import_scope") or {}).get("dates", []), today_local())
            if current_anchor != anchor:
                raise HTTPException(409, detail={"code": "import_version_changed", "msg": "Версії змінилися після імпорту. Повторіть імпорт."})
            target_version_id = anchor
            if anchor is not None and await db.get(ScheduleVersion, anchor) is None:
                raise HTTPException(404, "Версію джерела не знайдено")
        elif target_version_id is None:
            today = today_local()
            target_version = await db.scalar(
                select(ScheduleVersion).where(
                    ScheduleVersion.valid_from <= today,
                    ScheduleVersion.valid_until >= today,
                    ScheduleVersion.is_active.is_(True)
                ).order_by(ScheduleVersion.valid_from.desc()).limit(1)
            )
            target_version_id = target_version.id if target_version else None

        # Archive other pending import drafts
        await db.execute(update(ScheduleDraft).where(ScheduleDraft.status == "published").values(status="archived"))
        await db.execute(
            update(ScheduleDraft)
            .where(
                ScheduleDraft.draft_type == "import",
                ScheduleDraft.status == "pending",
                ScheduleDraft.id != draft.id,
            )
            .values(status="archived")
        )

        substitutions, cancelled_lessons = import_rows(draft.data or {}, mode_str)

        import_scope = (draft.data or {}).get("import_scope") or {}
        scope_dates = {
            datetime.strptime(value, "%Y-%m-%d").date()
            for value in import_scope.get("dates", [])
            if value
        }
        scope_group_ids = {
            int(value) for value in import_scope.get("group_ids", [])
            if value is not None
        }
        if not scope_dates:
            scope_dates = {
                datetime.strptime(item["date"], "%Y-%m-%d").date()
                for item in [*substitutions, *cancelled_lessons]
                if item.get("date")
            }
        if not scope_group_ids:
            scope_group_ids = {
                int(item["group_id"])
                for item in [*substitutions, *cancelled_lessons]
                if item.get("group_id") is not None
            }

        total_changes = len(substitutions) + len(cancelled_lessons)
        if total_changes == 0 and mode_str in ("substitutions_only", "explicit_only"):
            draft.status = "published"
            draft.updated_at = datetime.now(timezone.utc)
            await db.commit()
            return {
                "status": "published",
                "publication_id": None,
                "changes_count": 0,
                "message": "Змін не виявлено (усі заняття відповідають основному розкладу або не мають позначки заміни). Розклад залишено без змін."
            }

        publication = SchedulePublication(
            version_id=target_version_id,
            actor_id=current_user.id,
            scope_manifest=json.dumps({
                "source": "manual",
                "mode": mode_str,
                "group_ids": sorted(list(scope_group_ids)),
                "changes_count": total_changes,
                "dates": sorted([d.isoformat() for d in scope_dates]),
            }),
            source_fingerprint=json.dumps({
                "source_type": "draft_approval",
                "payload_hash": import_payload_hash(draft.data or {}),
                "import_scope": (draft.data or {}).get("import_scope", {}),
            }),
        )
        db.add(publication)
        await db.flush()

        # Retire older active changes in scope
        if scope_dates and scope_group_ids:
            await db.execute(
                update(ImportedScheduleChange)
                .where(
                    ImportedScheduleChange.is_published.is_(True),
                    ImportedScheduleChange.date.in_(scope_dates),
                    ImportedScheduleChange.group_id.in_(scope_group_ids),
                    ImportedScheduleChange.manually_edited.is_(False),
                )
                .values(is_published=False)
            )

        # Pre-fetch maps for snapshot summaries
        all_subjs = {s.id: s.name for s in (await db.scalars(select(Subject))).all()}
        all_teachers = {t.id: t.name for t in (await db.scalars(select(Teacher))).all()}
        semester_start = await settings_service.get_semester_start(db)

        manual_cells: set[tuple[int, date, int | None]] = set()
        override_cells: set[tuple[int, date, int | None]] = set()
        max_versions: dict[tuple[int, date, int | None], int] = {}
        changed_dates = scope_dates | {date.fromisoformat(r["date"]) for r in [*substitutions, *cancelled_lessons]}
        changed_groups = scope_group_ids | {r["group_id"] for r in [*substitutions, *cancelled_lessons]}
        if changed_dates and changed_groups:
            manual_rows = (
                await db.execute(
                    select(
                        ImportedScheduleChange.group_id,
                        ImportedScheduleChange.date,
                        ImportedScheduleChange.lesson_number,
                    ).where(
                        ImportedScheduleChange.date.in_(changed_dates),
                        ImportedScheduleChange.group_id.in_(changed_groups),
                        ImportedScheduleChange.is_published.is_(True),
                        ImportedScheduleChange.manually_edited.is_(True),
                    )
                )
            ).all()
            manual_cells = {(r[0], r[1], r[2]) for r in manual_rows}

            override_rows = (
                await db.execute(
                    select(
                        ScheduleOverride.group_id,
                        ScheduleOverride.date,
                        ScheduleOverride.lesson_number,
                    ).where(
                        ScheduleOverride.date.in_(changed_dates),
                        ScheduleOverride.group_id.in_(changed_groups),
                    )
                )
            ).all()
            override_cells = {(r[0], r[1], r[2]) for r in override_rows}

            ver_rows = (
                await db.execute(
                    select(
                        ImportedScheduleChange.group_id,
                        ImportedScheduleChange.date,
                        ImportedScheduleChange.lesson_number,
                        func.max(ImportedScheduleChange.version),
                    )
                    .where(
                        ImportedScheduleChange.date.in_(changed_dates),
                        ImportedScheduleChange.group_id.in_(changed_groups),
                    )
                    .group_by(
                        ImportedScheduleChange.group_id,
                        ImportedScheduleChange.date,
                        ImportedScheduleChange.lesson_number,
                    )
                )
            ).all()
            max_versions = {(r[0], r[1], r[2]): (r[3] or 0) for r in ver_rows}

        # Insert substitutions
        for sub in substitutions:
            d_str = sub["date"]
            d_obj = datetime.strptime(d_str, "%Y-%m-%d").date() if isinstance(d_str, str) else d_str
            cell_key = (sub["group_id"], d_obj, sub["lesson_number"])
            if cell_key in manual_cells or cell_key in override_cells:
                continue

            next_ver = max_versions.get(cell_key, 0) + 1
            max_versions[cell_key] = next_ver
            db.add(ImportedScheduleChange(
                draft_id=draft.id,
                publication_id=publication.id,
                date=d_obj,
                kind="substitution",
                change_type=sub.get("change_type") or ("swap" if sub.get("is_swap") else "move" if sub.get("is_move") else "substitution"),
                group_id=sub["group_id"],
                subject_id=sub["subject_id"],
                teacher_id=sub["teacher_id"],
                second_teacher_id=sub.get("second_teacher_id"),
                lesson_number=sub["lesson_number"],
                room_override=sub.get("room"),
                is_published=True,
                version=next_ver,
            ))

            subj_n = all_subjs.get(sub["subject_id"], "")
            teach_n = all_teachers.get(sub["teacher_id"], "")
            room_n = f", ауд. {sub.get('room')}" if sub.get("room") else ""
            summary_str = f"{subj_n} ({teach_n}{room_n})".strip()
            if sub.get("is_swap") and sub.get("swap_with_lesson"):
                summary_str += f" [🔀 Перестановка: пара {sub['lesson_number']} ↔ пара {sub['swap_with_lesson']}]"
            elif sub.get("is_move") and sub.get("moved_from_lesson"):
                summary_str += f" [➡️ Перенесено з {sub['moved_from_lesson']}-ї пари]"
            elif sub.get("is_explicit_substitution"):
                summary_str += " [🏷️ Заміна]"

            db.add(SchedulePublicationSnapshot(
                publication_id=publication.id,
                group_id=sub["group_id"],
                date=d_obj,
                lesson_number=sub["lesson_number"],
                before_data=json.dumps({"summary": "Базовий розклад"}),
                after_data=json.dumps({
                    "kind": "substitution",
                    "change_type": sub.get("change_type", "substitution"),
                    "summary": summary_str,
                    "is_swap": sub.get("is_swap", False),
                    "swap_with_lesson": sub.get("swap_with_lesson"),
                    "is_move": sub.get("is_move", False),
                    "moved_from_lesson": sub.get("moved_from_lesson"),
                }),
            ))

        # Insert cancellations
        for canc in cancelled_lessons:
            d_str = canc["date"]
            d_obj = datetime.strptime(d_str, "%Y-%m-%d").date() if isinstance(d_str, str) else d_str
            cell_key = (canc["group_id"], d_obj, canc["lesson_number"])
            if cell_key in manual_cells or cell_key in override_cells:
                continue

            next_ver = max_versions.get(cell_key, 0) + 1
            max_versions[cell_key] = next_ver
            db.add(ImportedScheduleChange(
                draft_id=draft.id,
                publication_id=publication.id,
                date=d_obj,
                kind="cancelled",
                group_id=canc["group_id"],
                lesson_number=canc["lesson_number"],
                is_published=True,
                version=next_ver,
            ))
            db.add(SchedulePublicationSnapshot(
                publication_id=publication.id,
                group_id=canc["group_id"],
                date=d_obj,
                lesson_number=canc["lesson_number"],
                before_data=json.dumps({"summary": "Базовий розклад"}),
                after_data=json.dumps({"kind": "cancelled", "summary": "Скасовано"}),
            ))

        # Clean up temporary draft slots/curriculums if any were attached
        await db.execute(delete(ScheduleSlot).where(ScheduleSlot.draft_id == id))
        created_curriculum_ids = (draft.data or {}).get("created_curriculum_ids", [])
        if created_curriculum_ids:
            await db.execute(delete(Curriculum).where(Curriculum.id.in_(created_curriculum_ids)))

        draft.status = "published"
        draft.updated_at = datetime.now(timezone.utc)
        await db.flush()

        if scope_group_ids:
            await reconcile_notes_after_publish(db, list(scope_group_ids), current_user.id)
            await db.flush()

        await db.commit()
        return {"status": "published", "publication_id": publication.id}

    # 2. PATH FOR TEMPLATE / GENERATOR DRAFTS (replaces base template for represented groups)
    slot_count = await db.scalar(select(func.count()).select_from(ScheduleSlot).where(ScheduleSlot.draft_id == id))
    if not slot_count:
        raise HTTPException(
            status_code=400,
            detail="У цьому розкладі немає жодного заняття. Публікація стерла б поточний розклад, тому її заблоковано.",
        )

    slots = (await db.scalars(
        select(ScheduleSlot)
        .where(ScheduleSlot.draft_id == id)
        .options(selectinload(ScheduleSlot.curriculum))
    )).all()
    proposed_slots = [{
        "group_id": s.curriculum.group_id, "subject_id": s.curriculum.subject_id,
        "teacher_id": s.curriculum.teacher_id, "second_teacher_id": s.curriculum.second_teacher_id,
        "stream_id": s.curriculum.stream_id if s.curriculum.is_stream else None,
        "day_of_week": s.day_of_week, "lesson_number": s.lesson_number, "week_type": s.week_type,
        "room": s.room_override,
    } for s in slots]
    checked_slots = normalize_base_slots(proposed_slots)
    if len(checked_slots) != len(proposed_slots):
        raise HTTPException(409, detail={"code": "draft_duplicate_slots", "msg": "Чернетка містить повтори або надлишкове перекриття тижнів. Перегенеруйте її; поточні дані не змінено."})
    group_ids = {s.curriculum.group_id for s in slots}

    if target_version_id is None:
        today = today_local()
        target_version = await db.scalar(
            select(ScheduleVersion).where(
                ScheduleVersion.valid_from <= today,
                ScheduleVersion.valid_until >= today,
                ScheduleVersion.is_active.is_(True)
            ).order_by(ScheduleVersion.valid_from.desc()).limit(1)
        )
        target_version_id = target_version.id if target_version else None
    else:
        version = await db.get(ScheduleVersion, target_version_id)
        if not version:
            raise HTTPException(status_code=404, detail="Вказану цільову версію розкладу не знайдено.")

    await db.execute(update(ScheduleDraft).where(ScheduleDraft.status == "published").values(status="archived"))

    before_by_group = {gid: [] for gid in group_ids}
    if group_ids:
        from sqlalchemy.orm import joinedload
        fetch_q = select(Schedule).options(
            joinedload(Schedule.subject),
            joinedload(Schedule.teacher),
            joinedload(Schedule.second_teacher)
        ).where(Schedule.group_id.in_(group_ids))
        if target_version_id is not None:
            fetch_q = fetch_q.where(Schedule.version_id == target_version_id)
        else:
            fetch_q = fetch_q.where(Schedule.version_id.is_(None))
        existing_schedules = (await db.scalars(fetch_q)).all()
        
        for s in existing_schedules:
            before_by_group[s.group_id].append({
                "id": s.id,
                "day_of_week": s.day_of_week,
                "lesson_number": s.lesson_number,
                "week_type": s.week_type,
                "subject_id": s.subject_id,
                "teacher_id": s.teacher_id,
                "second_teacher_id": s.second_teacher_id,
                "stream_id": s.stream_id,
                "is_replacement": s.is_replacement,
                "subject_name": s.subject.name if s.subject else None,
                "teacher_name": s.teacher.name if s.teacher else None,
                "room": s.room_override,
            })

    if group_ids and slots:
        schedule_ids_query = select(Schedule.id).where(Schedule.group_id.in_(group_ids))
        if target_version_id is not None:
            schedule_ids_query = schedule_ids_query.where(Schedule.version_id == target_version_id)
        else:
            schedule_ids_query = schedule_ids_query.where(Schedule.version_id.is_(None))
        
        schedule_ids = (await db.scalars(schedule_ids_query)).all()
        if schedule_ids:
            await db.execute(update(ScheduleOverride).where(ScheduleOverride.schedule_id.in_(schedule_ids)).values(schedule_id=None))
            
        delete_query = delete(Schedule).where(Schedule.group_id.in_(group_ids))
        if target_version_id is not None:
            delete_query = delete_query.where(Schedule.version_id == target_version_id)
        else:
            delete_query = delete_query.where(Schedule.version_id.is_(None))
        await db.execute(delete_query)
    
    new_schedules = []
    for s in slots:
        c = s.curriculum
        new_schedules.append(
            Schedule(
                group_id=c.group_id,
                subject_id=c.subject_id,
                teacher_id=c.teacher_id,
                second_teacher_id=c.second_teacher_id,
                stream_id=c.stream_id if c.is_stream else None,
                day_of_week=s.day_of_week,
                lesson_number=s.lesson_number,
                week_type=s.week_type,
                room_override=s.room_override,
                is_active=True,
                version_id=target_version_id
            )
        )
    
    publication = SchedulePublication(
        version_id=target_version_id,
        actor_id=current_user.id,
        scope_manifest=json.dumps({"source": "manual", "group_ids": list(group_ids), "changes_count": len(new_schedules)})
    )
    db.add(publication)
    await db.flush()
    if new_schedules:
        db.add_all(new_schedules)
        await db.flush()
    
    # Create snapshots
    after_by_group = {gid: [] for gid in group_ids}
    for s in new_schedules:
        after_by_group[s.group_id].append({
            "id": s.id,
            "day_of_week": s.day_of_week,
            "lesson_number": s.lesson_number,
            "week_type": s.week_type,
            "subject_id": s.subject_id,
            "teacher_id": s.teacher_id,
            "room": s.room_override
        })
        
    for gid in group_ids:
        snap = SchedulePublicationSnapshot(
            publication_id=publication.id,
            group_id=gid,
            before_data=json.dumps({"slots": before_by_group[gid]}),
            after_data=json.dumps({"slots": after_by_group.get(gid, [])})
        )
        db.add(snap)

    if group_ids:
        await reconcile_notes_after_publish(db, list(group_ids), current_user.id)
        await db.flush()

    draft.status = "published"
    await db.commit()
    
    return {"status": "published", "publication_id": publication.id}
