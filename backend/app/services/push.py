"""Opt-in Web Push for the published timetable and date-only reminders."""
import asyncio
import base64
from collections import defaultdict
from datetime import date, datetime, timedelta
from hashlib import sha256
import json
import logging
import re

import requests
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from py_vapid import Vapid
from pywebpush import webpush, WebPushException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from app.config import settings
from app.core.crypto import encrypt_token, decrypt_token
from app.core.time import now_local
from app.database import async_session_factory
from app.models import Group, Teacher
from app.models.push import PushDevice
from app.schemas.push import BrowserSubscription, PushRegistration
from app.services.bells import SHORTENED_BELL_TIMES, get_bell_times
from app.services.schedule import fetch_week_schedule
from app.services.settings import settings_service

logger = logging.getLogger(__name__)


def digest(value: str) -> str:
    return sha256(value.encode()).hexdigest()


def public_key() -> str | None:
    if not settings.vapid_private_key or not settings.vapid_subject:
        return None
    try:
        key = Vapid.from_string(settings.vapid_private_key).public_key
        raw = key.public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)
    except Exception as exc:
        # An optional delivery channel must not interrupt sync/import workers.
        logger.error("Invalid VAPID key (%s)", type(exc).__name__)
        return None
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


async def register(db, data: PushRegistration):
    model = Group if data.kind == "group" else Teacher
    if not await db.get(model, data.target):
        raise ValueError("Групу або викладача не знайдено")
    token_hash = digest(data.token)
    scope = f"{data.kind}:{data.target}"
    device = await db.get(PushDevice, token_hash, with_for_update=True)
    if not device:
        device = PushDevice(token_hash=token_hash)
        db.add(device)
    if device.scope != scope:
        device.history = {}
    elif (device.preferences or {}).get("subgroup") != data.preferences.subgroup:
        device.history = {k: v for k, v in device.history.items() if k not in ("days", "slots", "classes")}
    device.scope = scope
    device.preferences = data.preferences.model_dump(mode="json")
    device.subscription = encrypt_token(data.subscription.model_dump_json())
    device.endpoint_hash = digest(data.subscription.endpoint)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise ValueError("Підписка вже належить іншому пристрою або сеансу") from None


async def unregister(db, token: str):
    device = await db.get(PushDevice, digest(token), with_for_update=True)
    if device:
        await db.delete(device)
        await db.commit()


async def read_schedule(db, today: date):
    # Fetch once for the entire worker, irrespective of the number of devices.
    monday = today - timedelta(days=today.weekday())
    standard = await get_bell_times(db)
    short_days = await settings_service.get_shortened_dates_set(db)
    by_scope = defaultdict(lambda: defaultdict(list))
    dates = []
    for start in (monday, monday + timedelta(days=7)):
        _, days = await fetch_week_schedule(db, start)
        for offset in range(5):
            day = start + timedelta(days=offset)
            if not today <= day < today + timedelta(days=7):
                continue
            iso = day.isoformat()
            dates.append(iso)
            bells = SHORTENED_BELL_TIMES if day in short_days else standard
            for item in days.get(offset + 1, []):
                if item.is_cancelled:
                    continue
                time = item.time or "-".join(bells.get(item.lesson_number, ()))
                row = (item.lesson_number, time, item.subject_name, item.teacher_name,
                       item.room, item.group_id, item.is_replacement, item.event_title,
                       item.second_teacher_id, item.room,
                       getattr(item, "teacher_room", None), getattr(item, "second_teacher_room", None))
                by_scope[f"group:{item.group_id}"][iso].append(row)
                for teacher in {item.teacher_id, item.second_teacher_id} - {None}:
                    by_scope[f"teacher:{teacher}"][iso].append(row)
    return dates, by_scope


def for_subgroup(row, subgroup):
    if len(row) < 12:
        return row
    number, time, subject, teachers, room, group_id, replacement, event, second, override, first_room, second_room = row
    names = re.split(r"\s*[,/]\s*", teachers or "")
    if not subgroup or not (second or len(names) == 2):
        return row
    index = subgroup - 1
    rooms = re.split(r"\s*[,/;]\s*", re.sub(r"https?://\S+", "", override or room or "").strip())
    location = rooms[index if len(rooms) > 1 else 0] or (first_room, second_room)[index]
    # A generic replacement flag can describe only the other half of the class.
    return number, time, subject, names[index] if index < len(names) else "", location, group_id, event


def in_quiet_hours(minute, interval):
    if not interval:
        return False
    start, end = interval
    return start <= minute < end if start < end else minute >= start or minute < end


def schedule_changes(previous, current, before, after):
    """Only pair unambiguous moves within the overlapping delivery window."""
    changed = [(day, number) for day in current if day in previous
               for number in sorted(previous[day].keys() | current[day].keys(), key=int)
               if previous[day].get(number) != current[day].get(number)]
    gone, added = defaultdict(list), defaultdict(list)
    for day, number in changed:
        if number not in current[day] and number in before.get(day, {}):
            gone[before[day][number]].append((day, number))
        if number not in previous[day]:
            added[after[day][number]].append((day, number))

    def label(slot):
        day, number = slot
        return date.fromisoformat(day).strftime("%d.%m") + f" · №{number}"

    paired = set()
    for identity, old in gone.items():
        new = added[identity]
        if len(old) == len(new) == 1:
            paired.update([old[0], new[0]])
            yield f"Перенесено {label(old[0])} → {label(new[0])}."
    for day, number in changed:
        if (day, number) in paired:
            continue
        action = "додано" if number not in previous[day] else "прибрано" if number not in current[day] else "змінено"
        yield f"{label((day, number))} {action}."


