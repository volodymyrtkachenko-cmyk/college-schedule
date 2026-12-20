"""Locust-версія студентського сценарію (для порівняння з k6).

    locust -f load_tests/locust/locustfile.py --host http://127.0.0.1:8000 \
           --headless -u 100 -r 10 -t 2m --csv load_tests/results/locust

Проти продакшну файл відмовляється стартувати (див. PRODUCTION_HOSTS).
"""
import random
from datetime import date, timedelta
from urllib.parse import urlsplit

from locust import HttpUser, between, events, task

PRODUCTION_HOSTS = {
    "rozklad-dfkr.pp.ua",
    "www.rozklad-dfkr.pp.ua",
    "my-college-schedule-api-8ffebe58b2b9.herokuapp.com",
}
ORIGIN = {"Origin": "https://rozklad-dfkr.pp.ua"}


@events.test_start.add_listener
def refuse_production(environment, **_):
    host = (urlsplit(environment.host or "").hostname or "").lower()
    if host in PRODUCTION_HOSTS or host.endswith((".herokuapp.com", ".vercel.app")):
        raise SystemExit(f"Навантаження на продакшн ({host}) заборонено. Запустіть локальний бекенд.")


def monday(offset_weeks: int = 0) -> str:
    today = date.today()
    return (today - timedelta(days=today.weekday()) + timedelta(weeks=offset_weeks)).isoformat()


class Student(HttpUser):
    wait_time = between(2, 5)

    def on_start(self):
        rows = self.client.get("/api/groups", headers=ORIGIN, name="/api/groups").json()
        self.groups = [row["id"] for row in rows if row.get("is_active", True)][:30] or [1]
        self.home = random.choice(self.groups)
        self.etags: dict[str, str] = {}

    def _get(self, url: str, name: str):
        headers = dict(ORIGIN)
        if url in self.etags:
            headers["If-None-Match"] = self.etags[url]
        with self.client.get(url, headers=headers, name=name, catch_response=True) as response:
            if response.status_code in (200, 304):
                if response.headers.get("ETag"):
                    self.etags[url] = response.headers["ETag"]
                response.success()
            else:
                response.failure(f"HTTP {response.status_code}")

    @task(5)
    def open_week(self):
        self._get(f"/api/schedule/week?group_id={self.home}&target_date={monday()}", "/api/schedule/week")

    @task(4)
    def open_today(self):
        self._get(f"/api/schedule/today?group_id={self.home}", "/api/schedule/today")

    @task(3)
    def homework(self):
        self._get(f"/api/classroom/groups/{self.home}/status", "/api/classroom/groups/[id]/status")

    @task(1)
    def switch_group(self):
        self._get(f"/api/schedule/week?group_id={random.choice(self.groups)}&target_date={monday(1)}",
                  "/api/schedule/week")
