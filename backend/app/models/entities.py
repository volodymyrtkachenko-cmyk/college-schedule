import sqlalchemy as sa
from datetime import date, datetime, time, timezone
from typing import Optional
from sqlalchemy import Table, Column, Boolean, CheckConstraint, Date, DateTime, ForeignKey, Integer, String, Text, Time, UniqueConstraint, Index
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.database import Base

user_group_access = Table(
    "user_group_access",
    Base.metadata,
    Column("user_id", ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
    Column("group_id", ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True),
)

schedule_period_groups = Table(
    "schedule_period_groups",
    Base.metadata,
    Column("period_id", ForeignKey("schedule_periods.id", ondelete="CASCADE"), primary_key=True),
    Column("group_id", ForeignKey("groups.id", ondelete="CASCADE"), primary_key=True),
)

class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(100), unique=True, index=True)
    email: Mapped[Optional[str]] = mapped_column(String(255), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(255))
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(20), default="viewer")
    session_version: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    allowed_groups: Mapped[list["Group"]] = relationship(secondary=user_group_access, back_populates="managers")

class Faculty(Base):
    __tablename__ = "faculties"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255), unique=True)
    short_name: Mapped[Optional[str]] = mapped_column(String(50))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    groups: Mapped[list["Group"]] = relationship(back_populates="faculty")

class Group(Base):
    __tablename__ = "groups"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100), unique=True, index=True)
    faculty_id: Mapped[Optional[int]] = mapped_column(ForeignKey("faculties.id"), nullable=True, index=True)
    curator_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id", ondelete="SET NULL"), nullable=True, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))
    year_of_admission: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    faculty: Mapped["Faculty"] = relationship(back_populates="groups")
    schedules: Mapped[list["Schedule"]] = relationship(back_populates="group")
    curriculums: Mapped[list["Curriculum"]] = relationship(back_populates="group")
    managers: Mapped[list["User"]] = relationship(secondary=user_group_access, back_populates="allowed_groups")

    @property
    def course(self) -> Optional[int]:
        from app.services.learning_mode import infer_year_of_admission
        from app.core.time import today_local
        year = self.year_of_admission or infer_year_of_admission(self.name)
        if not year:
            return None
        today = today_local()
        # Якщо зараз вересень або пізніше, академічний рік почався в цьому році
        # Якщо до вересня, то академічний рік почався минулого року
        current_academic_start_year = today.year if today.month >= 8 else today.year - 1
        course = current_academic_start_year - year + 1
        # Зазвичай курс від 1 до 4 (або 5)
        return max(1, course)

class Teacher(Base):
    __tablename__ = "teachers"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255), index=True)
    full_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))
    email: Mapped[Optional[str]] = mapped_column(String(255), nullable=True)
    room: Mapped[Optional[str]] = mapped_column(String(100))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    
    schedules: Mapped[list["Schedule"]] = relationship(
        back_populates="teacher", foreign_keys="Schedule.teacher_id"
    )
    curriculums: Mapped[list["Curriculum"]] = relationship(back_populates="teacher", foreign_keys="Curriculum.teacher_id")
    constraints: Mapped[list["TeacherConstraint"]] = relationship(back_populates="teacher")


class Subject(Base):
    __tablename__ = "subjects"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255), unique=True)
    short_name: Mapped[Optional[str]] = mapped_column(String(50))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    schedules: Mapped[list["Schedule"]] = relationship(back_populates="subject")
    curriculums: Mapped[list["Curriculum"]] = relationship(back_populates="subject")

