import logging
import re
import time
from datetime import datetime, timedelta, timezone
import jwt
from fastapi import APIRouter, Cookie, Depends, HTTPException, Response, status, Request
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, delete
from sqlalchemy.orm import selectinload
from sqlalchemy.ext.asyncio import AsyncSession
from app.core.rate_limit import limiter

logger = logging.getLogger(__name__)

from app.config import settings
from app.core.security import (
    bearer_scheme,
    create_access_token,
    create_refresh_token,
    decode_token,
    get_current_user,
    burn_password_check,
    verify_password,
    verify_password_async,
)
from app.database import get_db
from app.models import User, TokenBlocklist

router = APIRouter(prefix="/auth", tags=["auth"])


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=150)
    # Argon2 hashes any length; the cap stops multi-megabyte bodies from burning CPU.
    password: str = Field(min_length=1, max_length=1024)


class RefreshRequest(BaseModel):
    refresh_token: str | None = Field(default=None, max_length=4096)


class UserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    username: str
    email: str | None
    name: str
    role: str
    is_active: bool
    allowed_groups: list[int] = []


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str | None = None
    token_type: str = "bearer"
    user: UserResponse


def set_refresh_cookie(response: Response, token: str) -> None:
    is_secure = settings.is_cookie_secure
    response.set_cookie(
        key=settings.auth_cookie_name,
        value=token,
        max_age=settings.refresh_token_expire_days * 86400,
        httponly=True,
        secure=is_secure,
        samesite="none" if is_secure else "lax",
        path="/",
    )


_last_blocklist_cleanup: float = 0.0
CLEANUP_INTERVAL_SECONDS = 3600

async def _cleanup_expired_blocklist(db: AsyncSession) -> None:
    global _last_blocklist_cleanup
    now_ts = time.monotonic()
    if now_ts - _last_blocklist_cleanup < CLEANUP_INTERVAL_SECONDS:
        return
    _last_blocklist_cleanup = now_ts
    try:
        cutoff_aware = datetime.now(timezone.utc) - timedelta(days=settings.refresh_token_expire_days + 1)
        cutoff_naive = cutoff_aware.replace(tzinfo=None)
        try:
            await db.execute(delete(TokenBlocklist).where(TokenBlocklist.created_at < cutoff_aware))
        except Exception:
            await db.execute(delete(TokenBlocklist).where(TokenBlocklist.created_at < cutoff_naive))
    except Exception as exc:
        logger.warning("Token blocklist cleanup skipped: %s", exc)


async def _revoke_after_refresh_reuse(db: AsyncSession, user: User, claims: dict) -> None:
    """A refresh token was presented again long after it was rotated.

    Either a stolen copy is being replayed or the legitimate client lost the newer token.
    Both cases are resolved safely by ending every session of this user (OAuth 2.0 BCP,
    refresh token rotation with reuse detection). Only tokens of the current session
    generation trigger this, so an already-revoked old token cannot log the admin out again.
    """
    if claims.get("session_version") != getattr(user, "session_version", 1):
        return
    try:
        user.session_version = getattr(user, "session_version", 1) + 1
        await db.commit()
        logger.warning("Refresh token reuse detected for user_id=%s; all sessions revoked", user.id)
    except Exception as exc:
        await db.rollback()
        logger.warning("Refresh token reuse revocation skipped: %s", exc)


