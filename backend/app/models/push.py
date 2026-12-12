from sqlalchemy import JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class PushDevice(Base):
    __tablename__ = "push_devices"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    endpoint_hash: Mapped[str] = mapped_column(String(64), unique=True)
    subscription: Mapped[str] = mapped_column(Text)
    scope: Mapped[str] = mapped_column(String(32))
    preferences: Mapped[dict] = mapped_column(JSON)
    history: Mapped[dict] = mapped_column(JSON, default=dict)
