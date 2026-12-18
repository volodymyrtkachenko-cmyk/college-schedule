import logging
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import List, Optional
from urllib.parse import parse_qs, urlsplit
from selectolax.parser import HTMLParser
import re

@dataclass
class ParsedLesson:
    date: str
    group_name: str
    lesson_number: int
    subject_name: Optional[str]
    teacher_name: Optional[str] = None
    room: Optional[str] = None
    is_substitution: bool = False
    is_cancelled: bool = False

@dataclass
class ParsedWeek:
    groups: List[str] = field(default_factory=list)
    lessons: List[ParsedLesson] = field(default_factory=list)
    week_type: str = "both"  # "numerator", "denominator", "both"
    active_group: Optional[str] = None
    week_start: Optional[date] = None

class ParseError(Exception):
    pass

logger = logging.getLogger(__name__)

class KREParser:
    def parse(self, html: str) -> ParsedWeek:
        tree = HTMLParser(html)
        week = ParsedWeek()
        
        parity_node = tree.css_first(".ktt-week__parity")
        if parity_node:
            parity_text = parity_node.text(strip=True).lower()
            if "чисельник" in parity_text:
                week.week_type = "numerator"
            elif "знаменник" in parity_text:
                week.week_type = "denominator"
                
        # 1. Parse Groups
        group_nodes = tree.css(".ktt-groups a")
        if not group_nodes:
            raise ParseError("No groups found structure might have changed")
            
        week.groups = list(dict.fromkeys([g.text(strip=True) for g in group_nodes if g.text(strip=True)]))
        
        # Find active group
        active_group_node = tree.css_first(".ktt-groups a[aria-current='true']")
        if not active_group_node:
            raise ParseError("Cannot find active group on the page")
        active_group = active_group_node.text(strip=True)
        week.active_group = active_group

        # Resolve week_start (Monday) from active group href ?week=YYYY-MM-DD, falling back to .ktt-day data-day
        active_href = active_group_node.attributes.get("href") or ""
        if active_href:
            week_param = (parse_qs(urlsplit(active_href).query).get("week") or [None])[0]
            if week_param:
                try:
                    d_param = datetime.strptime(week_param.strip(), "%Y-%m-%d").date()
                    week.week_start = d_param - timedelta(days=d_param.weekday())
                except ValueError:
                    pass

        # 2. Parse Days and lessons for the active group
        day_nodes = tree.css(".ktt-day")
        if week.week_start is None:
            for d_node in day_nodes:
                d_attr = d_node.attributes.get("data-day")
                if d_attr:
                    try:
                        d_val = datetime.strptime(d_attr.strip(), "%Y-%m-%d").date()
                        week.week_start = d_val - timedelta(days=d_val.weekday())
                        break
                    except ValueError:
                        continue

        if not day_nodes:
            if week.week_start is not None or tree.css_first(".ktt-week") is not None:
                logger.info("Parsed 0 days for group %s (empty week)", active_group)
                return week
            raise ParseError("No schedule days found")

        # Map start hour to lesson number (approximate logic based on KRE bells)
        # 07:30 -> 0
        # 09:00 -> 1
        # 10:40 -> 2
        # 12:30 -> 3
        # 14:00 -> 4
        bells = {(7, 30): 0, (9, 0): 1, (10, 40): 2, (12, 30): 3, (14, 0): 4, (15, 30): 5}

        def resolve_lesson_number(time_str: str) -> Optional[int]:
            match = re.search(r"(\d{1,2}):(\d{2})", time_str or "")
            if not match:
                return None
            return bells.get((int(match.group(1)), int(match.group(2))))

        for day in day_nodes:
            date_str = day.attributes.get("data-day")
            if not date_str:
                continue
                
            lessons = day.css(".ktt-lesson")
            for lesson_node in lessons:
                class_tokens = set(
                    lesson_node.attributes.get("class", "").split()
                )
                is_substitution = "is-substitution" in class_tokens
                
                is_cancelled = "is-cancelled" in class_tokens
                
                time_b = lesson_node.css_first(".ktt-lesson__time b")
                time_str = time_b.text(strip=True) if time_b else ""
                lesson_number = resolve_lesson_number(time_str)
                
                if lesson_number is None:
                    raise ParseError(f"Unknown bell time '{time_str}' on {date_str} for group {active_group}")
                
                subject_node = lesson_node.css_first(".ktt-lesson__subject")
                subject_name = subject_node.text(strip=True) if subject_node else None
                
                teacher_names = []
                room = None
                meta_nodes = lesson_node.css(".ktt-lesson__meta")
                for meta in meta_nodes:
                    text = meta.text(strip=True)
                    # Прибираємо слово (заміна) незалежно від регістру перед перевіркою
                    if re.search(r'(?i)\(заміна\)', text):
                        is_substitution = True
                    clean_text = re.sub(r'(?i)\(заміна\)', '', text).strip()
                    clean_lower = clean_text.lower()
                    if clean_lower.startswith("аудиторія") or clean_lower.startswith("ауд"):
                        room = re.sub(r'^(?:аудиторія|ауд\.?)\s*', '', clean_text, flags=re.IGNORECASE).strip() or clean_text
                    elif clean_text:
                        teacher_names.append(clean_text)
                
                teacher_name = " / ".join(teacher_names) if teacher_names else None
                
                # Double check badges
                badge = lesson_node.css_first(".ktt-lesson__badge")
                if badge:
                    badge_text = badge.text(strip=True).lower()
                    if "заміна" in badge_text:
                        is_substitution = True
                    if "скасовано" in badge_text:
                        is_cancelled = True
                    
                pl = ParsedLesson(
                    date=datetime.strptime(date_str, "%Y-%m-%d").date(),
                    group_name=active_group,
                    lesson_number=lesson_number,
                    subject_name=subject_name,
                    teacher_name=teacher_name,
                    room=room,
                    is_substitution=is_substitution,
                    is_cancelled=is_cancelled
                )
                existing = next(
                    (
                        item for item in week.lessons
                        if item.date == pl.date
                        and item.group_name == pl.group_name
                        and item.lesson_number == pl.lesson_number
                        and item.subject_name == pl.subject_name
                        and item.is_substitution == pl.is_substitution
                        and item.is_cancelled == pl.is_cancelled
                    ),
                    None,
                )
                if existing:
                    if pl.teacher_name and pl.teacher_name not in (existing.teacher_name or ""):
                        existing.teacher_name = (
                            f"{existing.teacher_name} / {pl.teacher_name}"
                            if existing.teacher_name
                            else pl.teacher_name
                        )
                    if pl.room and pl.room not in (existing.room or ""):
                        existing.room = f"{existing.room} / {pl.room}" if existing.room else pl.room
                else:
                    week.lessons.append(pl)
                
        if len(week.lessons) == 0:
            # Empty week (holidays/practice) is valid; the importer must not treat it as deletions.
            logger.info("Parsed 0 lessons for group %s (empty week)", active_group)

        return week
