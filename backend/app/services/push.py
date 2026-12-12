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
                       item.room, item.group_id, item.is_replacement, item.event_title)
                by_scope[f"group:{item.group_id}"][iso].append(row)
                for teacher in {item.teacher_id, item.second_teacher_id} - {None}:
                    by_scope[f"teacher:{teacher}"][iso].append(row)
    return dates, by_scope


def evaluate(device: PushDevice, now: datetime, dates: list[str], timetable: dict):
    """Compare only overlapping dates. A rolling horizon is not itself a change."""
    prefs = device.preferences
    today = now.date().isoformat()
    minute = now.hour * 60 + now.minute
    previous = device.history.get("days", {})
    days = {day: digest(json.dumps(sorted(timetable.get(day, []), key=str))) for day in dates}
    sent = set(device.history.get("sent", [])) if device.history.get("date") == today else set()
    messages = []
    if prefs["changes"]:
        changed = [day for day in dates if day in previous and previous[day] != days[day]]
        if changed:
            labels = ", ".join(date.fromisoformat(d).strftime("%d.%m") for d in changed)
            messages.append(f"Оновлено розклад на {labels}.")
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
    history = {"days": days, "date": today, "sent": sorted(sent)}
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
