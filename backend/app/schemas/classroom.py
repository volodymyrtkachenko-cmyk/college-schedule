from datetime import date
from typing import Any, Optional

from pydantic import BaseModel


class ClassroomSyncRequest(BaseModel):
    code: Optional[str] = None
    access_token: Optional[str] = None
    refresh_token: Optional[str] = None
    session_token: Optional[str] = None
    google_user_id: Optional[str] = None
    email: Optional[str] = None
    group_id: Optional[int] = None
    week_start: Optional[date] = None
    quiet: bool = False
    client_state: Optional[dict[str, Any]] = None


class ClassroomDisconnectRequest(BaseModel):
    group_id: Optional[int] = None
    google_user_id: Optional[str] = None
    access_token: Optional[str] = None
    refresh_token: Optional[str] = None
    session_token: Optional[str] = None


class ClassroomUserSubmissionsRequest(BaseModel):
    group_id: Optional[int] = None
    google_user_id: Optional[str] = None
    email: Optional[str] = None
    access_token: Optional[str] = None
    refresh_token: Optional[str] = None
    session_token: Optional[str] = None
    client_state: Optional[dict[str, Any]] = None
    max_cache_age_seconds: Optional[int] = None


class ClassroomClientStateRequest(BaseModel):
    group_id: Optional[int] = None
    google_user_id: Optional[str] = None
    email: Optional[str] = None
    access_token: Optional[str] = None
    session_token: Optional[str] = None
    client_state: dict[str, Any]


class BulkStudentsPayload(BaseModel):
    raw_text: str
    replace_existing: bool = False
