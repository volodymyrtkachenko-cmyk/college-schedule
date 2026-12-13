import asyncio
import secrets
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.rate_limit import limiter
from app.database import get_db
from app.models.push import PushDevice
from app.schemas.push import PushRegistration, PushToken
from app.services import push

router = APIRouter(prefix="/push", tags=["push"])


@router.get("/key")
async def key():
    return {"publicKey": push.public_key()}


@router.post("/subscribe")
@limiter.limit("15/minute")
async def subscribe(request: Request, data: PushRegistration, db: AsyncSession = Depends(get_db)):
    if not push.public_key():
        raise HTTPException(503, "Сервіс сповіщень не налаштовано")
    try:
        await push.register(db, data)
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"ok": True}


@router.post("/unsubscribe")
@limiter.limit("15/minute")
async def unsubscribe(request: Request, data: PushToken, db: AsyncSession = Depends(get_db)):
    await push.unregister(db, data.token)
    return {"ok": True}


@router.post("/test")
@limiter.limit("3/minute")
async def test_notification(request: Request, data: PushToken, db: AsyncSession = Depends(get_db)):
    if not push.public_key():
        raise HTTPException(503, "Фонові сповіщення недоступні")
    device = await db.get(PushDevice, push.digest(data.token))
    if not device:
        raise HTTPException(404, "Увімкніть сповіщення повторно")
    try:
        status = await asyncio.to_thread(
            push.deliver, device.subscription, "Тестове сповіщення · Розклад ДФКР", secrets.token_hex(10)
        )
    except Exception:
        raise HTTPException(502, "Не вдалося передати сповіщення") from None
    if status in (404, 410):
        raise HTTPException(410, "Підписка застаріла. Увімкніть сповіщення повторно.")
    if not 200 <= status < 300:
        raise HTTPException(502, "Сервіс доставки відхилив сповіщення")
    return {"ok": True}
