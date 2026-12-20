"""Classroom access verification and schedule content sanitization."""
import logging
import re
import secrets
from typing import Optional, Sequence
from fastapi import Request
from sqlalchemy import select, or_, func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.config import settings
from app.models import ClassroomCredential, GroupStudent, User
from app.core.rate_limit import get_real_client_ip
from app.core.security import decode_token, is_token_blocklisted, verify_classroom_session_token
from app.services.classroom.parser import BARE_MEET_RE, ZOOM_ID_RE

import time as _time

logger = logging.getLogger(__name__)

# Regex to match video conference and classroom URLs in note/room
MEETING_URL_RE = re.compile(
    r"https?://(?:meet\.google\.com|(?:[a-z0-9-]+\.)*zoom\.us|teams\.microsoft\.com|teams\.live\.com)/[^\s<>\"')|]+",
    re.IGNORECASE,
)
ZOOM_PASS_RE = re.compile(
    r"(?:Код(?:\s+доступ[уае]|\s+конференці[їі])?|Passcode|Пароль(?:\s+конференці[їі])?)\s*[:\-]?\s*([A-Za-z0-9_.\-]+)",
    re.IGNORECASE,
)

_ACCESS_CACHE: dict[tuple, tuple[float, bool]] = {}
_ACCESS_CACHE_TTL = 300.0  # 5 minutes
_ACCESS_CACHE_MAX = 1000
_PIN_FAIL_WINDOW = 60.0
_PIN_FAIL_MAX = 15
_PIN_FAIL_TRACKER: dict[str, list[float]] = {}


# Anonymous /api/classroom/groups/{id}/status answers carry no personal data (see diagnostics),
# so one copy per group can serve every guest for a few seconds. This removes ~6 DB round trips
# from the most frequent request on the "homework" screen.
GUEST_STATUS_TTL = 10.0
_GUEST_STATUS_CACHE: dict[int, tuple[float, tuple, dict]] = {}


def get_cached_guest_status(group_id: int, revision: tuple) -> Optional[dict]:
    hit = _GUEST_STATUS_CACHE.get(group_id)
    if hit is None or hit[1] != revision or (_time.monotonic() - hit[0]) >= GUEST_STATUS_TTL:
        return None
    return dict(hit[2])


def store_guest_status(group_id: int, revision: tuple, payload: dict) -> None:
    if len(_GUEST_STATUS_CACHE) >= _ACCESS_CACHE_MAX:
        _GUEST_STATUS_CACHE.clear()
    _GUEST_STATUS_CACHE[group_id] = (_time.monotonic(), revision, dict(payload))


def invalidate_classroom_access_cache(group_id: Optional[int] = None) -> None:
    if group_id is None:
        _GUEST_STATUS_CACHE.clear()
    else:
        _GUEST_STATUS_CACHE.pop(group_id, None)
    if group_id is None:
        _ACCESS_CACHE.clear()
        return
    stale = [k for k in _ACCESS_CACHE if k[0] == group_id]
    for k in stale:
        _ACCESS_CACHE.pop(k, None)


