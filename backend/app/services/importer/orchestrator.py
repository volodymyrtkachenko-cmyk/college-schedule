"""Schedule import orchestration: direct 1-to-1 mirror of kre.dp.ua, batched writes, and background runner."""

import asyncio
from datetime import date, datetime, timedelta
import hashlib
import hmac
import json
import logging
import uuid

import httpx
from fastapi import HTTPException
from sqlalchemy import and_, delete, func, or_, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload, selectinload

from app.analytics import record_successful_import, set_active_jobs
from app.config import settings
from app.core.time import KYIV_TZ, now_local
from app.database import async_session_factory, engine
from app.models import (
    Group,
    ImportedScheduleChange,
    Schedule,
    ScheduleDraft,
    ScheduleOverride,
    SchedulePeriod,
    ScheduleVersion,
    Setting,
    Subject,
    Teacher,
)
from app.models.entities import SchedulePublication, SchedulePublicationSnapshot
from app.services.import_lock import import_mutex
from app.services.importer.differ import ScheduleDiffer
from app.services.importer.fetcher import ScheduleFetcher
from app.services.importer.hashing import (
    canonical_change_records as _canonical_change_records,
    import_changes_hash,
    import_payload_hash,
    normalize_room as _normalize_room,
)
from app.services.importer.normalizer import EntityNormalizer, clean_name
from app.services.importer.parsers.kre_parser import KREParser
from app.services.importer.validation import (
    _change_payload,
    _deduplicate_import_changes,
    _latest_published_changes,
    _week_matches,
    get_import_settings,
    matches_published_schedule,
    validate_and_sanitize_import_items,
)
from app.services.projection import _allows_unversioned_fallback, resolve_effective_room
from app.services.settings import settings_service
from app.services.week import get_week_type

logger = logging.getLogger(__name__)
IMPORT_PAGE_RETRIES = 3
BACKGROUND_RUNNING_STALE_SECONDS = 180
_background_import_tasks: set[asyncio.Task] = set()


def verify_import_cron_secret(cron_key: str | None) -> None:
    """Validate incoming X-Cron-Key header against configured secret."""
    import_secret = getattr(settings, "IMPORT_CRON_SECRET", None)
    if not import_secret or not cron_key:
        logger.warning("Cron import denied: missing configuration or key")
        raise HTTPException(status_code=401, detail="Unauthorized cron")

    if not hmac.compare_digest(cron_key.encode(), import_secret.encode()):
        logger.warning("Cron import denied: invalid key")
        raise HTTPException(status_code=401, detail="Unauthorized cron")


async def _write_last_check_status(db: AsyncSession, payload: dict) -> None:
    """Upsert import_last_check_status in the current transaction without committing."""
    val = json.dumps(payload, ensure_ascii=False)
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        from sqlalchemy.dialects.postgresql import insert as pg_insert

        stmt = pg_insert(Setting).values(key="import_last_check_status", value=val)
        await db.execute(
            stmt.on_conflict_do_update(index_elements=["key"], set_={"value": val})
        )
    elif dialect == "sqlite":
        from sqlalchemy.dialects.sqlite import insert as sqlite_insert

        stmt = sqlite_insert(Setting).values(key="import_last_check_status", value=val)
        await db.execute(
            stmt.on_conflict_do_update(index_elements=["key"], set_={"value": val})
        )
    else:
        existing = await db.get(Setting, "import_last_check_status")
        if existing is None:
            db.add(Setting(key="import_last_check_status", value=val))
        else:
            existing.value = val


async def _read_last_check_status_fresh(db: AsyncSession) -> dict | None:
    """Read import_last_check_status directly from DB, bypassing the 300s settings cache."""
    raw = await db.scalar(
        select(Setting.value).where(Setting.key == "import_last_check_status")
    )
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


async def _sync_postgres_sequences_once(db: AsyncSession, tables: tuple[str, ...]) -> None:
    """Sync PostgreSQL serial sequences for all listed tables in a single round-trip."""
    if db.get_bind().dialect.name != "postgresql" or not tables:
        return
    tbl_list = ", ".join(f"'{t}'" for t in tables)
    try:
        await db.execute(
            text(
                f"""
                DO $$
                DECLARE
                    tbl text;
                    seq_name text;
                    max_id bigint;
                BEGIN
                    FOREACH tbl IN ARRAY ARRAY[{tbl_list}] LOOP
                        seq_name := pg_get_serial_sequence(tbl, 'id');
                        IF seq_name IS NOT NULL THEN
                            EXECUTE format('SELECT COALESCE(MAX(id), 1) FROM %I', tbl) INTO max_id;
                            PERFORM setval(seq_name, max_id);
                        END IF;
                    END LOOP;
                END $$;
                """
            )
        )
    except Exception:
        logger.warning("Failed to sync PostgreSQL sequences before import", exc_info=True)


def _scope_pairs_clause(group_col, date_col, fetched_pairs: set[tuple[int, date]]):
    """Build a SQLAlchemy filter matching exact (group_id, date) pairs."""
    dates_by_group: dict[int, set[date]] = {}
    for gid, d_val in fetched_pairs:
        dates_by_group.setdefault(gid, set()).add(d_val)

    unique_date_sets = {frozenset(ds) for ds in dates_by_group.values()}
    if len(unique_date_sets) == 1:
        common_dates = next(iter(unique_date_sets))
        return and_(group_col.in_(list(dates_by_group.keys())), date_col.in_(list(common_dates)))

    return or_(
        *[and_(group_col == gid, date_col.in_(list(ds))) for gid, ds in dates_by_group.items()]
    )


