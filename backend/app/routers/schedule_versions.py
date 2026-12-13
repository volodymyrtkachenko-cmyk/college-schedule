from datetime import date, datetime
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select, insert, update, delete, func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload
from app.database import get_db
from app.models.entities import ScheduleVersion, Schedule, User, SchedulePublication, ScheduleOverride
from app.core.security import require_roles
from app.schemas.schedule_versions import (
    PublicationResponse,
    ScheduleVersionBase,
    ScheduleVersionCreate,
    ScheduleVersionResponse,
    ScheduleVersionUpdate,
    VersionName,
)
from app.services.versions import lock_versions

router = APIRouter(prefix="/schedule-versions", tags=["Schedule Versions"])

async def require_no_overlap(db: AsyncSession, data: ScheduleVersionBase, exclude_id=None):
    if not data.is_active:
        return
    query = select(ScheduleVersion.id).where(
        ScheduleVersion.is_active.is_(True),
        ScheduleVersion.valid_from <= data.valid_until,
        ScheduleVersion.valid_until >= data.valid_from,
    )
    if exclude_id is not None:
        query = query.where(ScheduleVersion.id != exclude_id)
    overlap = await db.scalar(query.limit(1))
    if overlap is not None:
        raise HTTPException(409, detail={"code": "active_version_overlap", "version_id": overlap})

async def commit_version_change(db: AsyncSession):
    try:
        await db.commit()
    except IntegrityError as exc:
        await db.rollback()
        raise HTTPException(409, detail={"code": "version_constraint_conflict"}) from exc

@router.get("", response_model=list[ScheduleVersionResponse])
async def list_versions(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_roles("admin", "editor")),
):
    subq = (
        select(Schedule.version_id, func.count(Schedule.id).label("count"))
        .where(Schedule.version_id.is_not(None))
        .group_by(Schedule.version_id)
        .subquery()
    )
    stmt = (
        select(ScheduleVersion, func.coalesce(subq.c.count, 0))
        .outerjoin(subq, ScheduleVersion.id == subq.c.version_id)
        .order_by(ScheduleVersion.valid_from.desc(), ScheduleVersion.id.desc())
    )
    rows = (await db.execute(stmt)).all()
    results = []
    for version, count in rows:
        resp = ScheduleVersionResponse.model_validate(version)
        resp.lessons_count = int(count)
        results.append(resp)
    return results

@router.post("", response_model=ScheduleVersionResponse, status_code=201)
async def create_version(data: ScheduleVersionCreate, db: AsyncSession = Depends(get_db),
                         _: User = Depends(require_roles("admin"))):
    await lock_versions(db)
    await require_no_overlap(db, data)
    version = ScheduleVersion(**data.model_dump())
    db.add(version)
    await commit_version_change(db)
    await db.refresh(version)
    resp = ScheduleVersionResponse.model_validate(version)
    resp.lessons_count = 0
    return resp

@router.patch("/{version_id}", response_model=ScheduleVersionResponse)
async def update_version(version_id: int, data: ScheduleVersionUpdate,
                         db: AsyncSession = Depends(get_db),
                         _: User = Depends(require_roles("admin"))):
    await lock_versions(db)
    version = await db.scalar(select(ScheduleVersion).where(
        ScheduleVersion.id == version_id
    ).with_for_update())
    if version is None:
        raise HTTPException(404, "Версію розкладу не знайдено")
    merged = {key: getattr(version, key) for key in ("name", "valid_from", "valid_until", "is_active")}
    merged.update(data.model_dump(exclude_unset=True))
    try:
        validated = ScheduleVersionBase.model_validate(merged)
    except ValidationError as exc:
        raise HTTPException(422, detail=exc.errors(include_input=False, include_context=False)) from exc
    await require_no_overlap(db, validated, exclude_id=version.id)
    for key, value in validated.model_dump().items():
        setattr(version, key, value)
    await commit_version_change(db)
    await db.refresh(version)
    target_count = await db.scalar(
        select(func.count()).select_from(Schedule).where(Schedule.version_id == version_id)
    )
    resp = ScheduleVersionResponse.model_validate(version)
    resp.lessons_count = int(target_count or 0)
    return resp

@router.delete("/{version_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_version(version_id: int, force: bool = False, db: AsyncSession = Depends(get_db),
                         _: User = Depends(require_roles("admin"))):
    await lock_versions(db)
    version = await db.get(ScheduleVersion, version_id)
    if version is None:
        raise HTTPException(404, "Версію розкладу не знайдено")
    if version.is_active and not force:
        raise HTTPException(409, detail={
            "code": "version_delete_requires_data_policy",
            "msg": "Активну версію розкладу не можна видалити цією операцією. Спочатку деактивуйте її або призначте активною іншу версію.",
        })
    schedule_subquery = select(Schedule.id).where(Schedule.version_id == version_id)
    await db.execute(
        update(ScheduleOverride)
        .where(ScheduleOverride.schedule_id.in_(schedule_subquery))
        .values(schedule_id=None)
    )
    await db.execute(delete(Schedule).where(Schedule.version_id == version_id))
    await db.execute(delete(SchedulePublication).where(SchedulePublication.version_id == version_id))
    await db.delete(version)
    await commit_version_change(db)

