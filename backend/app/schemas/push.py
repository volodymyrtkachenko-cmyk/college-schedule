from datetime import date
from typing import Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, Field, field_validator


class PushKeys(BaseModel):
    auth: str = Field(pattern=r"^[\w-]{22}={0,2}$")
    p256dh: str = Field(pattern=r"^[\w-]{87}=?$")


class BrowserSubscription(BaseModel):
    endpoint: str = Field(max_length=2048)
    keys: PushKeys

    @field_validator("endpoint")
    @classmethod
    def validate_provider(cls, value: str) -> str:
        url = urlsplit(value)
        providers = {
            "fcm.googleapis.com",
            "updates.push.services.mozilla.com",
            "web.push.apple.com",
        }
        host = url.hostname or ""
        allowed = host in providers or host.endswith(".notify.windows.com")
        if (url.scheme != "https" or not allowed or url.netloc != host
                or not url.path.startswith("/") or url.fragment or not value.isascii()
                or any(c in value for c in "\\\r\n\t ")):
            raise ValueError("Непідтримуваний сервіс сповіщень")
        return value


class PushToken(BaseModel):
    token: str = Field(pattern=r"^[0-9a-f]{64}$")


class Preferences(BaseModel):
    evening: bool = False
    changes: bool
    minutes: Literal[0, 5, 10, 15, 30]
    deadlines: list[date] = Field(max_length=60)
    subgroup: Literal[1, 2] | None = None
    quiet: tuple[int, int] | None = None

    @field_validator("quiet")
    @classmethod
    def validate_quiet(cls, interval):
        if interval is not None and (interval[0] == interval[1] or any(not 0 <= minute < 1440 for minute in interval)):
            raise ValueError("Невірний проміжок тиші")
        return interval


class PushRegistration(PushToken):
    subscription: BrowserSubscription
    kind: Literal["group", "teacher"]
    target: int = Field(gt=0, le=2147483647)
    preferences: Preferences
