"""Read-only checks against the production site after a release."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import time
from urllib.request import Request, urlopen
from xml.etree import ElementTree
from zoneinfo import ZoneInfo

SITE = "https://rozklad-dfkr.pp.ua"
API = "https://my-college-schedule-api-8ffebe58b2b9.herokuapp.com"


def check(pair):
    url, validate = pair
    try:
        request = Request(url, headers={"Cache-Control": "no-cache", "User-Agent": "DFKR-Release-Check/1.0"})
        with urlopen(request, timeout=12) as response:
            if response.status == 200 and validate(response.read(3000000).decode("utf-8")):
                return None
    except (ValueError, OSError, ElementTree.ParseError, AttributeError):
        pass
    return url


def main():
    today = datetime.now(ZoneInfo("Europe/Kyiv")).date()
    monday = today - timedelta(days=today.weekday()) + timedelta(days=7 if today.weekday() >= 5 else 0)
    checks = {
        SITE + "/": lambda body: "ДФКР" in body and 'name="description"' in body,
        SITE + "/groups": lambda body: "/group/" in body,
        SITE + "/bells": lambda body: "дзвінк" in body.lower(),
        SITE + "/sitemap.xml": lambda body: len(ElementTree.fromstring(body).findall("{*}url")) > 1,
        API + "/api/health": lambda body: json.loads(body).get("status") == "ok",
        API + "/api/push/key": lambda body: len(json.loads(body).get("publicKey") or "") == 87,
        API + "/api/schedule/week?group_id=5&target_date=" + monday.isoformat(): lambda body:
            isinstance(days := json.loads(body), list) and len(days) == 5 and
            all(day.get("date") == (monday + timedelta(days=i)).isoformat()
                and isinstance(day.get("lessons"), list) for i, day in enumerate(days)),
        SITE + "/calendar/group/5.ics": lambda body: body.startswith("BEGIN:VCALENDAR") and
            body.strip().endswith("END:VCALENDAR"),
    }
    for attempt in range(6):
        if attempt:
            time.sleep(15)
        with ThreadPoolExecutor(max_workers=4) as pool:
            failures = [url for url in pool.map(check, checks.items()) if url]
        if not failures:
            print(f"Production checks passed ({len(checks)} endpoints).")
            return
        print("Unavailable or invalid responses:", ", ".join(failures), flush=True)
    raise SystemExit("Production checks did not pass")


if __name__ == "__main__":
    main()