async def get_import_status_summary(db: AsyncSession) -> dict:
    """Build status summary for admin import dashboard."""
    import_settings = await get_import_settings(db)

    last_pub = await db.scalar(
        select(SchedulePublication)
        .order_by(SchedulePublication.id.desc())
        .limit(1)
    )
    last_pub_info = None
    if last_pub:
        scope = {}
        try:
            scope = json.loads(last_pub.scope_manifest or "{}")
        except Exception:
            pass
        source = scope.get("source") or ("auto" if last_pub.actor_id is None else "manual")
        changes_count = scope.get("changes_count", 0)
        last_pub_info = {
            "id": last_pub.id,
            "version_id": last_pub.version_id,
            "source": "Авто" if source == "auto" else "Вручну",
            "source_raw": source,
            "timestamp": last_pub.timestamp.isoformat(),
            "changes_count": changes_count,
            "is_reverted": last_pub.is_reverted,
        }

    last_check = await _read_last_check_status_fresh(db)

    return {
        "settings": import_settings,
        "last_publication": last_pub_info,
        "last_check": last_check,
        "pending_anomaly_draft": None,
        "latest_pending_draft": None,
        "anomaly_drafts_count": 0,
        "active_notification": None,
    }


async def update_import_settings_values(db: AsyncSession, payload: dict) -> dict:
    """Keep endpoint compatible while enforcing direct unconditional publishing."""
    return await get_import_settings(db)


async def dismiss_import_notification(db: AsyncSession) -> dict:
    """Clear any legacy import notification setting."""
    await db.execute(delete(Setting).where(Setting.key == "import_latest_notification"))
    await db.commit()
    settings_service.invalidate_cache()
    return {"status": "dismissed"}


async def execute_import_logic(
    db: AsyncSession,
    weeks: int = 2,
    actor_id: int | None = None,
    run_id: str | None = None,
):
    if not 1 <= weeks <= 4:
        raise HTTPException(422, "Weeks must be between 1 and 4")
    error_id = str(uuid.uuid4())
    try:
        async with import_mutex(engine, error_id):
            return await _do_import(db, weeks, error_id, actor_id=actor_id, run_id=run_id)
    except HTTPException:
        raise
    except asyncio.CancelledError:
        raise
    except Exception:
        logger.exception("Import infrastructure failed [%s]", error_id)
        raise HTTPException(
            503,
            detail={
                "msg": "Імпорт тимчасово недоступний. Зверніться до підтримки.",
                "error_id": error_id,
            },
        )


def _is_running_fresh(last_check: dict | None) -> bool:
    if not last_check or last_check.get("status") != "running":
        return False
    ts_str = last_check.get("started_at") or last_check.get("checked_at")
    if not ts_str:
        return False
    try:
        parsed = datetime.fromisoformat(str(ts_str))
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=KYIV_TZ)
        age = (now_local() - parsed).total_seconds()
        return age < BACKGROUND_RUNNING_STALE_SECONDS
    except Exception:
        return False


def _extract_error_message(exc: Exception) -> str:
    if getattr(exc, "status_code", None) == 409:
        return "Імпорт уже виконується. Спробуйте за хвилину."
    detail = getattr(exc, "detail", None)
    if isinstance(detail, dict):
        return str(detail.get("message") or detail.get("msg") or detail)
    if detail:
        return str(detail)
    return str(exc) or "Помилка імпорту"


async def _run_background_import(weeks: int, actor_id: int | None, run_id: str) -> None:
    source_ua = "Вручну" if actor_id is not None else "Авто"
    try:
        async with async_session_factory() as bg_db:
            await execute_import_logic(bg_db, weeks=weeks, actor_id=actor_id, run_id=run_id)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.warning("Background import failed [%s]: %s", run_id, exc)
        err_msg = _extract_error_message(exc)[:300]
        try:
            async with async_session_factory() as err_db:
                await _write_last_check_status(
                    err_db,
                    {
                        "run_id": run_id,
                        "checked_at": now_local().isoformat(),
                        "source": source_ua,
                        "status": "error",
                        "error_message": err_msg,
                        "changes_count": 0,
                    },
                )
                await err_db.commit()
                settings_service.invalidate_cache()
        except Exception:
            logger.exception("Failed to persist background import error status [%s]", run_id)


async def start_background_import(
    db: AsyncSession,
    weeks: int = 2,
    actor_id: int | None = None,
) -> dict:
    """Start schedule import in background and return immediately (202)."""
    if not 1 <= weeks <= 4:
        raise HTTPException(422, "Weeks must be between 1 and 4")

    last_check = await _read_last_check_status_fresh(db)
    has_live_task = any(not t.done() for t in _background_import_tasks)
    if has_live_task or _is_running_fresh(last_check):
        existing_run_id = (last_check or {}).get("run_id") or str(uuid.uuid4())
        return {
            "status": "running",
            "run_id": existing_run_id,
            "already_running": True,
            "meta": {"running": True, "run_id": existing_run_id},
        }

    run_id = str(uuid.uuid4())
    now_iso = now_local().isoformat()
    source_ua = "Вручну" if actor_id is not None else "Авто"
    await _write_last_check_status(
        db,
        {
            "run_id": run_id,
            "status": "running",
            "source": source_ua,
            "started_at": now_iso,
            "checked_at": now_iso,
            "changes_count": 0,
        },
    )
    await db.commit()
    settings_service.invalidate_cache()

    task = asyncio.create_task(_run_background_import(weeks, actor_id, run_id))
    _background_import_tasks.add(task)
    task.add_done_callback(_background_import_tasks.discard)

    return {
        "status": "running",
        "run_id": run_id,
        "already_running": False,
        "meta": {"running": True, "run_id": run_id},
    }


