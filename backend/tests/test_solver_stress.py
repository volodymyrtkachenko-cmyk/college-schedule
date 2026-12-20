"""Стрес- і граничні тести CP-SAT генератора (app/services/solver.py).

Швидкі тести запускаються завжди. Бенчмарк на масштабі коледжу (25 груп,
47 викладачів) вмикається змінною оточення RUN_SOLVER_BENCH=1:

    cd backend && RUN_SOLVER_BENCH=1 ../.venv/bin/pytest -q -s tests/test_solver_stress.py
"""
import os
import random
import time
from types import SimpleNamespace as NS

import pytest

from app.services import solver as S


# ───────────────────────── синтетичні дані ─────────────────────────

def _curriculum(cid, **kw):
    data = dict(
        id=cid, second_teacher_id=None, is_stream=False, stream_id=None,
        strict_day=None, strict_lesson=None, is_fixed=False, require_week=None,
        allow_multiple_per_day=False, group=None, subject=None,
    )
    data.update(kw)
    return NS(**data)


def make_college(n_groups=25, n_teachers=47, seed=7, load=34, curator=True, blocked_per_teacher=(0, 1, 2)):
    """Навантаження, схоже на реальне: 25 груп по ~34 пари/2 тижні, виховна година в Чт 4-ю пару."""
    rnd = random.Random(seed)
    curr: list = []
    teachers = list(range(1, n_teachers + 1))
    for g in range(1, n_groups + 1):
        curator_id = teachers[(g - 1) % n_teachers]
        group = NS(id=g, name=str(74 + g), curator_id=curator_id if curator else None)
        if curator:
            curr.append(_curriculum(
                len(curr) + 1, group_id=g, subject_id=99, teacher_id=curator_id, pairs_per_2_weeks=2,
                is_fixed=True, strict_day=4, strict_lesson=4, group=group,
                subject=NS(id=99, name="Виховна година"),
            ))
        left, sid = load - (2 if curator else 0), 1
        while left > 0:
            pairs = min(left, rnd.choice([2, 2, 3, 4, 4, 6]))
            curr.append(_curriculum(
                len(curr) + 1, group_id=g, subject_id=sid, teacher_id=rnd.choice(teachers),
                pairs_per_2_weeks=pairs, group=group, subject=NS(id=sid, name=f"Предмет {sid}"),
            ))
            left -= pairs
            sid += 1
    cons = [
        NS(teacher_id=t, day_of_week=rnd.randint(1, 5), lesson_number=rnd.randint(1, 4), is_hard_constraint=True)
        for t in teachers for _ in range(rnd.choice(blocked_per_teacher))
    ]
    return curr, cons


def hard_violations(curr, cons, assignments):
    """Незалежна перевірка жорстких вимог (не використовує код солвера)."""
    by_id = {c.id: c for c in curr}
    errors = []
    counts: dict[int, int] = {}
    for c_id, _d, _s in assignments:
        counts[c_id] = counts.get(c_id, 0) + 1
    for c in curr:
        if counts.get(c.id, 0) != c.pairs_per_2_weeks:
            errors.append(f"curriculum {c.id}: {counts.get(c.id, 0)} != {c.pairs_per_2_weeks}")
    blocked = {
        (k.teacher_id, k.day_of_week - 1, k.lesson_number - 1)
        for k in cons if getattr(k, "is_hard_constraint", True)
    }
    group_slots: dict[tuple, int] = {}
    teacher_units: dict[tuple, set] = {}
    group_days: dict[tuple, set] = {}
    for c_id, d, s in assignments:
        c = by_id[c_id]
        group_slots[(c.group_id, d, s)] = group_slots.get((c.group_id, d, s), 0) + 1
        group_days.setdefault((c.group_id, d), set()).add(s)
        unit = c.stream_id if (c.is_stream and c.stream_id) else f"c{c.id}"
        for t in filter(None, (c.teacher_id, c.second_teacher_id)):
            if (t, d % S.DAYS, s) in blocked:
                errors.append(f"teacher {t} blocked at d={d} s={s}")
            teacher_units.setdefault((t, d, s), set()).add(unit)
    errors += [f"group overlap {k}" for k, n in group_slots.items() if n > 1]
    errors += [f"teacher overlap {k}" for k, units in teacher_units.items() if len(units) > 1]
    for (g, d), slots in group_days.items():
        ordered = sorted(slots)
        if ordered != list(range(ordered[0], ordered[-1] + 1)):
            errors.append(f"group {g} window on day {d}: {ordered}")
    return errors


