import json
from datetime import timezone

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import select, func, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rate_limit import limiter
from app.core.security import require_roles
from app.database import get_db
from app.models import Group, Setting, Subject, Teacher
from app.models.entities import ClassroomCredential, DatedEdit
from app.models.push import PushDevice
from app.services.edit_history import undo_edit
from app.services.health_checks import readiness
from app.services.push import public_key

router = APIRouter(prefix="/health", tags=["health"])
admin = require_roles("admin")


@router.get("")
@router.get("/")
async def health_check():
    """Liveness: процес живий. БД не чіпає (для частих пінгів)."""
    return {"status": "ok"}


@router.get("/ready")
@limiter.limit("60/minute")
async def readiness_check(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    """Readiness: БД, міграції, свіжість синку Classroom, імпорт, генерація, місце в БД.

    200 — ok або degraded (сайт працює, але щось потребує уваги); 503 — БД недоступна
    або схема відстає від коду. Відповідь кешується на 10 с.
    """
    body, code = await readiness(db)
    response.status_code = code
    response.headers["Cache-Control"] = "no-store"
    return body


@router.get("/ip")
async def get_test_ip(request: Request, _: object = Depends(admin)):
    return {
        "client_host": request.client.host if request.client else None,
        "x_forwarded_for": request.headers.get("x-forwarded-for"),
        "x_real_ip": request.headers.get("x-real-ip"),
    }


def iso(value):
    return (value if value.tzinfo else value.replace(tzinfo=timezone.utc)).isoformat() if value else None


@router.get("/system")
async def system_status(db: AsyncSession = Depends(get_db), _=Depends(admin)):
    data = dict((await db.execute(select(Setting.key, Setting.value).where(
        Setting.key.in_(["import_last_check_status", "push_last_tick"])))).all())
    try:
        last = json.loads(data.get("import_last_check_status", "{}"))
    except ValueError:
        last = {}
    synced = await db.scalar(select(func.max(ClassroomCredential.last_synced_at)))
    errors = await db.scalar(select(func.count()).select_from(ClassroomCredential).where(
        ClassroomCredential.is_active.is_(True), ClassroomCredential.last_error.is_not(None)))
    from app.analytics import operations_summary
    metrics = operations_summary()
    names = dict((await db.execute(select(Group.id, Group.name).where(
        Group.id.in_([gid for gid, _ in metrics["popular"]])))).all())
    metrics["popular"] = [{"name": names[gid], "count": count}
                          for gid, count in metrics["popular"] if gid in names]
    return {"metrics": metrics, "push": bool(public_key()), "tick": data.get("push_last_tick"),
            "devices": await db.scalar(select(func.count()).select_from(PushDevice)),
            "classroom": iso(synced), "errors": errors, "checked": last.get("checked_at"),
            "status": last.get("status")}


@router.get("/edits")
async def history(before: int | None = None, db: AsyncSession = Depends(get_db), _=Depends(admin)):
    query = select(DatedEdit.operation, func.min(DatedEdit.id).label("first")).group_by(DatedEdit.operation)
    if before is not None:
        query = query.having(func.min(DatedEdit.id) < before)
    ops = (await db.execute(query.order_by(func.min(DatedEdit.id).desc()).limit(30))).all()
    if not ops:
        return []
    rows = (await db.scalars(select(DatedEdit).where(
        DatedEdit.operation.in_([op for op, _ in ops])).order_by(DatedEdit.id))).all()
    cells = [(r.group_id, r.date, r.number) for r in rows]
    keys = (DatedEdit.group_id, DatedEdit.date, DatedEdit.number)
    latest = {tuple(row[:3]): row[3] for row in (await db.execute(
        select(*keys, func.max(DatedEdit.id)).where(tuple_(*keys).in_(cells)).group_by(*keys))).all()}

    async def names(model):
        return dict((await db.execute(select(model.id, model.name))).all())

    groups, subjects, teachers = await names(Group), await names(Subject), await names(Teacher)

    def label(state):
        if not state:
            return "Без ручної зміни"
        if state["cancelled"]:
            return "Скасовано" if not state["moved_to_date"] else f"Перенесено на {state['moved_to_date']} №{state['moved_to_lesson']}"
        return " · ".join(filter(None, [subjects.get(state["subject_id"]), teachers.get(state["teacher_id"]),
                                         teachers.get(state["second_teacher_id"]), state["room"]])) or "Заміна"

    result = {}
    for row in rows:
        item = result.setdefault(row.operation, {"id": row.id, "operation": row.operation, "action": row.action,
            "author": row.actor, "created": iso(row.created), "reversible": True, "changes": []})
        if not row.reversible or latest[(row.group_id, row.date, row.number)] != row.id:
            item["reversible"] = False
        item["changes"].append({"group": groups.get(row.group_id, "—"), "date": row.date,
                                "number": row.number, "before": label(row.snapshot["before"]),
                                "after": label(row.snapshot["after"])})
    return [result[op] for op, _ in ops]


@router.post("/edits/{operation}/restore")
async def restore(operation: str, db: AsyncSession = Depends(get_db), actor=Depends(admin)):
    return await undo_edit(db, actor, operation)