def _parse_html_sync(parser: KREParser, raw_html: str):
    p_hash = hashlib.sha256(raw_html.encode("utf-8")).hexdigest()
    parsed_obj = parser.parse(raw_html)
    from selectolax.parser import HTMLParser

    tree = HTMLParser(raw_html)
    next_week_node = tree.css_first("a[aria-label='Наступний тиждень']")
    next_href = next_week_node.attributes.get("href") if next_week_node else None
    return p_hash, parsed_obj, next_href


async def _fetch_group_pages(
    semaphore: asyncio.Semaphore,
    client: httpx.AsyncClient,
    fetcher: ScheduleFetcher,
    parser: KREParser,
    g_id,
    weeks: int,
    errors: list[dict],
) -> list[tuple]:
    from urllib.parse import quote, urljoin, urlsplit

    async with semaphore:
        parsed_results = []
        url = f"{fetcher.base_url}?group={quote(str(g_id), safe='')}"
        visited_urls: set[str] = set()
        visited_hashes: set[str] = set()

        for _ in range(weeks):
            try:
                if url in visited_urls:
                    logger.warning("Stopping repeated import page URL for group %s: %s", g_id, url)
                    break
                visited_urls.add(url)
                last_error: Exception | None = None
                html = None
                for attempt in range(IMPORT_PAGE_RETRIES):
                    try:
                        html = await fetcher.fetch_html(client, url)
                        break
                    except (httpx.HTTPError, asyncio.TimeoutError) as exc:
                        last_error = exc
                        if attempt + 1 < IMPORT_PAGE_RETRIES:
                            await asyncio.sleep(0.25 * (attempt + 1))
                if html is None:
                    raise last_error or RuntimeError("Unable to fetch import page")
                page_hash, parsed, href = await asyncio.to_thread(_parse_html_sync, parser, html)
                if page_hash in visited_hashes:
                    logger.warning("Skipping repeated import page hash for group %s: %s", g_id, url)
                    break
                visited_hashes.add(page_hash)
                parsed_results.append((parsed, url, page_hash))

                if href:
                    candidate_url = urljoin(url, href.strip())
                    parsed_href = urlsplit(candidate_url)
                    if parsed_href.scheme not in ("http", "https") or parsed_href.hostname not in ("kre.dp.ua", "www.kre.dp.ua"):
                        logger.warning("Ignoring external pagination href for group %s: %s", g_id, href)
                        break
                    url = candidate_url
                else:
                    break
            except Exception as e:
                logger.error("Error parsing group %s at %s: %s", g_id, url, e)
                errors.append({"group": g_id, "url": url, "error": str(e)})
                break

        return parsed_results