# ───────────────────────── precheck ─────────────────────────

def test_precheck_does_not_double_count_curator_hour():
    """Куратор з 37 звичайними парами + виховна година вміщується (38 вільних + 2 резервні слоти)."""
    group = NS(id=1, name="85", curator_id=7)
    curr = [
        _curriculum(1, group_id=1, subject_id=99, teacher_id=7, pairs_per_2_weeks=2, is_fixed=True,
                    strict_day=4, strict_lesson=4, group=group, subject=NS(id=99, name="Виховна година")),
    ]
    other_groups = [NS(id=g, name=str(g), curator_id=None) for g in range(2, 6)]
    left, cid = 37, 2
    for g in other_groups:
        take = min(left, 10)
        curr.append(_curriculum(cid, group_id=g.id, subject_id=cid, teacher_id=7, pairs_per_2_weeks=take,
                                allow_multiple_per_day=True, group=g, subject=NS(id=cid, name="X")))
        left -= take
        cid += 1
    problems = S.precheck(curr, [])
    assert not any("викладач" in p for p in problems), problems


def test_precheck_reports_day_pinned_subject_with_two_pairs_per_week():
    group = NS(id=1, name="85", curator_id=None)
    curr = [_curriculum(1, group_id=1, subject_id=1, teacher_id=1, pairs_per_2_weeks=4, is_fixed=True,
                        strict_day=2, group=group, subject=NS(id=1, name="Фізика"))]
    problems = S.precheck(curr, [])
    assert any("прив'язано лише до дня" in p for p in problems), problems


# ───────────────────────── пояснення INFEASIBLE ─────────────────────────

def test_infeasible_explains_two_fixed_lessons_of_one_teacher_in_one_slot():
    curr, cons = make_college(n_groups=4, n_teachers=12, seed=3, blocked_per_teacher=(0,))
    a = next(c for c in curr if c.group_id == 1 and c.subject_id != 99)
    b = next(c for c in curr if c.group_id == 2 and c.subject_id != 99)
    for c in (a, b):
        c.teacher_id, c.is_fixed, c.strict_day, c.strict_lesson, c.pairs_per_2_weeks = 12, True, 2, 2, 2
    assert S.precheck(curr, cons) == []

    result = S.solve(curr, cons, max_time_in_seconds=30, num_workers=2, seed=1,
                     use_file_hints=False, optimization_time_seconds=1)

    assert result.status == "INFEASIBLE"
    text = "\n".join(result.diagnostics)
    assert f"навантаження #{a.id}" in text and f"навантаження #{b.id}" in text, text


def test_infeasible_explains_fixed_lesson_in_teacher_blocked_slot():
    curr, _ = make_college(n_groups=3, n_teachers=12, seed=5, blocked_per_teacher=(0,))
    target = next(c for c in curr if c.group_id == 1 and c.subject_id != 99)
    target.is_fixed, target.strict_day, target.strict_lesson, target.pairs_per_2_weeks = True, 3, 2, 2
    cons = [NS(teacher_id=target.teacher_id, day_of_week=3, lesson_number=2, is_hard_constraint=True)]

    result = S.solve(curr, cons, max_time_in_seconds=30, num_workers=2, seed=1,
                     use_file_hints=False, optimization_time_seconds=1)

    assert result.status == "INFEASIBLE"
    text = "\n".join(result.diagnostics)
    assert "недоступні слоти викладача" in text and f"навантаження #{target.id}" in text, text