@router.post("/{version_id}/clear-schedule")
async def clear_version_schedule(version_id: int, db: AsyncSession = Depends(get_db),
                                 _: User = Depends(require_roles("admin"))):
    await lock_versions(db)
    version = await db.get(ScheduleVersion, version_id)
    if version is None:
        raise HTTPException(404, "Версію розкладу не знайдено")
    schedule_subquery = select(Schedule.id).where(Schedule.version_id == version_id)
    await db.execute(
        update(ScheduleOverride)
        .where(ScheduleOverride.schedule_id.in_(schedule_subquery))
        .values(schedule_id=None)
    )
    res = await db.execute(delete(Schedule).where(Schedule.version_id == version_id))
    deleted_count = res.rowcount
    await commit_version_change(db)
    return {"status": "cleared", "count": deleted_count}

@router.post("/{version_id}/clone-from/{source_version_id}")
async def clone_version_schedule(version_id: int, source_version_id: int,
                                 overwrite: bool = False,
                                 db: AsyncSession = Depends(get_db),
                                 _: User = Depends(require_roles("admin"))):
    if source_version_id < 0:
        raise HTTPException(422, "source_version_id must be non-negative")
    if version_id == source_version_id:
        raise HTTPException(409, detail={"code": "clone_self"})
    await lock_versions(db)
    target = await db.get(ScheduleVersion, version_id)
    if target is None:
        raise HTTPException(404, "Цільову версію розкладу не знайдено")
    if source_version_id != 0 and await db.get(ScheduleVersion, source_version_id) is None:
        raise HTTPException(404, "Версію-джерело не знайдено")
    target_count = await db.scalar(select(func.count()).select_from(Schedule).where(Schedule.version_id == version_id))
    if target_count and not overwrite:
        raise HTTPException(409, detail={
            "code": "clone_target_not_empty",
            "msg": "Ціль містить заняття. Перезапис потребує preview та mapping ручних змін; мовчазне очищення заборонено.",
        })
    source_filter = Schedule.version_id == source_version_id if source_version_id else Schedule.version_id.is_(None)
    rows = list((await db.scalars(select(Schedule).where(source_filter))).all())
    if not rows:
        raise HTTPException(409, detail={"code": "clone_source_empty"})
    if target_count and overwrite:
        schedule_subquery = select(Schedule.id).where(Schedule.version_id == version_id)
        await db.execute(
            update(ScheduleOverride)
            .where(ScheduleOverride.schedule_id.in_(schedule_subquery))
            .values(schedule_id=None)
        )
        await db.execute(delete(Schedule).where(Schedule.version_id == version_id))
    fields = ("group_id", "teacher_id", "second_teacher_id", "subject_id", "stream_id",
              "day_of_week", "lesson_number", "week_type", "is_active", "is_replacement", "room_override")
    values = [{**{key: getattr(row, key) for key in fields}, "version_id": version_id} for row in rows]
    await db.execute(insert(Schedule), values)
    await commit_version_change(db)
    return {"status": "cloned", "count": len(values)}