async def check_teacher_access(
    db: AsyncSession,
    request: Optional[Request] = None,
    group_id: Optional[int] = None,
) -> bool:
    """
    Checks if the requester is an authorized teacher or admin:
    - User has valid active non-revoked JWT (admin/teacher for any group, editor only for allowed_groups)
    - Request carries valid X-Teacher-Pin header matching configured teacher PIN
    """
    if request is None:
        return False

    # 1. Staff / Admin JWT
    auth_header = request.headers.get("authorization")
    if auth_header and auth_header.lower().startswith("bearer "):
        token = auth_header.split(" ", 1)[1].strip()
        try:
            payload = decode_token(token, "access")
            if not await is_token_blocklisted(db, payload.get("jti")):
                sub = payload.get("sub")
                u = None
                if sub is not None:
                    if str(sub).isdigit():
                        u = await db.scalar(
                            select(User)
                            .options(selectinload(User.allowed_groups))
                            .where(User.id == int(sub))
                        )
                    else:
                        u = await db.scalar(
                            select(User)
                            .options(selectinload(User.allowed_groups))
                            .where(User.username == str(sub))
                        )
                if u is not None and u.is_active:
                    if payload.get("session_version") == getattr(u, "session_version", 1):
                        if u.role in ("admin", "teacher"):
                            return True
                        if u.role == "editor" and group_id is not None:
                            if any(g.id == group_id for g in (u.allowed_groups or [])):
                                return True
        except Exception:
            pass

    # 2. Teacher PIN (header only, with per-IP failed attempt throttle)
    provided_pin = request.headers.get("x-teacher-pin")
    if provided_pin:
        client_ip = get_real_client_ip(request)
        now_mono = _time.monotonic()
        recent_fails = [t for t in _PIN_FAIL_TRACKER.get(client_ip, []) if now_mono - t < _PIN_FAIL_WINDOW]
        if len(recent_fails) >= _PIN_FAIL_MAX:
            return False

        from app.services.settings import settings_service
        expected_pin = (await settings_service.get_teacher_pin(db) or "").strip()
        if expected_pin and secrets.compare_digest(provided_pin.strip().encode(), expected_pin.encode()):
            _PIN_FAIL_TRACKER.pop(client_ip, None)
            return True

        recent_fails.append(now_mono)
        if len(_PIN_FAIL_TRACKER) >= _ACCESS_CACHE_MAX:
            _PIN_FAIL_TRACKER.clear()
        _PIN_FAIL_TRACKER[client_ip] = recent_fails

    return False


async def _lookup_member_in_group(
    db: AsyncSession,
    group_id: int,
    classroom_uid: Optional[str],
    classroom_email: Optional[str],
) -> bool:
    cred_conditions = [ClassroomCredential.group_id == group_id, ClassroomCredential.is_active.is_(True)]
    match_conditions = []
    if classroom_uid:
        match_conditions.append(ClassroomCredential.google_user_id == classroom_uid)
    if classroom_email and classroom_email != "підключено":
        match_conditions.append(func.lower(ClassroomCredential.email) == classroom_email)

    if match_conditions:
        cred = await db.scalar(
            select(ClassroomCredential.id).where(
                *cred_conditions,
                or_(*match_conditions)
            ).limit(1)
        )
        if cred:
            return True

    student_conditions = [GroupStudent.group_id == group_id]
    student_match = []
    if classroom_uid:
        student_match.append(GroupStudent.classroom_user_id == classroom_uid)
    if classroom_email and classroom_email != "підключено":
        student_match.append(func.lower(GroupStudent.email) == classroom_email)

    if student_match:
        student = await db.scalar(
            select(GroupStudent.id).where(
                *student_conditions,
                or_(*student_match)
            ).limit(1)
        )
        if student:
            return True

    return False