def test_explanation_can_be_disabled():
    curr, cons = make_college(n_groups=2, n_teachers=8, seed=3, blocked_per_teacher=(0,))
    a = next(c for c in curr if c.group_id == 1 and c.subject_id != 99)
    b = next(c for c in curr if c.group_id == 2 and c.subject_id != 99)
    for c in (a, b):
        c.teacher_id, c.is_fixed, c.strict_day, c.strict_lesson, c.pairs_per_2_weeks = 8, True, 2, 2, 2
    result = S.solve(curr, cons, max_time_in_seconds=20, num_workers=1, seed=1, use_file_hints=False,
                     optimization_time_seconds=1, explain_infeasibility=False)
    assert result.status == "INFEASIBLE"
    assert len(result.diagnostics) == 1


# ───────────────────────── граничні допустимі випадки ─────────────────────────

@pytest.mark.parametrize("load", [30, 34, 38])
def test_load_extremes_produce_valid_schedule(load):
    """Мало (2-парні дні дозволені) / типово / майже максимум (38 з 39 доступних слотів)."""
    curr, cons = make_college(n_groups=6, n_teachers=30, seed=load, load=load, blocked_per_teacher=(0, 1))
    assert S.precheck(curr, cons) == []
    result = S.solve(curr, cons, max_time_in_seconds=40, num_workers=2, seed=1,
                     use_file_hints=False, optimization_time_seconds=3)
    assert result.ok, (result.status, result.diagnostics)
    assert hard_violations(curr, cons, result.assignments) == []


def test_heavily_blocked_teachers_still_valid_or_explained():
    """Половина викладачів недоступна цілий день — або валідний розклад, або пояснення причини."""
    curr, cons = make_college(n_groups=6, n_teachers=30, seed=11, blocked_per_teacher=(0,))
    cons = [NS(teacher_id=t, day_of_week=1 + t % 5, lesson_number=None, is_hard_constraint=True)
            for t in range(1, 31, 2)]
    result = S.solve(curr, cons, max_time_in_seconds=40, num_workers=2, seed=1,
                     use_file_hints=False, optimization_time_seconds=3)
    if result.ok:
        assert hard_violations(curr, cons, result.assignments) == []
    else:
        assert result.diagnostics, result.status


def test_explicit_optimization_budget_is_respected_for_long_runs():
    """Раніше при max_time >= 180 явний бюджет оптимізації <= 60 с мовчки підмінявся на 120 с."""
    curr, cons = make_college(n_groups=4, n_teachers=16, seed=2)
    started = time.monotonic()
    result = S.solve(curr, cons, max_time_in_seconds=200, num_workers=2, seed=1,
                     use_file_hints=False, optimization_time_seconds=2)
    assert result.ok
    assert time.monotonic() - started < 30


# ───────────────────────── бенчмарк масштабу коледжу ─────────────────────────

@pytest.mark.skipif(os.environ.get("RUN_SOLVER_BENCH") != "1", reason="RUN_SOLVER_BENCH=1 вмикає бенчмарк")
@pytest.mark.parametrize("opt_seconds", [5, 20, 60])
def test_benchmark_college_scale(opt_seconds):
    curr, cons = make_college()
    started = time.monotonic()
    result = S.solve(curr, cons, max_time_in_seconds=170, num_workers=2, seed=1,
                     use_file_hints=False, optimization_time_seconds=opt_seconds)
    elapsed = time.monotonic() - started
    assert result.ok, result.diagnostics
    assert hard_violations(curr, cons, result.assignments) == []
    quality = S.evaluate_quality(curr, cons, result.assignments)
    print(
        f"\n[bench] curriculums={len(curr)} opt={opt_seconds}s elapsed={elapsed:.1f}s "
        f"score={quality['quality_score']} symmetry={quality['symmetry_percent']}% "
        f"first_pair={quality['first_lesson_start_percent']}% windows={len(quality['teacher_windows'])} "
        f"single_pair_days={len(quality['teacher_single_pair_days'])}"
    )
