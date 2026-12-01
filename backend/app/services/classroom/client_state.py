"""Cross-device Classroom client state (LWW merge, pruning, and persistence)."""
from __future__ import annotations

import json
import re
from typing import Any, Iterable, Optional

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import ClassroomCredential

MAX_MANUAL_DONE_KEYS = 500
MAX_KEY_LEN = 300
MAX_OVERDUE_KEYS = 200
_TASK_URL_KEY_RE = re.compile(r"/c/([^/?#]+)/a/([^/?#]+)", re.IGNORECASE)


def extract_classroom_task_key(url: Optional[str]) -> Optional[str]:
    if not url or not isinstance(url, str):
        return None
    m = _TASK_URL_KEY_RE.search(url)
    if m:
        return f"{m.group(1)}_{m.group(2)}"
    cleaned = url.split("?", 1)[0].split("#", 1)[0].strip()
    cleaned = re.sub(r"/details/?$", "", cleaned, flags=re.IGNORECASE).rstrip("/")
    return cleaned or None


def resolve_task_identities(url: Optional[str], task_id: Optional[str] = None) -> set[str]:
    keys: set[str] = set()
    from_url = extract_classroom_task_key(url)
    if from_url:
        keys.add(from_url)
        if "_" in from_url:
            _, cw_id = from_url.split("_", 1)
            if cw_id:
                keys.add(cw_id)
    if isinstance(url, str) and url.strip():
        keys.add(url.strip())
    if isinstance(task_id, str) and task_id.strip():
        keys.add(task_id.strip())
    return keys


def _coerce_ts(val: Any) -> int:
    try:
        num = int(val)
        return num if num > 0 else 0
    except (TypeError, ValueError):
        return 0


def _sanitize_manual_done(raw: Any) -> dict[str, dict[str, Any]]:
    if not isinstance(raw, dict):
        return {}
    cleaned: dict[str, dict[str, Any]] = {}
    for k, v in raw.items():
        if not isinstance(k, str):
            continue
        key = k.strip()
        if not key or len(key) > MAX_KEY_LEN or not isinstance(v, dict):
            continue
        done = v.get("done")
        ts = _coerce_ts(v.get("ts"))
        if not isinstance(done, bool) or ts <= 0:
            continue
        cleaned[key] = {"done": done, "ts": ts}
        if len(cleaned) >= MAX_MANUAL_DONE_KEYS:
            break
    return cleaned


def _sanitize_default_subgroup(raw: Any) -> Optional[dict[str, Any]]:
    if not isinstance(raw, dict):
        return None
    ts = _coerce_ts(raw.get("ts"))
    if ts <= 0:
        return None
    val = raw.get("value")
    if val in (1, 2, "all", None):
        return {"value": val, "ts": ts}
    if val in ("1", "2"):
        return {"value": int(val), "ts": ts}
    return None


def _sanitize_show_hw_badges(raw: Any) -> Optional[dict[str, Any]]:
    if not isinstance(raw, dict):
        return None
    ts = _coerce_ts(raw.get("ts"))
    val = raw.get("value")
    if ts <= 0 or not isinstance(val, bool):
        return None
    return {"value": val, "ts": ts}


def _sanitize_overdue_dismissal(raw: Any) -> Optional[dict[str, Any]]:
    if not isinstance(raw, dict):
        return None
    ts = _coerce_ts(raw.get("ts"))
    if ts <= 0:
        return None
    scope_key = raw.get("scopeKey")
    date_iso = raw.get("dateIso")
    keys = raw.get("keys")
    if not isinstance(scope_key, str) or not isinstance(date_iso, str) or not isinstance(keys, list):
        return None
    clean_keys = [
        str(k).strip()[:MAX_KEY_LEN]
        for k in keys[:MAX_OVERDUE_KEYS]
        if isinstance(k, str) and k.strip()
    ]
    return {
        "scopeKey": scope_key.strip()[:120],
        "dateIso": date_iso.strip()[:20],
        "keys": clean_keys,
        "ts": ts,
    }


def parse_client_state(raw_json: Optional[str | dict[str, Any]]) -> dict[str, Any]:
    if not raw_json:
        return {}
    data: Any = raw_json
    if isinstance(raw_json, str):
        try:
            data = json.loads(raw_json)
        except (ValueError, TypeError):
            return {}
    if not isinstance(data, dict):
        return {}

    result: dict[str, Any] = {}
    manual_done = _sanitize_manual_done(data.get("manual_done"))
    if manual_done:
        result["manual_done"] = manual_done

    default_subgroup = _sanitize_default_subgroup(data.get("default_subgroup"))
    if default_subgroup is not None:
        result["default_subgroup"] = default_subgroup

    show_hw_badges = _sanitize_show_hw_badges(data.get("show_hw_badges"))
    if show_hw_badges is not None:
        result["show_hw_badges"] = show_hw_badges

    overdue = _sanitize_overdue_dismissal(data.get("overdue_dismissal"))
    if overdue is not None:
        result["overdue_dismissal"] = overdue

    return result