class ScheduleVersion(Base):
    __tablename__ = "schedule_versions"
    __table_args__ = (
        CheckConstraint("valid_from <= valid_until", name="ck_version_dates"),
        CheckConstraint("length(trim(name)) > 0 AND length(name) <= 255", name="ck_version_name"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255))
    valid_from: Mapped[date] = mapped_column(Date, index=True)
    valid_until: Mapped[date] = mapped_column(Date, index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    
    schedules: Mapped[list["Schedule"]] = relationship(back_populates="version", cascade="all, delete-orphan")

class Schedule(Base):
    __tablename__ = "schedule"
    __table_args__ = (
        CheckConstraint("lesson_number BETWEEN 1 AND 4", name="chk_schedule_lesson_number"),
        Index("ix_schedule_group_day", "group_id", "day_of_week"),
        Index("ix_schedule_teacher_day", "teacher_id", "day_of_week"),
        Index("ix_schedule_second_teacher_day", "second_teacher_id", "day_of_week"),
        Index("ix_schedule_active_lookup", "version_id", "is_active", "day_of_week", "group_id"),
        # Часткові індекси для активних записів (створені міграцією 20261117_audit_missing_indexes).
        Index("ix_schedule_grp_ver_day_active", "group_id", "version_id", "day_of_week", "lesson_number",
              postgresql_where=sa.text("is_active")),
        Index("ix_schedule_t1_active", "teacher_id", "version_id", "day_of_week",
              postgresql_where=sa.text("is_active")),
        Index("ix_schedule_t2_active", "second_teacher_id", "version_id", "day_of_week",
              postgresql_where=sa.text("is_active AND second_teacher_id IS NOT NULL")),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id"), index=True)
    # Окремі індекси на teacher_id/second_teacher_id не потрібні: їх покривають
    # ix_schedule_teacher_day / ix_schedule_second_teacher_day та часткові *_active.
    teacher_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id"))
    second_teacher_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id"), nullable=True)
    subject_id: Mapped[int] = mapped_column(ForeignKey("subjects.id"), index=True)
    stream_id: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    day_of_week: Mapped[int] = mapped_column(Integer, index=True)
    lesson_number: Mapped[int] = mapped_column(Integer, nullable=False)
    week_type: Mapped[str] = mapped_column(String(20), default="both")  # numerator, denominator, both
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_replacement: Mapped[bool] = mapped_column(Boolean, default=False)
    room_override: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    version_id: Mapped[Optional[int]] = mapped_column(ForeignKey("schedule_versions.id", ondelete="CASCADE"), nullable=True, index=True)
    effective_from: Mapped[Optional[date]] = mapped_column(Date, nullable=True, index=True)
    effective_until: Mapped[Optional[date]] = mapped_column(Date, nullable=True, index=True)
    
    group: Mapped["Group"] = relationship(back_populates="schedules")
    version: Mapped[Optional["ScheduleVersion"]] = relationship(back_populates="schedules")
    teacher: Mapped[Optional["Teacher"]] = relationship(
        back_populates="schedules", foreign_keys=[teacher_id]
    )
    second_teacher: Mapped[Optional["Teacher"]] = relationship(foreign_keys=[second_teacher_id])
    subject: Mapped["Subject"] = relationship(back_populates="schedules")


class Feedback(Base):
    __tablename__ = "feedback"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    message: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))

class Setting(Base):
    __tablename__ = "settings"
    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[str] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))

class TokenBlocklist(Base):
    __tablename__ = "token_blocklist"
    id: Mapped[int] = mapped_column(primary_key=True)
    jti: Mapped[str] = mapped_column(String(36), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))

class BellSchedule(Base):
    __tablename__ = "bell_schedule"
    id: Mapped[int] = mapped_column(primary_key=True)
    lesson_number: Mapped[int] = mapped_column(Integer, unique=True, index=True)
    start_time: Mapped[time] = mapped_column(Time, nullable=False)
    end_time: Mapped[time] = mapped_column(Time, nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)