@router.post("/login", response_model=TokenResponse)
@limiter.limit("5/minute")
async def login(request: Request, payload: LoginRequest, response: Response, db: AsyncSession = Depends(get_db)):
    user = await db.scalar(select(User).where(User.username == payload.username).options(selectinload(User.allowed_groups)))
    if user is None or not user.password_hash:
        await burn_password_check(payload.password)
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Неправильне ім'я користувача або пароль")
    if not await verify_password_async(payload.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Неправильне ім'я користувача або пароль")
    if not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Обліковий запис неактивний")
    refresh_token = create_refresh_token(user)
    set_refresh_cookie(response, refresh_token)
    return TokenResponse(
        access_token=create_access_token(user),
        refresh_token=refresh_token,
        user=UserResponse(
            id=user.id, username=user.username, email=user.email, name=user.name, role=user.role, is_active=user.is_active,
            allowed_groups=[g.id for g in user.allowed_groups] if user.allowed_groups else []
        ),
    )


def _verify_csrf_origin(request: Request) -> None:
    if not settings.is_production:
        return
    origin = (request.headers.get("origin") or "").strip()
    if origin:
        if origin not in settings.cors_origins and not re.fullmatch(
            r"https://(www\.)?rozklad-dfkr\.pp\.ua", origin
        ):
            raise HTTPException(status_code=403, detail="Недозволене джерело запиту")
    elif (request.headers.get("sec-fetch-site") or "").lower() == "cross-site":
        # Browsers always send Origin on cross-site POST. A cross-site request without it
        # carries the SameSite=None refresh cookie from an unknown page, so it is refused.
        raise HTTPException(status_code=403, detail="Недозволене джерело запиту")


@router.post("/refresh", response_model=TokenResponse)
@limiter.limit("20/minute")
async def refresh(
    request: Request,
    response: Response,
    payload: RefreshRequest | None = None,
    refresh_cookie: str | None = Cookie(default=None, alias=settings.auth_cookie_name),
    db: AsyncSession = Depends(get_db),
):
    _verify_csrf_origin(request)
    try:
        candidates: list[str] = []
        if payload and payload.refresh_token:
            candidates.append(payload.refresh_token)
        if refresh_cookie and refresh_cookie not in candidates:
            candidates.append(refresh_cookie)
        if not candidates:
            raise HTTPException(status_code=401, detail="Потрібна авторизація")

        selected_user: User | None = None
        selected_jti: str | None = None
        already_blocked: bool = False
        last_exception: Exception | None = None

        for candidate_token in candidates:
            try:
                claims = decode_token(candidate_token, "refresh")
                jti = claims.get("jti")
                try:
                    user_id = int(claims["sub"])
                except (TypeError, ValueError) as exc:
                    raise HTTPException(status_code=401, detail="Некоректний токен") from exc

                user = await db.scalar(
                    select(User).where(User.id == user_id).options(selectinload(User.allowed_groups))
                )
                if user is None or not user.is_active:
                    raise HTTPException(status_code=401, detail="Користувач не активний або не існує")

                token_already_blocked = False
                if jti:
                    is_blocked = await db.scalar(select(TokenBlocklist).where(TokenBlocklist.jti == jti))
                    if is_blocked:
                        token_already_blocked = True
                        blocked_at = getattr(is_blocked, "created_at", None)
                        if blocked_at is not None and blocked_at.tzinfo is None:
                            blocked_at = blocked_at.replace(tzinfo=timezone.utc)
                        now_utc = datetime.now(timezone.utc)
                        # Grace window for network retries and parallel client requests
                        if blocked_at is None or (now_utc - blocked_at).total_seconds() > 60:
                            if len(candidates) > 1 and candidate_token != candidates[-1]:
                                continue
                            await _revoke_after_refresh_reuse(db, user, claims)
                            raise HTTPException(
                                status_code=401,
                                detail="Термін дії сеансу завершився. Будь ласка, увійдіть знову.",
                            )

                if claims.get("session_version") != getattr(user, "session_version", 1):
                    if len(candidates) > 1 and candidate_token != candidates[-1]:
                        continue
                    raise HTTPException(status_code=401, detail="Сесія відкликана. Будь ласка, увійдіть знову.")

                selected_user = user
                selected_jti = jti
                already_blocked = token_already_blocked
                break
            except HTTPException as http_exc:
                last_exception = http_exc
                continue

        if selected_user is None:
            if last_exception:
                raise last_exception
            raise HTTPException(status_code=401, detail="Потрібна авторизація")

        # Snapshot user attributes immediately before any commits/rollbacks
        user_id = selected_user.id
        username = selected_user.username
        email = selected_user.email
        name = selected_user.name
        role = selected_user.role
        is_active = selected_user.is_active
        allowed_groups = [g.id for g in (selected_user.allowed_groups or [])]

        new_access = create_access_token(selected_user)
        new_refresh = create_refresh_token(selected_user)
        set_refresh_cookie(response, new_refresh)

        # Consume the old refresh token safely
        if selected_jti and not already_blocked:
            try:
                exists = await db.scalar(select(TokenBlocklist.id).where(TokenBlocklist.jti == selected_jti))
                if not exists:
                    db.add(TokenBlocklist(jti=selected_jti))
                    await db.commit()
            except Exception as blocklist_exc:
                await db.rollback()
                logger.warning("Token blocklist record skipped: %s", blocklist_exc)

        try:
            await _cleanup_expired_blocklist(db)
            await db.commit()
        except Exception as cleanup_exc:
            await db.rollback()
            logger.debug("Blocklist cleanup commit skipped: %s", cleanup_exc)

        return TokenResponse(
            access_token=new_access,
            refresh_token=new_refresh,
            user=UserResponse(
                id=user_id,
                username=username,
                email=email,
                name=name,
                role=role,
                is_active=is_active,
                allowed_groups=allowed_groups,
            ),
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.exception("Unexpected error in /refresh endpoint")
        raise HTTPException(
            status_code=401, detail="Не вдалося оновити сесію. Будь ласка, увійдіть знову."
        ) from exc



@router.get("/me", response_model=UserResponse)
async def me(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    u = await db.scalar(select(User).where(User.id == user.id).options(selectinload(User.allowed_groups)))
    return UserResponse(
        id=u.id,
        username=u.username,
        email=u.email,
        name=u.name,
        role=u.role,
        is_active=u.is_active,
        allowed_groups=[g.id for g in u.allowed_groups] if u.allowed_groups else []
    )

@router.post("/logout")
async def logout(
    request: Request,
    response: Response,
    payload: RefreshRequest | None = None,
    refresh_cookie: str | None = Cookie(default=None, alias=settings.auth_cookie_name),
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
):
    _verify_csrf_origin(request)
    token_candidates: list[tuple[str, str]] = []
    if payload and payload.refresh_token:
        token_candidates.append((payload.refresh_token, "refresh"))
    if refresh_cookie and refresh_cookie != (payload.refresh_token if payload else None):
        token_candidates.append((refresh_cookie, "refresh"))
    if isinstance(credentials, HTTPAuthorizationCredentials) and credentials.credentials:
        token_candidates.append((credentials.credentials, "access"))

    jtis_to_block: list[str] = []
    for token_candidate, token_type in token_candidates:
        try:
            claims = decode_token(token_candidate, token_type)
        except HTTPException as exc:
            if exc.status_code != 401:
                raise
            # An invalid/expired cookie or token can be removed without a DB write.
            continue
        jti = claims.get("jti")
        if not isinstance(jti, str) or not jti:
            raise HTTPException(401, "Некоректний токен")
        if jti not in jtis_to_block:
            jtis_to_block.append(jti)

    if jtis_to_block:
        try:
            dialect = db.get_bind().dialect.name
            if dialect == "postgresql":
                from sqlalchemy.dialects.postgresql import insert
            elif dialect == "sqlite":
                from sqlalchemy.dialects.sqlite import insert
            else:
                raise RuntimeError("Unsupported auth database")
            statement = insert(TokenBlocklist).values([{"jti": j} for j in jtis_to_block])
            await db.execute(statement.on_conflict_do_nothing(index_elements=["jti"]))
            await db.commit()
        except Exception:
            await db.rollback()
            import logging
            from uuid import uuid4
            error_id = str(uuid4())
            logging.getLogger(__name__).exception("Logout persistence failed [%s]", error_id)
            raise HTTPException(503, detail={
                "msg": "Не вдалося завершити серверний сеанс. Спробуйте ще раз.",
                "error_id": error_id,
            })

    is_secure = settings.is_cookie_secure
    response.delete_cookie(
        key=settings.auth_cookie_name,
        secure=is_secure,
        samesite="none" if is_secure else "lax",
        path="/",
    )
    return {"status": "ok"}

@router.post("/revoke-all")
async def revoke_all(
    response: Response,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db)
):
    """
    Revokes all active sessions for the current user.
    """
    user.session_version = getattr(user, "session_version", 1) + 1
    await db.commit()
    is_secure = settings.is_cookie_secure
    response.delete_cookie(
        key=settings.auth_cookie_name,
        secure=is_secure,
        httponly=True,
        samesite="none" if is_secure else "lax",
        path="/",
    )
    return {"message": "Усі сеанси завершено"}