@router.post("/publications/{publication_id}/revert")
async def revert_publication(
    publication_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles("admin", "editor")),
):
    from app.models.entities import (
        SchedulePublication,
        SchedulePublicationSnapshot,
        ImportedScheduleChange,
        Schedule,
    )
    from app.services.notes_reconciliation import reconcile_notes_after_publish
    import json

    await lock_versions(db)
    pub = await db.get(SchedulePublication, publication_id)
    if not pub:
        raise HTTPException(status_code=404, detail="Публікацію не знайдено")
    if pub.is_reverted:
        raise HTTPException(status_code=400, detail="Ця публікація вже скасована")

    # Забороняємо відкат старої публікації, якщо після неї є новіші активні публікації в цій же версії
    newer_active = await db.scalar(
        select(SchedulePublication.id)
        .where(
            SchedulePublication.version_id == pub.version_id
            if pub.version_id is not None
            else SchedulePublication.version_id.is_(None),
            SchedulePublication.is_reverted.is_(False),
            SchedulePublication.id > pub.id,
        )
        .limit(1)
    )
    if newer_active is not None:
        raise HTTPException(
            status_code=409,
            detail=f"Спочатку скасуйте новішу публікацію (#{newer_active}). Відкат можливий лише послідовно.",
        )

    snapshots = (
        await db.scalars(
            select(SchedulePublicationSnapshot).where(
                SchedulePublicationSnapshot.publication_id == publication_id
            )
        )
    ).all()
    group_ids = [snap.group_id for snap in snapshots]

    if user.role == "editor":
        u = await db.scalar(
            select(User).options(selectinload(User.allowed_groups)).where(User.id == user.id)
        )
        allowed = {g.id for g in u.allowed_groups} if u else set()
        if not set(group_ids).issubset(allowed):
            raise HTTPException(status_code=403, detail="Немає доступу до груп цієї публікації")

    pub.is_reverted = True

    await db.execute(
        update(ImportedScheduleChange)
        .where(ImportedScheduleChange.publication_id == publication_id)
        .values(is_published=False)
    )

    slot_snapshots = [s for s in snapshots if s.before_data and '"slots"' in s.before_data]
    if slot_snapshots:
        slot_group_ids = sorted({s.group_id for s in slot_snapshots})
        version_cond = (
            Schedule.version_id == pub.version_id
            if pub.version_id is not None
            else Schedule.version_id.is_(None)
        )
        from app.models.entities import ScheduleOverride
        sched_id_subq = select(Schedule.id).where(Schedule.group_id.in_(slot_group_ids), version_cond)
        await db.execute(
            update(ScheduleOverride)
            .where(ScheduleOverride.schedule_id.in_(sched_id_subq))
            .values(schedule_id=None)
        )
        await db.execute(
            delete(Schedule).where(Schedule.group_id.in_(slot_group_ids), version_cond)
        )

        for snap in slot_snapshots:
            before = json.loads(snap.before_data)
            for slot in before.get("slots", []):
                if not slot.get("subject_id"):
                    continue
                db.add(
                    Schedule(
                        group_id=snap.group_id,
                        day_of_week=slot["day_of_week"],
                        lesson_number=slot["lesson_number"],
                        week_type=slot["week_type"],
                        subject_id=slot["subject_id"],
                        teacher_id=slot.get("teacher_id"),
                        second_teacher_id=slot.get("second_teacher_id"),
                        stream_id=slot.get("stream_id"),
                        is_replacement=slot.get("is_replacement", False),
                        room_override=slot.get("room"),
                        version_id=pub.version_id,
                        is_active=True,
                    )
                )
        await db.flush()
        await reconcile_notes_after_publish(db, set(slot_group_ids), user.id)

    # Dismiss notification if it was for this publication
    try:
        from app.services.settings import settings_service
        notif_raw = await settings_service.get(db, "import_latest_notification")
        if notif_raw:
            notif = json.loads(notif_raw)
            if notif.get("publication_id") == publication_id:
                notif["dismissed"] = True
                await settings_service.set(db, "import_latest_notification", json.dumps(notif))
    except Exception:
        pass

    await db.commit()
    return {"message": "Публікацію успішно скасовано"}

from typing import List


@router.get("/publications", response_model=List[PublicationResponse])
async def get_publications(
    limit: int = 50,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles("admin", "editor"))
):
    from app.models.entities import SchedulePublication, SchedulePublicationSnapshot
    import json

    allowed_groups: set[int] | None = None
    if user.role == "editor":
        u = await db.scalar(
            select(User).options(selectinload(User.allowed_groups)).where(User.id == user.id)
        )
        allowed_groups = {g.id for g in u.allowed_groups} if u else set()
        if not allowed_groups:
            return []
        pub_ids_subq = (
            select(SchedulePublicationSnapshot.publication_id)
            .where(SchedulePublicationSnapshot.group_id.in_(allowed_groups))
            .distinct()
        )
        stmt = (
            select(SchedulePublication)
            .where(SchedulePublication.id.in_(pub_ids_subq))
            .order_by(SchedulePublication.timestamp.desc())
            .limit(limit)
        )
    else:
        stmt = (
            select(SchedulePublication)
            .order_by(SchedulePublication.timestamp.desc())
            .limit(limit)
        )

    publications = (await db.scalars(stmt)).all()
    ids = {p.actor_id for p in publications if p.actor_id is not None}
    authors = {}
    if ids and user.role == "admin":
        authors = dict((await db.execute(select(User.id, User.name).where(User.id.in_(ids)))).all())

    result = []
    for p in publications:
        source = "manual"
        changes_count = 0
        try:
            scope = json.loads(p.scope_manifest or "{}")
            source = scope.get("source") or ("auto" if p.actor_id is None else "manual")
            changes_count = int(scope.get("changes_count") or 0)
        except Exception:
            source = "auto" if p.actor_id is None else "manual"
        result.append(
            PublicationResponse(
                id=p.id,
                version_id=p.version_id,
                actor_id=p.actor_id,
                actor_name=authors.get(p.actor_id),
                timestamp=p.timestamp,
                scope_manifest=p.scope_manifest,
                is_reverted=p.is_reverted,
                source=source,
                changes_count=changes_count,
            )
        )
    return result

