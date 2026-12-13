import secrets
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from pydantic import BaseModel, Field
from app.config import usable_teacher_pin
from app.core.rate_limit import limiter
from app.core.security import require_roles
from app.core.time import today_local
from app.database import get_db
from app.schemas import (
    LearningModeConfig,
    PublicBellsResponse,
    SemesterDatesSetting,
    SemesterDatesUpdate,
    SemesterStartSetting,
    ShortenedDayItem,
    ShortenedDayTogglePayload,
)
from app.services import cache_rev
from app.services.bells import get_public_bells_payload
from app.services.learning_mode import get_learning_mode_config, save_learning_mode_config
from app.services.settings import SEMESTER_START_KEY, TEACHER_PIN_KEY, settings_service

router = APIRouter(prefix="/settings", tags=["settings"])


def _apply_public_cache_headers(request: Request, response: Response, kind: str, extra: str = "") -> Response | None:
    etag = cache_rev.directory_etag(f"settings-{kind}", extra)
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = "public, max-age=60, stale-while-revalidate=300"
    response.headers["Vary"] = "Accept-Encoding"
    if cache_rev.etag_matches(request.headers.get("if-none-match"), etag):
        return Response(status_code=304, headers=dict(response.headers))
    return None


@router.get("/semester-start", response_model=SemesterStartSetting)
async def get_semester_start(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    cached_resp = _apply_public_cache_headers(request, response, "semester-start")
    if cached_resp is not None:
        return cached_resp
    try:
        value = await settings_service.get_semester_start(db)
    except ValueError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return SemesterStartSetting(value=value)


@router.put("/semester-start", response_model=SemesterStartSetting)
async def update_semester_start(
    payload: SemesterStartSetting,
    db: AsyncSession = Depends(get_db),
    _: object = Depends(require_roles("admin")),
):
    _, semester_end = await settings_service.get_saved_semester_dates(db)
    if semester_end is not None and payload.value > semester_end:
        raise HTTPException(
            status_code=422,
            detail="Дата початку семестру не може бути пізніше за дату завершення",
        )
    value = payload.value
    await settings_service.set(db, SEMESTER_START_KEY, value.isoformat())
    return SemesterStartSetting(value=value)


@router.get("/learning-mode", response_model=LearningModeConfig)
async def get_learning_mode(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    cached_resp = _apply_public_cache_headers(request, response, "learning-mode")
    if cached_resp is not None:
        return cached_resp
    return await get_learning_mode_config(db)


@router.put("/learning-mode", response_model=LearningModeConfig)
async def update_learning_mode(
    payload: LearningModeConfig,
    db: AsyncSession = Depends(get_db),
    _: object = Depends(require_roles("admin")),
):
    await save_learning_mode_config(db, payload)
    return payload


@router.get("/semester-dates", response_model=SemesterDatesSetting)
async def get_semester_dates(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    cached_resp = _apply_public_cache_headers(request, response, "semester-dates")
    if cached_resp is not None:
        return cached_resp
    try:
        start, end = await settings_service.get_saved_semester_dates(db)
    except ValueError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    return SemesterDatesSetting(
        semester_start=start,
        semester_end=end,
        configured=start is not None and end is not None,
    )


@router.put("/semester-dates", response_model=SemesterDatesSetting)
async def update_semester_dates(
    payload: SemesterDatesUpdate,
    db: AsyncSession = Depends(get_db),
    _: object = Depends(require_roles("admin")),
):
    await settings_service.set_semester_dates(
        db, payload.semester_start, payload.semester_end
    )
    return SemesterDatesSetting(
        semester_start=payload.semester_start,
        semester_end=payload.semester_end,
        configured=True,
    )


class VerifyTeacherPinRequest(BaseModel):
    pin: str


class VerifyTeacherPinResponse(BaseModel):
    valid: bool


class TeacherPinSetting(BaseModel):
    pin: str


class TeacherPinUpdate(BaseModel):
    pin: str = Field(min_length=1, max_length=50)


@router.post("/verify-teacher-pin", response_model=VerifyTeacherPinResponse)
@limiter.limit("10/minute")
async def verify_teacher_pin(
    request: Request,
    payload: VerifyTeacherPinRequest,
    db: AsyncSession = Depends(get_db),
):
    expected = (await settings_service.get_teacher_pin(db) or "").strip()
    provided = (payload.pin or "").strip()
    is_valid = bool(expected and provided and secrets.compare_digest(provided.encode(), expected.encode()))
    return VerifyTeacherPinResponse(valid=is_valid)


@router.get("/teacher-pin", response_model=TeacherPinSetting)
async def get_teacher_pin_setting(
    db: AsyncSession = Depends(get_db),
    _: object = Depends(require_roles("admin")),
):
    pin = await settings_service.get_teacher_pin(db)
    return TeacherPinSetting(pin=pin)


@router.put("/teacher-pin", response_model=TeacherPinSetting)
async def update_teacher_pin_setting(
    payload: TeacherPinUpdate,
    db: AsyncSession = Depends(get_db),
    _: object = Depends(require_roles("admin")),
):
    pin = usable_teacher_pin(payload.pin)
    if not pin:
        raise HTTPException(422, "Вкажіть власний PIN-код замість порожнього або стандартного.")
    await settings_service.set(db, TEACHER_PIN_KEY, pin)
    return TeacherPinSetting(pin=pin)


@router.get("/bells", response_model=PublicBellsResponse)
async def get_public_bells(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    cached_resp = _apply_public_cache_headers(request, response, "bells", today_local().isoformat())
    if cached_resp is not None:
        return cached_resp
    return await get_public_bells_payload(db)


@router.get("/shortened-days", response_model=list[ShortenedDayItem])
async def list_shortened_days(request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    cached_resp = _apply_public_cache_headers(request, response, "shortened-days")
    if cached_resp is not None:
        return cached_resp
    items = await settings_service.get_shortened_days(db)
    return [ShortenedDayItem(date=it["date"], reason=it.get("reason")) for it in items]


@router.post("/shortened-days", response_model=list[ShortenedDayItem])
async def add_shortened_day_setting(
    payload: ShortenedDayItem,
    db: AsyncSession = Depends(get_db),
    _: object = Depends(require_roles("admin")),
):
    items = await settings_service.add_shortened_day(db, payload.date, payload.reason)
    return [ShortenedDayItem(date=it["date"], reason=it.get("reason")) for it in items]


@router.delete("/shortened-days/{date_str}", response_model=list[ShortenedDayItem])
async def delete_shortened_day_setting(
    date_str: str,
    db: AsyncSession = Depends(get_db),
    _: object = Depends(require_roles("admin")),
):
    try:
        from datetime import date as _date
        target_date = _date.fromisoformat(date_str)
    except ValueError:
        raise HTTPException(400, "Невірний формат дати. Очікується YYYY-MM-DD")
    items = await settings_service.remove_shortened_day(db, target_date)
    return [ShortenedDayItem(date=it["date"], reason=it.get("reason")) for it in items]


@router.post("/shortened-days/toggle")
async def toggle_shortened_day_setting(
    payload: ShortenedDayTogglePayload,
    db: AsyncSession = Depends(get_db),
    _: object = Depends(require_roles("admin")),
):
    is_shortened = await settings_service.toggle_shortened_day(db, payload.date, payload.reason)
    return {"date": payload.date.isoformat(), "is_shortened": is_shortened}
