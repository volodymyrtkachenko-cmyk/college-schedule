"""Audit all rows of a dated operation in the same transaction as its changes."""
from datetime import date
import re
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import event, select
from sqlalchemy.exc import IntegrityError

from app.models import ScheduleOverride as Slot, LessonOccurrenceNote, ImportedScheduleChange
from app.models.entities import DatedEdit
from app.services.lesson_notes import active_note
from app.services.versions import lock_versions
from app.services.projection import invalidate_projection_cache
from app.services import cache_rev


def cell(group, day, number):
    return select(Slot).where(Slot.group_id == group, Slot.date == day, Slot.lesson_number == number)


def snapshot(row):
    if row is None:
        return None
    return {key: value.isoformat() if isinstance(value, date) else value
            for key, value in row.items() if key not in ("group_id", "date", "lesson_number")}


class DatedAudit:
    def __init__(self, db, actor, action):
        self.db, self.actor, self.action = db, actor.name, action
        self.old = {}
        self.safe = True
        event.listen(db.sync_session, "before_flush", self.capture)

    def capture(self, session, *_):
        # Queries in move/swap handlers can autoflush, so capture each original only once.
        for obj in session.new | session.dirty | session.deleted:
            if isinstance(obj, (LessonOccurrenceNote, ImportedScheduleChange)):
                self.safe = False
            if isinstance(obj, Slot) and obj.lesson_number:
                key = obj.group_id, obj.date, obj.lesson_number
                if key not in self.old:
                    row = session.connection().execute(cell(*key)).mappings().first()
                    self.old[key] = snapshot(row)

    async def commit(self):
        db = self.db
        try:
            await db.flush()
        finally:
            event.remove(db.sync_session, "before_flush", self.capture)
        operation = uuid4().hex
        entries = []
        for key, before in self.old.items():
            after = snapshot((await db.execute(cell(*key).with_only_columns(*Slot.__table__.c))).mappings().first())
            if before == after:
                continue
            for state in (before, after):
                if state and re.search(r"@|https?:|www\.|zoom\.|google\.com", state.get("room") or "", re.I):
                    state["room"] = "🔒"
                    self.safe = False
            entries.append(DatedEdit(operation=operation, actor=self.actor, action=self.action,
                                     group_id=key[0], date=key[1], number=key[2],
                                     snapshot={"before": before, "after": after}))
        for entry in entries:
            entry.reversible = self.safe
            db.add(entry)
        await db.commit()


async def undo_edit(db, actor, operation):
    await lock_versions(db)
    edits = (await db.scalars(select(DatedEdit).where(DatedEdit.operation == operation)
                              .order_by(DatedEdit.id).with_for_update())).all()
    if not edits:
        raise HTTPException(404, "Запис не знайдено")
    pairs = []
    for edit in edits:
        group, day, number = edit.group_id, edit.date, edit.number
        newer = await db.scalar(select(DatedEdit.id).where(
            DatedEdit.group_id == group, DatedEdit.date == day, DatedEdit.number == number, DatedEdit.id > edit.id
        ).limit(1))
        current = await db.scalar(cell(group, day, number).with_for_update())
        actual = snapshot({c.name: getattr(current, c.name) for c in Slot.__table__.columns}) if current else None
        if not edit.reversible or newer or actual != edit.snapshot["after"]:
            raise HTTPException(409, "Стан змінився або операція має пов’язані записи. Оновіть історію.")
        imported = await db.scalar(select(ImportedScheduleChange.id).where(
            ImportedScheduleChange.group_id == group, ImportedScheduleChange.date == day,
            ImportedScheduleChange.lesson_number == number, ImportedScheduleChange.is_published.is_(True)
        ).limit(1))
        if imported or await active_note(db, group, day, number):
            raise HTTPException(409, "Є пов’язані примітки чи імпорт. Перевірте пару в редакторі.")
        pairs.append((edit, current))

    audit = DatedAudit(db, actor, f"Відновлення №{edits[0].id}")
    for edit, current in pairs:
        edit.reversible = False
        previous = edit.snapshot["before"]
        if previous is None:
            await db.delete(current)
            continue
        if not current:
            current = Slot(group_id=edit.group_id, date=edit.date, lesson_number=edit.number)
            db.add(current)
        for key, value in previous.items():
            if key != "id":
                setattr(current, key, date.fromisoformat(value) if key == "moved_to_date" and value else value)
    groups = {edit.group_id for edit in edits}
    try:
        await audit.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(409, "Попередні дані більше недоступні") from None
    for group in groups:
        invalidate_projection_cache(group)
    cache_rev.bump(groups)
    return {"restored": len(edits)}