@router.get("/publications/{publication_id}/changes")
async def get_publication_changes(
    publication_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_roles("admin", "editor")),
):
    from app.models.entities import (
        SchedulePublication,
        SchedulePublicationSnapshot,
        ImportedScheduleChange,
        Group,
    )
    from sqlalchemy.orm import joinedload
    import json

    pub = await db.get(SchedulePublication, publication_id)
    if not pub:
        raise HTTPException(status_code=404, detail="Публікацію не знайдено")

    allowed_groups: set[int] | None = None
    if user.role == "editor":
        u = await db.scalar(
            select(User).options(selectinload(User.allowed_groups)).where(User.id == user.id)
        )
        allowed_groups = {g.id for g in u.allowed_groups} if u else set()

    snapshots_stmt = (
        select(SchedulePublicationSnapshot)
        .where(SchedulePublicationSnapshot.publication_id == publication_id)
        .order_by(SchedulePublicationSnapshot.date, SchedulePublicationSnapshot.lesson_number)
    )
    snapshots = (await db.scalars(snapshots_stmt)).all()
    if allowed_groups is not None:
        if snapshots and not any(s.group_id in allowed_groups for s in snapshots):
            raise HTTPException(status_code=403, detail="Немає доступу до груп цієї публікації")
        snapshots = [s for s in snapshots if s.group_id in allowed_groups]

    groups = {g.id: g.name for g in (await db.scalars(select(Group))).all()}
    changes = []

    for s in snapshots:
        group_name = groups.get(s.group_id, f"Група #{s.group_id}")
        before_obj = json.loads(s.before_data or "{}")
        after_obj = json.loads(s.after_data or "{}")

        if s.date is not None:
            is_swap = bool(
                after_obj.get("is_swap")
                or after_obj.get("change_type") == "swap"
                or "Перестановка" in (after_obj.get("summary") or "")
            )
            change_type = after_obj.get("change_type") or ("swap" if is_swap else "substitution")
            changes.append({
                "group_id": s.group_id,
                "group_name": group_name,
                "date": s.date.isoformat(),
                "lesson_number": s.lesson_number,
                "kind": after_obj.get("kind", "substitution"),
                "change_type": change_type,
                "is_swap": is_swap,
                "before": before_obj.get("summary") or before_obj.get("text") or "—",
                "after": after_obj.get("summary") or after_obj.get("text") or "—",
            })
        elif "slots" in before_obj or "slots" in after_obj:
            b_slots = before_obj.get("slots", [])
            a_slots = after_obj.get("slots", [])
            changes.append({
                "group_id": s.group_id,
                "group_name": group_name,
                "date": None,
                "lesson_number": None,
                "kind": "base_slots",
                "change_type": "base_slots",
                "is_swap": False,
                "before": f"{len(b_slots)} пар у базовому розкладі",
                "after": f"{len(a_slots)} пар у новому розкладі",
            })

    if not changes:
        # Fallback to ImportedScheduleChange
        import_changes_stmt = (
            select(ImportedScheduleChange)
            .where(ImportedScheduleChange.publication_id == publication_id)
            .options(
                joinedload(ImportedScheduleChange.subject),
                joinedload(ImportedScheduleChange.teacher),
            )
            .order_by(ImportedScheduleChange.date, ImportedScheduleChange.lesson_number)
        )
        if allowed_groups is not None:
            import_changes_stmt = import_changes_stmt.where(ImportedScheduleChange.group_id.in_(allowed_groups))
        import_changes = (await db.scalars(import_changes_stmt)).all()
        for ic in import_changes:
            group_name = groups.get(ic.group_id, f"Група #{ic.group_id}")
            subj_name = ic.subject.name if ic.subject else ""
            teach_name = ic.teacher.name if ic.teacher else ""
            room_str = f", ауд. {ic.room_override}" if ic.room_override else ""
            after_str = "Скасовано" if ic.kind == "cancelled" else f"{subj_name} ({teach_name}{room_str})".strip()
            is_swap = bool(ic.is_same_day_swap or ic.change_type == "swap")
            changes.append({
                "group_id": ic.group_id,
                "group_name": group_name,
                "date": ic.date.isoformat(),
                "lesson_number": ic.lesson_number,
                "kind": ic.kind,
                "change_type": ic.change_type or ("swap" if is_swap else "substitution"),
                "is_swap": is_swap,
                "before": "Базовий розклад",
                "after": after_str,
            })

    # Sort changes by group name first, then date, then lesson number
    changes.sort(key=lambda c: (
        c.get("group_name") or "",
        c.get("date") or "",
        c.get("lesson_number") or 0,
    ))

    return changes