class ScheduleOverride(Base):
    __tablename__ = "schedule_override"
    __table_args__ = (
        UniqueConstraint("group_id", "date", "lesson_number", name="uq_schedule_override_cell"),
        Index("ix_override_date_group", "date", "group_id", "lesson_number"),
        Index("ix_override_teacher", "date", "teacher_id", "second_teacher_id"),
        Index("ix_override_group_moved", "group_id", "moved_to_date", "moved_to_lesson"),
        Index("ix_override_teacher_date", "teacher_id", "date", postgresql_where=sa.text("teacher_id IS NOT NULL")),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    schedule_id: Mapped[Optional[int]] = mapped_column(ForeignKey("schedule.id", ondelete="SET NULL"), index=True)
    # FK без ON DELETE — як у продакшн-схемі: видалення групи/викладача/предмета,
    # на які ще посилаються заміни, має падати, а не мовчки стирати або обнуляти заміни.
    # Код злиття дублікатів (curriculum_dedup) спершу перенаправляє посилання.
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", name="fk_schedule_override_group_id"), index=True)
    date: Mapped[date] = mapped_column(Date, index=True)
    lesson_number: Mapped[int] = mapped_column(Integer, nullable=False)
    teacher_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id"))
    second_teacher_id: Mapped[Optional[int]] = mapped_column(
        ForeignKey("teachers.id", name="fk_schedule_override_second_teacher_id"), nullable=True)
    subject_id: Mapped[Optional[int]] = mapped_column(ForeignKey("subjects.id"))
    stream_id: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    room: Mapped[Optional[str]] = mapped_column(String(100))
    cancelled: Mapped[bool] = mapped_column(Boolean, default=False)
    moved_to_date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    moved_to_lesson: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    
    group: Mapped["Group"] = relationship()
    subject: Mapped[Optional["Subject"]] = relationship()
    teacher: Mapped[Optional["Teacher"]] = relationship(foreign_keys=[teacher_id])
    second_teacher: Mapped[Optional["Teacher"]] = relationship(foreign_keys=[second_teacher_id])
    schedule: Mapped[Optional["Schedule"]] = relationship()


class SchedulePeriod(Base):
    __tablename__ = "schedule_periods"
    __table_args__ = (
        CheckConstraint("period_type IN ('theory', 'session', 'practice', 'holiday', 'diploma', 'attestation')", name="ck_schedule_period_type"),
        CheckConstraint("start_date <= end_date", name="ck_schedule_period_dates"),
        Index("ix_schedule_period_dates", "start_date", "end_date"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(255))
    period_type: Mapped[str] = mapped_column(String(20))
    start_date: Mapped[date] = mapped_column(Date, index=True)
    end_date: Mapped[date] = mapped_column(Date, index=True)

    groups: Mapped[list["Group"]] = relationship(secondary=schedule_period_groups)
    slots: Mapped[list["SchedulePeriodSlot"]] = relationship(
        back_populates="period", cascade="all, delete-orphan"
    )


class SchedulePeriodSlot(Base):
    __tablename__ = "schedule_period_slots"
    __table_args__ = (
        UniqueConstraint("period_id", "group_id", "day_of_week", "lesson_number", name="uq_period_group_slot"),
        CheckConstraint("day_of_week BETWEEN 1 AND 5", name="ck_period_slot_weekday"),
        CheckConstraint("lesson_number BETWEEN 1 AND 4", name="ck_period_slot_lesson"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    period_id: Mapped[int] = mapped_column(ForeignKey("schedule_periods.id", ondelete="CASCADE"), index=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), index=True)
    subject_id: Mapped[int] = mapped_column(ForeignKey("subjects.id"), index=True)
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id"), index=True)
    second_teacher_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id"), nullable=True, index=True)
    day_of_week: Mapped[int] = mapped_column(Integer)
    lesson_number: Mapped[int] = mapped_column(Integer, nullable=False)
    room_override: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    source: Mapped[str] = mapped_column(String(50), default="manual")

    period: Mapped["SchedulePeriod"] = relationship(back_populates="slots")
    group: Mapped["Group"] = relationship()
    subject: Mapped["Subject"] = relationship()
    teacher: Mapped["Teacher"] = relationship(foreign_keys=[teacher_id])
    second_teacher: Mapped[Optional["Teacher"]] = relationship(foreign_keys=[second_teacher_id])

    @property
    def week_type(self) -> str:
        return "both"


class ImportedScheduleChange(Base):
    __tablename__ = "imported_schedule_changes"
    __table_args__ = (
        UniqueConstraint("date", "group_id", "lesson_number", "version", name="uq_imported_schedule_change_cell_version"),
        CheckConstraint("kind IN ('substitution', 'cancelled')", name="ck_imported_schedule_change_kind"),
        CheckConstraint("lesson_number BETWEEN 1 AND 4", name="ck_imported_schedule_change_lesson"),
        # Часткові індекси опублікованих змін (див. 20261117_audit_missing_indexes).
        Index("ix_imp_pub_cell_latest", "group_id", "date", "lesson_number", sa.desc("version"),
              postgresql_where=sa.text("is_published")),
        Index("ix_imp_pub_teacher_date", "teacher_id", "date", postgresql_where=sa.text("is_published")),
        Index("ix_imp_changes_lookup", "date", "is_published", "group_id", "lesson_number", sa.desc("version")),
        Index("ix_imp_changes_teacher", "date", "is_published", "teacher_id", "second_teacher_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    draft_id: Mapped[Optional[int]] = mapped_column(ForeignKey("schedule_drafts.id", ondelete="SET NULL"), nullable=True, index=True)
    publication_id: Mapped[Optional[int]] = mapped_column(ForeignKey("schedule_publications.id", ondelete="CASCADE"), nullable=True, index=True)
    date: Mapped[date] = mapped_column(Date, index=True)
    kind: Mapped[str] = mapped_column(String(20))
    change_type: Mapped[Optional[str]] = mapped_column(String(20), nullable=True, default="substitution")
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), index=True)
    subject_id: Mapped[Optional[int]] = mapped_column(ForeignKey("subjects.id"), nullable=True)
    teacher_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id"), nullable=True)
    second_teacher_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id"), nullable=True)
    lesson_number: Mapped[int] = mapped_column(Integer, nullable=False)
    room_override: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    is_published: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    manually_edited: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)

    draft: Mapped[Optional["ScheduleDraft"]] = relationship()
    group: Mapped["Group"] = relationship()
    subject: Mapped[Optional["Subject"]] = relationship()
    teacher: Mapped[Optional["Teacher"]] = relationship(foreign_keys=[teacher_id])
    second_teacher: Mapped[Optional["Teacher"]] = relationship(foreign_keys=[second_teacher_id])

    @property
    def week_type(self) -> str:
        return "both"

    @property
    def is_same_day_swap(self) -> bool:
        return self.change_type == "swap"


class AcademicTerm(Base):
    __tablename__ = "academic_terms"
    __table_args__ = (
        CheckConstraint("start_date < end_date", name="ck_academic_term_dates"),
        CheckConstraint("length(trim(name)) > 0 AND length(name) <= 100", name="ck_academic_term_name"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    academic_year: Mapped[str] = mapped_column(String(20), default="2025/2026")
    semester_number: Mapped[int] = mapped_column(Integer, default=1)
    start_date: Mapped[date] = mapped_column(Date, index=True)
    end_date: Mapped[date] = mapped_column(Date, index=True)
    total_weeks: Mapped[int] = mapped_column(Integer, default=17)
    is_current: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE")  # ACTIVE, PLANNING, ARCHIVED
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))

    course_schedules: Mapped[list["TermCourseSchedule"]] = relationship(
        back_populates="term", cascade="all, delete-orphan"
    )
    curriculums: Mapped[list["Curriculum"]] = relationship(
        back_populates="term", cascade="all, delete-orphan"
    )
    teacher_constraints: Mapped[list["TeacherConstraint"]] = relationship(
        back_populates="term", cascade="all, delete-orphan"
    )
    drafts: Mapped[list["ScheduleDraft"]] = relationship(back_populates="term")


class TermCourseSchedule(Base):
    __tablename__ = "term_course_schedules"
    __table_args__ = (
        UniqueConstraint("term_id", "course", name="uq_term_course_schedule"),
        CheckConstraint("course BETWEEN 1 AND 4", name="ck_term_course_schedule_course"),
        CheckConstraint("practice_weeks >= 0 AND practice_weeks <= total_weeks", name="ck_term_course_schedule_practice"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    term_id: Mapped[int] = mapped_column(ForeignKey("academic_terms.id", ondelete="CASCADE"), index=True)
    course: Mapped[int] = mapped_column(Integer)
    total_weeks: Mapped[int] = mapped_column(Integer, default=17)
    practice_weeks: Mapped[int] = mapped_column(Integer, default=0)
    practice_timing: Mapped[str] = mapped_column(String(20), default="NONE")  # START, MIDDLE, END, NONE
    practice_start_week: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    practice_end_week: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    theory_weeks: Mapped[int] = mapped_column(Integer, default=17)

    term: Mapped["AcademicTerm"] = relationship(back_populates="course_schedules")


class Curriculum(Base):
    __tablename__ = "curriculums"
    __table_args__ = (
        UniqueConstraint(
            "term_id", "group_id", "subject_id", "teacher_id", "second_teacher_id",
            "is_stream", "stream_id", name="uq_curriculum_assignment",
        ),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    term_id: Mapped[Optional[int]] = mapped_column(ForeignKey("academic_terms.id", ondelete="CASCADE"), nullable=True, index=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id"), index=True)
    subject_id: Mapped[int] = mapped_column(ForeignKey("subjects.id"), index=True)
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id"), index=True)
    second_teacher_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id"), nullable=True, index=True)
    pairs_per_2_weeks: Mapped[int] = mapped_column(Integer)
    total_hours: Mapped[int] = mapped_column(Integer, default=0)
    is_stream: Mapped[bool] = mapped_column(Boolean, default=False)
    stream_id: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    strict_day: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    strict_lesson: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    require_week: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    allow_multiple_per_day: Mapped[bool] = mapped_column(default=False)
    is_fixed: Mapped[bool] = mapped_column(Boolean, default=False)
    
    term: Mapped[Optional["AcademicTerm"]] = relationship(back_populates="curriculums")
    group: Mapped["Group"] = relationship(back_populates="curriculums")
    subject: Mapped["Subject"] = relationship(back_populates="curriculums")
    teacher: Mapped["Teacher"] = relationship(back_populates="curriculums", foreign_keys=[teacher_id])
    second_teacher: Mapped[Optional["Teacher"]] = relationship(foreign_keys=[second_teacher_id])
    slots: Mapped[list["ScheduleSlot"]] = relationship(back_populates="curriculum")

class TeacherConstraint(Base):
    __tablename__ = "teacher_constraints"
    __table_args__ = (
        UniqueConstraint("term_id", "teacher_id", "day_of_week", "lesson_number", name="uq_teacher_constraint_slot"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    term_id: Mapped[Optional[int]] = mapped_column(ForeignKey("academic_terms.id", ondelete="CASCADE"), nullable=True, index=True)
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id"), index=True)
    day_of_week: Mapped[int] = mapped_column(Integer)
    lesson_number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    is_hard_constraint: Mapped[bool] = mapped_column(Boolean, default=True)
    
    term: Mapped[Optional["AcademicTerm"]] = relationship(back_populates="teacher_constraints")
    teacher: Mapped["Teacher"] = relationship(back_populates="constraints")

class ScheduleDraft(Base):
    __tablename__ = "schedule_drafts"
    __table_args__ = (
        Index("ix_schedule_drafts_type_status", "draft_type", "status"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    term_id: Mapped[Optional[int]] = mapped_column(ForeignKey("academic_terms.id", ondelete="SET NULL"), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(255))
    draft_type: Mapped[str] = mapped_column(String(20), default="generated", server_default="generated")
    status: Mapped[str] = mapped_column(String(20), default="draft")
    revision: Mapped[int] = mapped_column(Integer, default=1, server_default="1")

    data: Mapped[Optional[dict]] = mapped_column(sa.JSON, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc))
    
    term: Mapped[Optional["AcademicTerm"]] = relationship(back_populates="drafts")
    slots: Mapped[list["ScheduleSlot"]] = relationship(back_populates="draft")

class ScheduleSlot(Base):
    __tablename__ = "schedule_slots"
    __table_args__ = (
        Index("ix_schedule_slots_draft_day_lesson", "draft_id", "day_of_week", "lesson_number"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    draft_id: Mapped[int] = mapped_column(ForeignKey("schedule_drafts.id", ondelete="CASCADE"), index=True)
    curriculum_id: Mapped[int] = mapped_column(ForeignKey("curriculums.id"), index=True)
    day_of_week: Mapped[int] = mapped_column(Integer)
    lesson_number: Mapped[int] = mapped_column(Integer, nullable=False)
    week_type: Mapped[str] = mapped_column(String(20), default="both")
    room_override: Mapped[Optional[str]] = mapped_column(String(100), nullable=True)
    is_substitution: Mapped[bool] = mapped_column(default=False)
    is_locked: Mapped[bool] = mapped_column(Boolean, default=False, server_default=sa.false(), index=True)
    
    draft: Mapped["ScheduleDraft"] = relationship(back_populates="slots")
    curriculum: Mapped["Curriculum"] = relationship(back_populates="slots")

class EntityAlias(Base):
    __tablename__ = "entity_aliases"
    __table_args__ = (UniqueConstraint("entity_type", "parsed_name", name="uq_entity_alias_name"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    entity_type: Mapped[str] = mapped_column(String(50), index=True) # "subject", "teacher", "group"
    parsed_name: Mapped[str] = mapped_column(String(255), index=True)
    actual_id: Mapped[int] = mapped_column(Integer)


class SchedulePublication(Base):
    __tablename__ = "schedule_publications"
    __table_args__ = (
        Index("ix_schedule_publications_reverted_id", "is_reverted", "id"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    version_id: Mapped[Optional[int]] = mapped_column(ForeignKey("schedule_versions.id", ondelete="CASCADE"), nullable=True, index=True)
    actor_id: Mapped[Optional[int]] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    timestamp: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(timezone.utc))
    scope_manifest: Mapped[str] = mapped_column(Text)
    source_fingerprint: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    is_reverted: Mapped[bool] = mapped_column(Boolean, default=False)

    @property
    def source(self) -> str:
        if self.scope_manifest:
            try:
                import json
                return json.loads(self.scope_manifest).get("source", "manual")
            except Exception:
                pass
        return "manual"

    @property
    def changes_count(self) -> int:
        if self.scope_manifest:
            try:
                import json
                return json.loads(self.scope_manifest).get("changes_count", 0)
            except Exception:
                pass
        return 0

class SchedulePublicationSnapshot(Base):
    __tablename__ = "schedule_publication_snapshots"
    id: Mapped[int] = mapped_column(primary_key=True)
    publication_id: Mapped[int] = mapped_column(ForeignKey("schedule_publications.id", ondelete="CASCADE"), index=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id"), index=True)
    date: Mapped[Optional[date]] = mapped_column(Date, nullable=True)
    lesson_number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    before_data: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    after_data: Mapped[Optional[str]] = mapped_column(Text, nullable=True)


class AcademicEvent(Base):
    __tablename__ = "schedule_events"
    __table_args__ = (
        Index("ix_schedule_events_group_date", "group_id", "event_date"),
        Index("ix_events_teacher_date", "teacher_id", "event_date"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False)
    subject_id: Mapped[Optional[int]] = mapped_column(ForeignKey("subjects.id", ondelete="SET NULL"), nullable=True, index=True)
    teacher_id: Mapped[Optional[int]] = mapped_column(ForeignKey("teachers.id", ondelete="SET NULL"), nullable=True)

    title: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    custom_subject: Mapped[Optional[str]] = mapped_column(String(200), nullable=True)
    event_type: Mapped[str] = mapped_column(String(32), default="exam", nullable=False)  # exam | consultation | credit | defense | general
    event_date: Mapped[date] = mapped_column(Date, nullable=False)
    lesson_number: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    start_time: Mapped[str] = mapped_column(String(10), nullable=False, default="09:00")
    end_time: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    room: Mapped[Optional[str]] = mapped_column(String(50), nullable=True)
    note: Mapped[Optional[str]] = mapped_column(String(500), nullable=True)

    group: Mapped["Group"] = relationship("Group")
    subject: Mapped[Optional["Subject"]] = relationship("Subject")
    teacher: Mapped[Optional["Teacher"]] = relationship("Teacher")


class GroupStudent(Base):
    __tablename__ = "group_students"
    __table_args__ = (
        UniqueConstraint("group_id", "classroom_user_id", name="uq_group_student_uid"),
        Index("ix_group_students_lower_email", sa.text("lower(email)")),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    classroom_user_id: Mapped[str] = mapped_column(String(64), nullable=False, index=True)
    full_name: Mapped[str] = mapped_column(String(150), nullable=False)
    email: Mapped[Optional[str]] = mapped_column(String(150), nullable=True, index=True)
    photo_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    group: Mapped["Group"] = relationship("Group")


class ClassroomGroupBinding(Base):
    __tablename__ = "classroom_group_bindings"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), unique=True, nullable=False)
    course_id: Mapped[str] = mapped_column(String(64), nullable=False)
    course_name: Mapped[str] = mapped_column(String(200), nullable=False)
    refresh_token: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    access_token: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)

    group: Mapped["Group"] = relationship("Group")


class ClassroomCredential(Base):
    __tablename__ = "classroom_credentials"
    __table_args__ = (
        UniqueConstraint("group_id", "google_user_id", name="uq_classroom_cred_group_user"),
        Index("ix_classroom_cred_active_sync", "group_id", "is_active", "needs_relink"),
        Index("ix_classroom_cred_lower_email", sa.text("lower(email)")),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    google_user_id: Mapped[str] = mapped_column(String(128), nullable=False, index=True)
    email: Mapped[Optional[str]] = mapped_column(String(150), nullable=True, index=True)
    student_name: Mapped[Optional[str]] = mapped_column(String(150), nullable=True)
    photo_url: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    subgroup: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    refresh_token: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    last_synced_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_error: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    fail_count: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    next_attempt_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1", nullable=False)
    needs_relink: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0", nullable=False)
    last_refresh_ok_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    last_client_seen_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    granted_scopes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    personal_cache_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    personal_cache_at: Mapped[Optional[datetime]] = mapped_column(DateTime(timezone=True), nullable=True)
    client_state_json: Mapped[Optional[str]] = mapped_column(Text, nullable=True)

    group: Mapped["Group"] = relationship("Group")


class ClassroomTaskBrief(Base):
    """Cached concise brief (summary, steps, estimated minutes, work format) per group Classroom task."""

    __tablename__ = "classroom_task_briefs"
    __table_args__ = (
        UniqueConstraint("group_id", "task_url", name="uq_classroom_task_brief_group_url"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    group_id: Mapped[int] = mapped_column(ForeignKey("groups.id", ondelete="CASCADE"), nullable=False, index=True)
    task_url: Mapped[str] = mapped_column(String(512), nullable=False, index=True)
    coursework_id: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    content_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    steps_json: Mapped[str] = mapped_column(Text, nullable=False, default="[]", server_default="[]")
    estimated_minutes: Mapped[Optional[int]] = mapped_column(Integer, nullable=True)
    work_format: Mapped[str] = mapped_column(String(24), nullable=False, default="pc", server_default="pc")
    source: Mapped[str] = mapped_column(String(24), nullable=False, default="heuristic", server_default="heuristic")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        default=lambda: datetime.now(timezone.utc),
    )

    group: Mapped["Group"] = relationship("Group")


class DatedEdit(Base):
    __tablename__ = "dated_edits"
    __table_args__ = (
        # Останній запис по клітинці (/health/edits) та перевірка «новіших» правок при відкаті.
        Index("ix_dated_edits_cell", "group_id", "date", "number", "id"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    operation: Mapped[str] = mapped_column(String(32), index=True)
    action: Mapped[str] = mapped_column(String(64))
    actor: Mapped[str] = mapped_column(String(255))
    created: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    group_id: Mapped[int] = mapped_column(Integer)
    date: Mapped[date] = mapped_column(Date)
    number: Mapped[int] = mapped_column(Integer)
    snapshot: Mapped[dict] = mapped_column(sa.JSON)
    reversible: Mapped[bool] = mapped_column(Boolean)