async def check_classroom_group_access(
    db: AsyncSession,
    group_id: int | None,
    request: Optional[Request] = None,
) -> bool:
    """
    Checks if the requester has authorized access to group_id's online meetings and classroom tasks.
    Returns True if:
    - User is an authorized teacher or admin (via Teacher PIN or JWT)
    - Request carries a valid signed X-Classroom-Session header belonging to group_id (never a query
      parameter: URLs are written to router and proxy logs)
    - (When CLASSROOM_LEGACY_AUTH=true) Request carries legacy X-Classroom-User-Id or X-Classroom-Email
      that belongs to group_id in ClassroomCredential or GroupStudent (logged at WARNING level)
    """
    if request is None:
        return False

    # 1. Check for teacher PIN or staff / admin JWT
    if await check_teacher_access(db, request, group_id=group_id):
        return True

    if not group_id:
        return False

    now_mono = _time.monotonic()

    # 2. Check signed Classroom session token (verified identity)
    raw_session_token = (
        request.headers.get("x-classroom-session")
    )
    if raw_session_token:
        verified = verify_classroom_session_token(raw_session_token)
        if verified:
            v_uid = verified.get("google_user_id")
            v_email = verified.get("email")
            v_gid = verified.get("group_id")
            cache_key = (group_id, v_uid, v_email, "verified")
            cached = _ACCESS_CACHE.get(cache_key)
            if cached is not None and (now_mono - cached[0]) < _ACCESS_CACHE_TTL:
                return cached[1]

            is_member = await _lookup_member_in_group(db, group_id, v_uid, v_email)
            if not is_member and v_gid is not None and int(v_gid) == int(group_id) and (v_uid or v_email):
                is_member = True

            if len(_ACCESS_CACHE) >= _ACCESS_CACHE_MAX:
                _ACCESS_CACHE.clear()
            _ACCESS_CACHE[cache_key] = (now_mono, is_member)
            if is_member:
                return True

    # 3. Legacy fallback: unverified X-Classroom-User-Id / X-Classroom-Email
    classroom_uid = (
        request.headers.get("x-classroom-user-id")
    )
    classroom_email = (
        request.headers.get("x-classroom-email")
    )
    if classroom_email:
        classroom_email = classroom_email.strip().lower()
    if classroom_uid:
        classroom_uid = classroom_uid.strip()

    if not classroom_uid and not classroom_email:
        return False

    if not settings.classroom_legacy_auth:
        logger.warning(
            "Classroom legacy auth rejected (CLASSROOM_LEGACY_AUTH=false): group_id=%s uid=%s email=%s",
            group_id,
            classroom_uid,
            classroom_email,
        )
        return False

    logger.warning(
        "Classroom legacy auth used (unverified header/query): group_id=%s uid=%s email=%s",
        group_id,
        classroom_uid,
        classroom_email,
    )

    cache_key = (group_id, classroom_uid, classroom_email)
    cached = _ACCESS_CACHE.get(cache_key)
    if cached is not None and (now_mono - cached[0]) < _ACCESS_CACHE_TTL:
        return cached[1]

    result = await _lookup_member_in_group(db, group_id, classroom_uid, classroom_email)
    if len(_ACCESS_CACHE) >= _ACCESS_CACHE_MAX:
        _ACCESS_CACHE.clear()
    _ACCESS_CACHE[cache_key] = (now_mono, result)
    return result


def sanitize_note_for_guest(note: Optional[str]) -> tuple[Optional[str], bool]:
    """
    Strips raw meeting URLs, passwords, and [TASK] lines from note for unauthorized users,
    replacing meeting URLs with a protected marker [🔒 Онлайн].
    Returns (sanitized_note, had_meeting).
    """
    if not note:
        return None, False

    lines = note.split("\n")
    sanitized_lines = []
    had_meeting = False

    for line in lines:
        stripped = line.strip()
        # Remove [TASK] lines for guests
        if stripped.startswith("[TASK]"):
            continue
        # Check meeting URLs
        if MEETING_URL_RE.search(line):
            had_meeting = True
            def _sub_repl(match: re.Match) -> str:
                target_url = match.group(0).lower()
                if "meet.google.com" in target_url:
                    return "[🔒 Онлайн: Meet]"
                elif "zoom.us" in target_url:
                    return "[🔒 Онлайн: Zoom]"
                elif "teams." in target_url:
                    return "[🔒 Онлайн: Teams]"
                return "[🔒 Онлайн]"
            line = MEETING_URL_RE.sub(_sub_repl, line)
        # Remove zoom passcode lines
        if ZOOM_PASS_RE.search(line):
            line = ZOOM_PASS_RE.sub("", line)
            line = re.sub(r"\|\s*\|", "|", line)
            line = re.sub(r"^\s*[|—–-]+\s*|\s*[|—–-]+\s*$", "", line)
            line = re.sub(r"\s{2,}", " ", line).strip()
        if ZOOM_ID_RE.search(line):
            had_meeting = True
            line = ZOOM_ID_RE.sub("[🔒 Онлайн: Zoom]", line)
        if BARE_MEET_RE.search(line):
            had_meeting = True
            line = BARE_MEET_RE.sub("[🔒 Онлайн: Meet]", line)
        if line.strip():
            sanitized_lines.append(line)

    result = "\n".join(sanitized_lines).strip()
    return (result if result else None), had_meeting


def sanitize_room_for_guest(room: Optional[str]) -> tuple[Optional[str], bool]:
    """If room contains meeting URL or bare meeting code, replace it with 'Онлайн'."""
    if not room:
        return None, False
    if MEETING_URL_RE.search(room) or BARE_MEET_RE.search(room) or ZOOM_ID_RE.search(room):
        return "Онлайн", True
    return room, False