def merge_client_states(
    existing_raw: Optional[str | dict[str, Any]],
    incoming_raw: Optional[str | dict[str, Any]],
    synced_tasks: Optional[Iterable[dict[str, Any]]] = None,
) -> dict[str, Any]:
    existing = parse_client_state(existing_raw)
    incoming = parse_client_state(incoming_raw)

    merged: dict[str, Any] = {}

    # 1. manual_done: LWW per task key
    manual_merged: dict[str, dict[str, Any]] = {}
    ex_manual = existing.get("manual_done") or {}
    in_manual = incoming.get("manual_done") or {}
    for k, entry in ex_manual.items():
        manual_merged[k] = dict(entry)
    for k, entry in in_manual.items():
        prev = manual_merged.get(k)
        if prev is None or entry["ts"] >= prev["ts"]:
            manual_merged[k] = dict(entry)

    # Prune done=True entries if Classroom confirms TURNED_IN / RETURNED
    if synced_tasks is not None and manual_merged:
        completed_ids: set[str] = set()
        for t in synced_tasks:
            if not isinstance(t, dict):
                continue
            if t.get("state") in ("TURNED_IN", "RETURNED"):
                completed_ids.update(
                    resolve_task_identities(t.get("url") or t.get("alternate_link"), t.get("id"))
                )
        if completed_ids:
            manual_merged = {
                k: v
                for k, v in manual_merged.items()
                if not (v.get("done") is True and k in completed_ids)
            }

    if len(manual_merged) > MAX_MANUAL_DONE_KEYS:
        sorted_items = sorted(manual_merged.items(), key=lambda kv: kv[1]["ts"], reverse=True)
        manual_merged = dict(sorted_items[:MAX_MANUAL_DONE_KEYS])

    if manual_merged:
        merged["manual_done"] = manual_merged

    # 2. LWW scalar/object fields
    for field in ("default_subgroup", "show_hw_badges", "overdue_dismissal"):
        ex_val = existing.get(field)
        in_val = incoming.get(field)
        if ex_val is not None and in_val is not None:
            merged[field] = in_val if in_val["ts"] >= ex_val["ts"] else ex_val
        elif in_val is not None:
            merged[field] = in_val
        elif ex_val is not None:
            merged[field] = ex_val

    return merged


async def persist_client_state_for_identity(
    db: AsyncSession,
    *,
    google_user_id: Optional[str],
    email: Optional[str],
    group_id: Optional[int] = None,
    incoming_state: Optional[dict[str, Any]] = None,
    synced_tasks: Optional[Iterable[dict[str, Any]]] = None,
) -> dict[str, Any]:
    """Loads matching ClassroomCredential rows, LWW-merges client_state, and persists across them."""
    clean_uid = (google_user_id or "").strip() or None
    clean_email = (email or "").strip().lower() or None
    if clean_email in ("підключено", "connected"):
        clean_email = None

    if not clean_uid and not clean_email:
        return parse_client_state(incoming_state)

    if clean_uid and clean_email:
        ident_filter = (ClassroomCredential.google_user_id == clean_uid) | (
            func.lower(ClassroomCredential.email) == clean_email
        )
    elif clean_uid:
        ident_filter = ClassroomCredential.google_user_id == clean_uid
    else:
        ident_filter = func.lower(ClassroomCredential.email) == clean_email

    query = select(ClassroomCredential).where(ident_filter).order_by(
        ClassroomCredential.last_synced_at.desc().nullslast(),
        ClassroomCredential.id.desc(),
    )
    creds = list((await db.scalars(query)).all())
    if not creds:
        return parse_client_state(incoming_state)

    # Combine existing states from all rows for this student (in case of multi-group credentials)
    combined_existing: dict[str, Any] = {}
    for c in creds:
        combined_existing = merge_client_states(combined_existing, c.client_state_json)

    merged = merge_client_states(combined_existing, incoming_state, synced_tasks=synced_tasks)
    merged_json = json.dumps(merged, ensure_ascii=False) if merged else None

    subgroup_entry = merged.get("default_subgroup")
    explicit_subgroup: Optional[int] = None
    if isinstance(subgroup_entry, dict) and subgroup_entry.get("value") in (1, 2):
        explicit_subgroup = int(subgroup_entry["value"])

    for c in creds:
        if group_id is None or c.group_id == group_id or len(creds) == 1:
            if c.client_state_json != merged_json:
                c.client_state_json = merged_json
            if explicit_subgroup in (1, 2) and c.subgroup != explicit_subgroup:
                c.subgroup = explicit_subgroup

    return merged