def evaluate(device: PushDevice, now: datetime, dates: list[str], timetable: dict):
    """Compare only overlapping dates. A rolling horizon is not itself a change."""
    prefs = device.preferences
    today = now.date().isoformat()
    minute = now.hour * 60 + now.minute
    if in_quiet_hours(minute, prefs.get("quiet")):
        # Keep the last delivered baseline so overnight changes are summarized in the morning.
        return device.history, ""
    subgroup = prefs.get("subgroup") if (device.scope or "").startswith("group:") else None
    previous = device.history.get("slots", {})
    slots, classes = {}, {}
    sent = set(device.history.get("sent", [])) if device.history.get("date") == today else set()
    messages = []
    for day in dates:
        by_number = defaultdict(list)
        for row in timetable.get(day, []):
            by_number[str(row[0])].append(for_subgroup(row, subgroup))
        slots[day] = {number: digest(json.dumps(sorted(rows, key=str))) for number, rows in by_number.items()}
        # Keep only hashes of class identities, independent of room and time.
        classes[day] = {
            number: digest(json.dumps(sorted([(r[2:4], r[5:6]) for r in rows], key=str)))
            for number, rows in by_number.items()
        }
    if prefs["changes"]:
        messages.extend(schedule_changes(previous, slots, device.history.get("classes", {}), classes))
    lead = prefs["minutes"]
    for number, time, *_ in timetable.get(today, []):
        match = re.match(r"^(\d{1,2}):(\d{2})", time)
        if not match or not lead:
            continue
        hour, start_minute = map(int, match.groups())
        remaining = hour * 60 + start_minute - minute
        key = f"{number}-{hour}-{start_minute}"
        if 0 < remaining <= lead and key not in sent:
            sent.add(key)
            messages.append(f"Пара №{number} починається о {hour:02d}:{start_minute:02d}.")
    if today in prefs["deadlines"] and 540 <= minute < 1080 and "due" not in sent:
        sent.add("due")
        messages.append("На сьогодні є завдання. Перевірте свій план.")
    history = {"classes": classes, "slots": slots, "date": today, "sent": sorted(sent)}
    return history, " ".join(messages)


class ProviderSession(requests.Session):
    def post(self, url, **kwargs):
        return super().post(url, allow_redirects=False, **kwargs)


def deliver(encrypted: str, body: str, tag: str) -> int:
    info = BrowserSubscription.model_validate_json(decrypt_token(encrypted))
    try:
        with ProviderSession() as session:
            response = webpush(
                subscription_info=info.model_dump(),
                data=json.dumps({"body": body, "tag": tag}, ensure_ascii=False),
                vapid_private_key=settings.vapid_private_key,
                vapid_claims={"sub": settings.vapid_subject},
                timeout=6, ttl=120, requests_session=session,
            )
            return response.status_code
    except WebPushException as exc:
        if exc.response is None:
            raise
        return exc.response.status_code


async def tick():
    now = now_local()
    async with async_session_factory() as db:
        devices = (await db.scalars(select(PushDevice))).all()
        if not devices:
            return
        dates, schedule = await read_schedule(db, now.date())

    # Share the iterator between a small number of coroutines so a slow
    # provider cannot block every subscriber or exhaust the connection pool.
    pending = iter(devices)

    async def process_devices():
        for entry in pending:
            try:
                candidate, _ = evaluate(entry, now, dates, schedule.get(entry.scope, {}))
                if candidate != entry.history:
                    await update_device(entry.token_hash, dates, schedule)
            except Exception as exc:
                logger.warning("Push delivery failed (%s)", type(exc).__name__)

    await asyncio.gather(*(process_devices() for _ in range(min(3, len(devices)))))


async def update_device(token_hash: str, dates: list[str], schedule: dict):
    async with async_session_factory.begin() as db:
        # Recheck after locking so web and worker dynos cannot double-send.
        device = await db.scalar(select(PushDevice).where(
            PushDevice.token_hash == token_hash
        ).with_for_update(skip_locked=True))
        if not device:
            return
        history, body = evaluate(device, now_local(), dates, schedule.get(device.scope, {}))
        if body:
            tag = digest(json.dumps(history))[:24]
            status = await asyncio.to_thread(deliver, device.subscription, body, tag)
            if status in (404, 410):
                await db.delete(device)
                return
            if not 200 <= status < 300:
                logger.warning("Push provider returned %s", status)
                return
        device.history = history


async def push_loop():
    if not public_key():
        return
    while True:
        try:
            await tick()
        except Exception as exc:
            logger.warning("Push tick failed (%s)", type(exc).__name__)
        await asyncio.sleep(45)