async def _do_import(
    db: AsyncSession,
    weeks: int,
    error_id: str,
    actor_id: int | None = None,
    run_id: str | None = None,
):
    fetcher = ScheduleFetcher()
    parser = KREParser()
    source_label = "manual" if actor_id is not None else "auto"
    source_ua = "Вручну" if actor_id is not None else "Авто"
    set_active_jobs(1)
    try:
        group_ids = await fetcher.get_all_group_ids()
        if not group_ids:
            raise HTTPException(
                502,
                detail={
                    "code": "empty_import_group_list",
                    "msg": "Джерело не повернуло групи. Імпорт зупинено.",
                },
            )

        aggregated_unresolved: dict = {}
        aggregated_unresolved_subs: list[dict] = []
        aggregated_substitutions: list[dict] = []
        aggregated_cancelled: list[dict] = []
        aggregated_base_slots: list[dict] = []
        aggregated_skipped: list[dict] = []
        errors: list[dict] = []
        fetched_pairs: set[tuple[int, date]] = set()
        imported_dates: set[str] = set()
        imported_group_ids: set[int] = set()
        page_snapshots: list[dict] = []
        seen_page_urls: set[str] = set()
        seen_page_hashes: set[str] = set()
        group_page_hashes: dict[str, list[str]] = {}
        raw_lessons = 0
        pages_fetched = 0

        if not db.new and not db.dirty and not db.deleted and db.in_transaction():
            await db.commit()

        semaphore = asyncio.Semaphore(16)
        client_limits = httpx.Limits(max_connections=30, max_keepalive_connections=25)
        async with httpx.AsyncClient(timeout=15.0, limits=client_limits) as client:
            tasks = [
                _fetch_group_pages(semaphore, client, fetcher, parser, g_id, weeks, errors)
                for g_id in group_ids
            ]
            parsed_weeks = await asyncio.gather(*tasks, return_exceptions=True)

        await _sync_postgres_sequences_once(
            db,
            (
                "groups",
                "teachers",
                "subjects",
                "schedule_publications",
                "schedule_publication_snapshots",
                "imported_schedule_changes",
                "schedule_drafts",
                "schedule_slots",
                "schedule_override",
            ),
        )

        normalizer = EntityNormalizer(db)
        await normalizer.load_dictionaries()
        differ = ScheduleDiffer(db, normalizer)

        for g_idx, parsed_week_list in enumerate(parsed_weeks):
            if isinstance(parsed_week_list, Exception):
                errors.append({"group": group_ids[g_idx], "error": str(parsed_week_list)})
                continue
            for parsed_week in parsed_week_list:
                parsed_week_obj, source_url, page_hash = parsed_week
                pages_fetched += 1
                gid = group_ids[g_idx]
                lessons_list = getattr(parsed_week_obj, "lessons", []) or []
                raw_lessons += len(lessons_list)

                diff_report = await differ.diff(parsed_week_obj)
                page_group_ids = {
                    item["group_id"]
                    for key in ("base_slots", "substitutions", "cancelled")
                    for item in diff_report[key]
                    if item.get("group_id") is not None
                }
                if not page_group_ids:
                    ag_name = getattr(parsed_week_obj, "active_group", None)
                    for candidate in (ag_name, str(gid) if gid is not None else None):
                        if candidate:
                            resolved_id = normalizer.normalize_group(clean_name(str(candidate))[:100])
                            if resolved_id is not None:
                                page_group_ids.add(resolved_id)
                                break

                ws = getattr(parsed_week_obj, "week_start", None)
                if isinstance(ws, date):
                    page_dates = {ws + timedelta(days=i) for i in range(5)}
                else:
                    page_dates = {
                        lesson.date
                        for lesson in lessons_list
                        if isinstance(getattr(lesson, "date", None), date)
                        and lesson.date.isoweekday() in range(1, 6)
                    }

                for pgid in page_group_ids:
                    group_page_hashes.setdefault(str(pgid), []).append(page_hash)
                    for pd in page_dates:
                        fetched_pairs.add((pgid, pd))
                group_page_hashes.setdefault(str(gid), []).append(page_hash)

                page_snapshots.append(
                    {
                        "group_id": gid,
                        "url": source_url,
                        "html_hash": page_hash,
                        "dates": sorted(d.isoformat() for d in page_dates),
                        "week_type": getattr(parsed_week_obj, "week_type", "both"),
                    }
                )
                seen_page_urls.add(source_url)
                seen_page_hashes.add(page_hash)

                for item in diff_report["unresolved"]:
                    key = f"{item['type']}_{item['raw']}"
                    aggregated_unresolved[key] = item
                aggregated_substitutions.extend(diff_report["substitutions"])
                aggregated_unresolved_subs.extend(diff_report["unresolved_substitutions"])
                aggregated_cancelled.extend(diff_report["cancelled"])
                aggregated_base_slots.extend(diff_report["base_slots"])
                aggregated_skipped.extend(diff_report["skipped_base_slots"])

        if pages_fetched == 0:
            raise HTTPException(
                status_code=502,
                detail={
                    "code": "dubious_parsing",
                    "message": "Сайт kre.dp.ua тимчасово недоступний: не вдалося завантажити жодної сторінки. Імпорт зупинено, розклад не змінено.",
                    "errors": errors,
                },
            )
        if errors:
            logger.warning(
                "Partial import fallback: %d page error(s) on kre.dp.ua, proceeding with %d fetched page(s)",
                len(errors),
                pages_fetched,
            )

        groups_failed = len({e.get("group") for e in errors if e.get("group") is not None})

        raw_base_slots = len(aggregated_base_slots)
        raw_substitutions = len(aggregated_substitutions)
        raw_cancelled = len(aggregated_cancelled)

        aggregated_substitutions, aggregated_cancelled, aggregated_base_slots = validate_and_sanitize_import_items(
            aggregated_substitutions,
            aggregated_cancelled,
            aggregated_base_slots,
        )
        aggregated_substitutions, aggregated_cancelled = _deduplicate_import_changes(
            aggregated_substitutions,
            aggregated_cancelled,
        )

        # Include any explicit item dates/groups (e.g., from mocked differ outputs)
        for item in [*aggregated_substitutions, *aggregated_cancelled]:
            fetched_pairs.add((item["group_id"], date.fromisoformat(item["date"])))
        for slot in aggregated_base_slots:
            if slot.get("date"):
                fetched_pairs.add((slot["group_id"], date.fromisoformat(slot["date"])))

        # Archive any legacy pending import drafts and delete any legacy notification
        await db.execute(
            update(ScheduleDraft)
            .where(ScheduleDraft.draft_type == "import", ScheduleDraft.status == "pending")
            .values(status="archived")
        )
        await db.execute(delete(Setting).where(Setting.key == "import_latest_notification"))

        if not fetched_pairs:
            await _write_last_check_status(
                db,
                {
                    "run_id": run_id,
                    "checked_at": now_local().isoformat(),
                    "source": source_ua,
                    "status": "unchanged",
                    "changes_count": 0,
                    "groups_ok": 0,
                    "groups_failed": groups_failed,
                },
            )
            await db.commit()
            settings_service.invalidate_cache()
            set_active_jobs(0)
            record_successful_import()
            return {
                "status": "success",
                "groups_processed": len(group_ids),
                "groups_ok": 0,
                "groups_failed": groups_failed,
                "substitutions_found": 0,
                "substitutions_saved": 0,
                "substitutions_updated": 0,
                "substitutions_unresolved": len(aggregated_unresolved_subs),
                "substitutions_orphaned": 0,
                "errors": errors,
                "report": {
                    "unresolved": list(aggregated_unresolved.values()),
                    "unresolved_substitutions": aggregated_unresolved_subs,
                    "substitutions": [],
                    "cancelled": [],
                    "base_slots": aggregated_base_slots,
                    "skipped_base_slots": aggregated_skipped,
                    "restored_base_slots": [],
                    "skipped_manual": [],
                    "skipped_reverted": [],
                    "out_of_version": [],
                    "anomaly_reasons": [],
                    "debug": {
                        "pages_fetched": pages_fetched,
                        "unique_page_urls": len(seen_page_urls),
                        "unique_page_hashes": len(seen_page_hashes),
                        "raw_lessons": raw_lessons,
                        "raw_base_slots": raw_base_slots,
                        "raw_substitutions": raw_substitutions,
                        "raw_cancelled": raw_cancelled,
                        "final_substitutions": 0,
                        "final_cancelled": 0,
                        "page_snapshots": page_snapshots,
                    },
                },
                "meta": {
                    "draft_created": None,
                    "publication_id": None,
                    "unchanged": True,
                    "auto_published": False,
                    "is_anomaly": False,
                    "anomaly_reasons": [],
                    "auto_publish_skipped_reason": "unchanged",
                    "reason": "same_effective_schedule",
                },
            }

        scope_dates = {d_val for _, d_val in fetched_pairs}
        scope_groups = {gid for gid, _ in fetched_pairs}
        imported_group_ids = set(scope_groups)
        imported_dates = {d_val.isoformat() for d_val in scope_dates}

        # Dictionaries
        all_groups = (await db.scalars(select(Group))).all()
        groups_map = {g.id: g for g in all_groups}
        all_subjects = (await db.scalars(select(Subject))).all()
        subjects_map = {s.id: s for s in all_subjects}
        all_teachers = (await db.scalars(select(Teacher))).all()
        teachers_map = {t.id: t for t in all_teachers}

        semester_start = await settings_service.get_semester_start(db)

        # Resolve ScheduleVersion per date without ever raising 409 across boundaries
        active_versions = (
            await db.scalars(
                select(ScheduleVersion)
                .where(ScheduleVersion.is_active.is_(True))
                .order_by(ScheduleVersion.valid_from.desc())
            )
        ).all()

        version_by_date: dict[date, int | None] = {}
        unversioned_week_cache: dict[date, bool] = {}
        need_unversioned = False
        referenced_version_ids: set[int] = set()

        for d_val in scope_dates:
            v_match = next(
                (v for v in active_versions if v.valid_from <= d_val <= v.valid_until),
                None,
            )
            if v_match is not None:
                version_by_date[d_val] = v_match.id
                referenced_version_ids.add(v_match.id)
            else:
                version_by_date[d_val] = None
                wk_start = d_val - timedelta(days=d_val.weekday())
                if wk_start not in unversioned_week_cache:
                    unversioned_week_cache[wk_start] = await _allows_unversioned_fallback(
                        db, wk_start, wk_start + timedelta(days=6), semester_start
                    )
                if unversioned_week_cache[wk_start]:
                    need_unversioned = True

        today_d = now_local().date()
        today_version = next(
            (v for v in active_versions if v.valid_from <= today_d <= v.valid_until),
            None,
        )
        primary_version_id: int | None = (
            today_version.id
            if today_version is not None
            else next((version_by_date[d] for d in sorted(scope_dates) if version_by_date[d] is not None), None)
        )

        # Load relevant base Schedule rows (read-only)
        base_version_filters = []
        if referenced_version_ids:
            base_version_filters.append(Schedule.version_id.in_(list(referenced_version_ids)))
        if need_unversioned:
            base_version_filters.append(Schedule.version_id.is_(None))

        if base_version_filters:
            current_schedules = (
                await db.scalars(
                    select(Schedule)
                    .where(
                        Schedule.is_active.is_(True),
                        Schedule.group_id.in_(list(scope_groups)),
                        or_(*base_version_filters),
                    )
                    .options(
                        joinedload(Schedule.subject),
                        joinedload(Schedule.teacher),
                        joinedload(Schedule.second_teacher),
                        joinedload(Schedule.group),
                    )
                )
            ).all()
        else:
            current_schedules = []

        # Load active practice periods overlapping scope_dates
        min_scope_date = min(scope_dates)
        max_scope_date = max(scope_dates)
        practice_periods = (
            await db.scalars(
                select(SchedulePeriod)
                .where(
                    SchedulePeriod.period_type == "practice",
                    SchedulePeriod.start_date <= max_scope_date,
                    SchedulePeriod.end_date >= min_scope_date,
                )
                .options(
                    selectinload(SchedulePeriod.groups),
                    selectinload(SchedulePeriod.slots),
                )
            )
        ).unique().all()

        practice_group_dates: set[tuple[int, date]] = set()
        practice_slots_by_group_date: dict[tuple[int, date], set[int]] = {}
        for p in practice_periods:
            p_gids = {g.id for g in p.groups}
            for d_val in scope_dates:
                if not (p.start_date <= d_val <= p.end_date):
                    continue
                dow_val = d_val.isoweekday()
                for pgid in p_gids:
                    if pgid in scope_groups:
                        practice_group_dates.add((pgid, d_val))
                for slot in p.slots:
                    if slot.day_of_week == dow_val and slot.group_id in scope_groups:
                        practice_slots_by_group_date.setdefault((slot.group_id, d_val), set()).add(
                            slot.lesson_number
                        )

        # Build incoming lesson map by calendar cell (group_id, date, lesson_number)
        incoming_by_cell: dict[tuple[int, date, int], dict] = {}
        for sub in aggregated_substitutions:
            d_obj = date.fromisoformat(sub["date"])
            cell_key = (sub["group_id"], d_obj, sub["lesson_number"])
            incoming_by_cell[cell_key] = {**sub, "is_explicit_substitution": True}
        for slot in aggregated_base_slots:
            d_str = slot.get("date")
            if not d_str:
                continue
            d_obj = date.fromisoformat(d_str)
            cell_key = (slot["group_id"], d_obj, slot["lesson_number"])
            if cell_key not in incoming_by_cell:
                incoming_by_cell[cell_key] = {
                    "date": d_str,
                    "lesson_number": slot["lesson_number"],
                    "group_id": slot["group_id"],
                    "subject_id": slot["subject_id"],
                    "teacher_id": slot.get("teacher_id"),
                    "second_teacher_id": slot.get("second_teacher_id"),
                    "room": slot.get("room"),
                    "week_type": slot.get("week_type", "both"),
                    "is_explicit_substitution": False,
                }
        for canc in aggregated_cancelled:
            d_obj = date.fromisoformat(canc["date"])
            incoming_by_cell.pop((canc["group_id"], d_obj, canc["lesson_number"]), None)

        schedules_by_group_dow_ver: dict[tuple[int, int, int | None], list[Schedule]] = {}
        for sch in current_schedules:
            schedules_by_group_dow_ver.setdefault(
                (sch.group_id, sch.day_of_week, sch.version_id), []
            ).append(sch)

        def _matches_effective_base(inc: dict, base: Schedule) -> bool:
            if inc.get("subject_id") != base.subject_id:
                return False
            if inc.get("teacher_id") != base.teacher_id:
                return False
            if inc.get("second_teacher_id") != base.second_teacher_id:
                return False
            inc_room = _normalize_room(
                resolve_effective_room(
                    inc.get("room"),
                    teachers_map.get(inc.get("teacher_id")),
                    teachers_map.get(inc.get("second_teacher_id")),
                )
            )
            base_room = _normalize_room(
                resolve_effective_room(base.room_override, base.teacher, base.second_teacher)
            )
            return inc_room == base_room

        desired_substitutions: list[dict] = []
        desired_cancelled: list[dict] = []

        for gid, d_val in sorted(fetched_pairs):
            dow = d_val.isoweekday()
            w_type = get_week_type(d_val, semester_start)
            expected_vid = version_by_date[d_val]
            wk_start = d_val - timedelta(days=d_val.weekday())
            allow_unversioned = (
                expected_vid is None and unversioned_week_cache.get(wk_start, False)
            )

            base_by_ln: dict[int, list[Schedule]] = {}
            if expected_vid is not None or allow_unversioned:
                for sch in schedules_by_group_dow_ver.get((gid, dow, expected_vid), []):
                    if not _week_matches(w_type, sch.week_type):
                        continue
                    if sch.effective_from is not None and sch.effective_from > d_val:
                        continue
                    if sch.effective_until is not None and sch.effective_until < d_val:
                        continue
                    base_by_ln.setdefault(sch.lesson_number, []).append(sch)

            in_practice = (gid, d_val) in practice_group_dates
            base_single = {
                ln: rows[0]
                for ln, rows in base_by_ln.items()
                if len(rows) == 1 and not in_practice
            }

            for ln in (1, 2, 3, 4):
                inc = incoming_by_cell.get((gid, d_val, ln))
                if inc is not None:
                    base_at_ln = base_single.get(ln)
                    if base_at_ln is not None and _matches_effective_base(inc, base_at_ln):
                        continue

                    item = {
                        "date": d_val.isoformat(),
                        "lesson_number": ln,
                        "group_id": gid,
                        "subject_id": inc["subject_id"],
                        "teacher_id": inc.get("teacher_id"),
                        "second_teacher_id": inc.get("second_teacher_id"),
                        "room": inc.get("room"),
                        "week_type": inc.get("week_type", w_type),
                        "is_explicit_substitution": bool(inc.get("is_explicit_substitution", False)),
                        "is_equal_to_base": False,
                    }

                    subj_id = item.get("subject_id")
                    teach_id = item.get("teacher_id")
                    candidates = [
                        m
                        for m, b in base_single.items()
                        if m != ln
                        and b.subject_id == subj_id
                        and (teach_id is None or b.teacher_id == teach_id)
                    ]
                    if candidates:
                        m = candidates[0]
                        inc_at_m = incoming_by_cell.get((gid, d_val, m))
                        if base_at_ln is not None and inc_at_m is not None and _matches_effective_base(inc_at_m, base_at_ln):
                            item["change_type"] = "swap"
                            item["is_swap"] = True
                            item["swap_with_lesson"] = m
                            item["is_move"] = False
                            item["moved_from_lesson"] = None
                            item["note"] = f"Перестановка пар: {ln} ↔ {m}"
                        else:
                            item["change_type"] = "move"
                            item["is_swap"] = False
                            item["swap_with_lesson"] = None
                            item["is_move"] = True
                            item["moved_from_lesson"] = m
                            item["note"] = f"Перенесено з {m}-ї пари"
                    else:
                        item["change_type"] = "substitution"
                        item["is_swap"] = False
                        item["swap_with_lesson"] = None
                        item["is_move"] = False
                        item["moved_from_lesson"] = None
                        item["note"] = "Заміна пари"

                    desired_substitutions.append(item)
                else:
                    has_practice_slot = in_practice and ln in practice_slots_by_group_date.get((gid, d_val), ())
                    has_base_slot = (not in_practice) and bool(base_by_ln.get(ln))
                    if has_practice_slot or has_base_slot:
                        desired_cancelled.append(
                            {
                                "date": d_val.isoformat(),
                                "lesson_number": ln,
                                "group_id": gid,
                                "week_type": w_type,
                            }
                        )

        # Compare against currently published ImportedScheduleChange + ScheduleOverride inside fetched_pairs
        latest_published = [
            item
            for item in await _latest_published_changes(db, scope_dates, scope_groups)
            if (item.group_id, item.date) in fetched_pairs
        ]
        has_overrides = bool(
            await db.scalar(
                select(ScheduleOverride.id)
                .where(_scope_pairs_clause(ScheduleOverride.group_id, ScheduleOverride.date, fetched_pairs))
                .limit(1)
            )
        )

        incoming_records = _canonical_change_records(desired_substitutions, desired_cancelled)
        published_records = [_change_payload(item) for item in latest_published]
        unchanged = (
            import_changes_hash({"changes": incoming_records})
            == import_changes_hash({"changes": published_records})
        ) and (not has_overrides)

        payload = {
            "base_version_id": primary_version_id,
            "base_slots": [],
            "substitutions": desired_substitutions,
            "cancelled": desired_cancelled,
            "import_scope": {
                "dates": sorted(imported_dates),
                "group_ids": sorted(imported_group_ids),
            },
            "is_anomaly": False,
            "anomaly_reasons": [],
            "changes_count": len(desired_substitutions) + len(desired_cancelled),
        }
        payload_hash = import_payload_hash(payload)

        debug_report = {
            "pages_fetched": pages_fetched,
            "unique_page_urls": len(seen_page_urls),
            "unique_page_hashes": len(seen_page_hashes),
            "raw_lessons": raw_lessons,
            "raw_base_slots": raw_base_slots,
            "raw_substitutions": raw_substitutions,
            "raw_cancelled": raw_cancelled,
            "final_substitutions": len(desired_substitutions),
            "final_cancelled": len(desired_cancelled),
            "page_snapshots": page_snapshots,
        }

        auto_published = False
        publication_id: int | None = None

        if unchanged:
            logger.info("Import payload matches current schedule in fetched scope. Skipping publication.")
            await _write_last_check_status(
                db,
                {
                    "run_id": run_id,
                    "checked_at": now_local().isoformat(),
                    "source": source_ua,
                    "status": "unchanged",
                    "changes_count": 0,
                    "groups_ok": len(scope_groups),
                    "groups_failed": groups_failed,
                },
            )
            await db.commit()
            settings_service.invalidate_cache()
        else:
            auto_published = True
            published_count = len(desired_substitutions) + len(desired_cancelled)

            publication = SchedulePublication(
                version_id=primary_version_id,
                actor_id=actor_id,
                scope_manifest=json.dumps(
                    {
                        "source": source_label,
                        "group_ids": sorted(list(imported_group_ids)),
                        "changes_count": published_count,
                        "dates": sorted(list(imported_dates)),
                    }
                ),
                source_fingerprint=json.dumps(
                    {
                        "source_type": source_label,
                        "page_hashes": group_page_hashes,
                        "payload_hash": payload_hash,
                    }
                ),
            )
            db.add(publication)
            await db.flush()
            publication_id = publication.id

            # Retire all published ImportedScheduleChange rows inside fetched_pairs
            await db.execute(
                update(ImportedScheduleChange)
                .where(
                    ImportedScheduleChange.is_published.is_(True),
                    _scope_pairs_clause(
                        ImportedScheduleChange.group_id,
                        ImportedScheduleChange.date,
                        fetched_pairs,
                    ),
                )
                .values(is_published=False)
            )

            # Remove any ScheduleOverride inside fetched_pairs so kre.dp.ua is reflected 1-to-1
            await db.execute(
                delete(ScheduleOverride).where(
                    _scope_pairs_clause(
                        ScheduleOverride.group_id,
                        ScheduleOverride.date,
                        fetched_pairs,
                    )
                )
            )

            # Batch-load max(version) per cell in 1 query
            ver_rows = (
                await db.execute(
                    select(
                        ImportedScheduleChange.group_id,
                        ImportedScheduleChange.date,
                        ImportedScheduleChange.lesson_number,
                        func.max(ImportedScheduleChange.version),
                    )
                    .where(
                        ImportedScheduleChange.date.in_(list(scope_dates)),
                        ImportedScheduleChange.group_id.in_(list(scope_groups)),
                    )
                    .group_by(
                        ImportedScheduleChange.group_id,
                        ImportedScheduleChange.date,
                        ImportedScheduleChange.lesson_number,
                    )
                )
            ).all()
            max_versions: dict[tuple[int, date, int | None], int] = {
                (r[0], r[1], r[2]): (r[3] or 0) for r in ver_rows
            }

            def _base_summary(gid: int, d_obj: date, ln: int) -> str:
                dow_val = d_obj.isoweekday()
                w_val = get_week_type(d_obj, semester_start)
                exp_vid = version_by_date[d_obj]
                matches = [
                    s
                    for s in schedules_by_group_dow_ver.get((gid, dow_val, exp_vid), [])
                    if s.lesson_number == ln and _week_matches(w_val, s.week_type)
                ]
                if not matches:
                    return "Немає пари"
                base_p = matches[0]
                subj_name = base_p.subject.name if base_p.subject else ""
                teach_name = base_p.teacher.name if base_p.teacher else ""
                room_str = f", ауд. {base_p.room_override}" if base_p.room_override else ""
                return f"{subj_name} ({teach_name}{room_str})".strip()

            new_changes: list[ImportedScheduleChange] = []
            new_snapshots: list[SchedulePublicationSnapshot] = []

            for sub in desired_substitutions:
                d_obj = date.fromisoformat(sub["date"])
                cell_key = (sub["group_id"], d_obj, sub["lesson_number"])
                next_ver = max_versions.get(cell_key, 0) + 1
                max_versions[cell_key] = next_ver

                new_changes.append(
                    ImportedScheduleChange(
                        publication_id=publication.id,
                        date=d_obj,
                        kind="substitution",
                        change_type=sub.get("change_type", "substitution"),
                        group_id=sub["group_id"],
                        subject_id=sub.get("subject_id"),
                        teacher_id=sub.get("teacher_id"),
                        second_teacher_id=sub.get("second_teacher_id"),
                        lesson_number=sub["lesson_number"],
                        room_override=sub.get("room"),
                        is_published=True,
                        manually_edited=False,
                        version=next_ver,
                    )
                )

                new_subj = subjects_map.get(sub.get("subject_id"))
                new_teach = teachers_map.get(sub.get("teacher_id"))
                new_room = f", ауд. {sub.get('room')}" if sub.get("room") else ""
                summary_str = (
                    f"{new_subj.name if new_subj else ''} ({new_teach.name if new_teach else ''}{new_room})".strip()
                )
                if sub.get("is_swap") and sub.get("swap_with_lesson"):
                    summary_str += f" [🔀 Перестановка: пара {sub['lesson_number']} ↔ пара {sub['swap_with_lesson']}]"
                elif sub.get("is_move") and sub.get("moved_from_lesson"):
                    summary_str += f" [➡️ Перенесено з {sub['moved_from_lesson']}-ї пари]"
                elif sub.get("is_explicit_substitution"):
                    summary_str += " [🏷️ Заміна]"

                new_snapshots.append(
                    SchedulePublicationSnapshot(
                        publication_id=publication.id,
                        group_id=sub["group_id"],
                        date=d_obj,
                        lesson_number=sub["lesson_number"],
                        before_data=json.dumps({"summary": _base_summary(sub["group_id"], d_obj, sub["lesson_number"])}),
                        after_data=json.dumps(
                            {
                                "kind": "substitution",
                                "change_type": sub.get("change_type", "substitution"),
                                "summary": summary_str,
                                "is_swap": sub.get("is_swap", False),
                                "swap_with_lesson": sub.get("swap_with_lesson"),
                                "is_move": sub.get("is_move", False),
                                "moved_from_lesson": sub.get("moved_from_lesson"),
                            }
                        ),
                    )
                )

            for canc in desired_cancelled:
                d_obj = date.fromisoformat(canc["date"])
                cell_key = (canc["group_id"], d_obj, canc["lesson_number"])
                next_ver = max_versions.get(cell_key, 0) + 1
                max_versions[cell_key] = next_ver

                new_changes.append(
                    ImportedScheduleChange(
                        publication_id=publication.id,
                        date=d_obj,
                        kind="cancelled",
                        change_type="cancelled",
                        group_id=canc["group_id"],
                        lesson_number=canc["lesson_number"],
                        is_published=True,
                        manually_edited=False,
                        version=next_ver,
                    )
                )
                new_snapshots.append(
                    SchedulePublicationSnapshot(
                        publication_id=publication.id,
                        group_id=canc["group_id"],
                        date=d_obj,
                        lesson_number=canc["lesson_number"],
                        before_data=json.dumps({"summary": _base_summary(canc["group_id"], d_obj, canc["lesson_number"])}),
                        after_data=json.dumps(
                            {
                                "kind": "cancelled",
                                "change_type": "cancelled",
                                "summary": "Скасовано",
                            }
                        ),
                    )
                )

            if new_changes:
                db.add_all(new_changes)
            if new_snapshots:
                db.add_all(new_snapshots)

            await _write_last_check_status(
                db,
                {
                    "run_id": run_id,
                    "checked_at": now_local().isoformat(),
                    "source": source_ua,
                    "status": "published",
                    "changes_count": published_count,
                    "substitutions_count": len(desired_substitutions),
                    "cancelled_count": len(desired_cancelled),
                    "publication_id": publication.id,
                    "groups_ok": len(scope_groups),
                    "groups_failed": groups_failed,
                },
            )
            await db.commit()
            settings_service.invalidate_cache()

        set_active_jobs(0)
        record_successful_import()
        return {
            "status": "success",
            "groups_processed": len(group_ids),
            "groups_ok": len(imported_group_ids),
            "groups_failed": groups_failed,
            "substitutions_found": len(desired_substitutions) + len(aggregated_unresolved_subs),
            "substitutions_saved": len(desired_substitutions),
            "substitutions_updated": 0,
            "substitutions_unresolved": len(aggregated_unresolved_subs),
            "substitutions_orphaned": 0,
            "errors": errors,
            "report": {
                "unresolved": list(aggregated_unresolved.values()),
                "unresolved_substitutions": aggregated_unresolved_subs,
                "substitutions": desired_substitutions,
                "cancelled": desired_cancelled,
                "base_slots": aggregated_base_slots,
                "skipped_base_slots": aggregated_skipped,
                "restored_base_slots": [],
                "skipped_manual": [],
                "skipped_reverted": [],
                "out_of_version": [],
                "anomaly_reasons": [],
                "debug": debug_report,
            },
            "meta": {
                "draft_created": None,
                "publication_id": publication_id,
                "unchanged": unchanged,
                "auto_published": auto_published,
                "is_anomaly": False,
                "anomaly_reasons": [],
                "auto_publish_skipped_reason": "unchanged" if unchanged else None,
                "reason": "same_effective_schedule" if unchanged else "auto_published",
            },
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error("Import error [%s]: %s", error_id, e, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail={
                "msg": "Внутрішня помилка імпорту",
                "error_id": error_id,
            },
        )
    finally:
        set_active_jobs(0)
