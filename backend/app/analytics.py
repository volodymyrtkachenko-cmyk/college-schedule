import time
from collections import Counter

# Aggregate successful weekly timetable responses only. No request or visitor keys.
_group_reads = Counter()
_started_at = time.time()


def record_group_read(group_id: int):
    if group_id in _group_reads or len(_group_reads) < 2000:
        _group_reads[group_id] += 1


def operations_summary():
    total = _metrics["total_requests"]
    return {
        "requests": total,
        "failures": _metrics["error_count"],
        "latency": round(_metrics["total_latency_ms"] / total) if total else 0,
        "uptime": int(time.time() - _started_at),
        "popular": _group_reads.most_common(10),
    }


# In-memory presence tracker
# Maps tab/session identifiers (sid:client_tab) to user presence info:
# {"last_seen": float, "role": str, "username": str, "name": str}
_active_users: dict[str, dict] = {}

# With a frontend ping interval of 45 seconds, a 95-second window
# provides instant detection while tolerating minor network latency.
ACTIVE_WINDOW = 95

MAX_TRACKED_USERS = 5000


def record_presence(sid, leave, user=None):
    identifier = f"sid:{sid}"
    if leave:
        _active_users.pop(identifier, None)
        return
    staff = user is not None and user.role in ("admin", "editor")
    role = user.role if staff else "guest"
    username = user.username if staff else ""
    name = user.name if staff else ""

    _active_users[identifier] = {
        "last_seen": time.time(),
        "role": role,
        "username": username,
        "name": name,
    }

    # Prevent unbounded memory growth
    if len(_active_users) > MAX_TRACKED_USERS:
        sorted_users = sorted(
            _active_users.items(),
            key=lambda x: x[1]["last_seen"] if isinstance(x[1], dict) else x[1]
        )
        for k, _ in sorted_users[:1000]:
            _active_users.pop(k, None)

_metrics = {
    "total_requests": 0,
    "error_count": 0,
    "total_latency_ms": 0.0,
    "last_successful_import": None,
    "active_jobs": 0
}

def record_request_metrics(duration_ms: float, is_error: bool):
    global _metrics
    _metrics["total_requests"] += 1
    _metrics["total_latency_ms"] += duration_ms
    if is_error:
        _metrics["error_count"] += 1

def record_successful_import():
    global _metrics
    _metrics["last_successful_import"] = time.time()

def set_active_jobs(count: int):
    global _metrics
    _metrics["active_jobs"] = count

def get_system_metrics() -> dict:
    now = time.time()

    # Expire inactive sessions
    expired = [
        k for k, v in _active_users.items()
        if (now - (v["last_seen"] if isinstance(v, dict) else v)) > ACTIVE_WINDOW
    ]
    for k in expired:
        _active_users.pop(k, None)

    # Group tabs by client_id to count distinct people/devices
    clients: dict[str, dict] = {}
    for k, v in _active_users.items():
        sid = k.removeprefix("sid:")
        client_id = sid.split("_")[0] if "_" in sid else sid

        if not isinstance(v, dict):
            entry = {"role": "guest", "username": "", "name": ""}
        else:
            entry = v

        if client_id not in clients:
            clients[client_id] = entry
        else:
            # Upgrade role if any active tab has elevated privileges
            cur_role = clients[client_id].get("role", "guest")
            new_role = entry.get("role", "guest")
            if new_role == "admin" or (new_role == "editor" and cur_role != "admin"):
                clients[client_id] = entry

    total = len(clients)
    guests = 0
    admins = 0
    editors = 0
    staff: list[dict] = []

    for c in clients.values():
        role = c.get("role", "guest")
        if role == "admin":
            admins += 1
            staff.append({
                "role": "admin",
                "username": c.get("username", ""),
                "name": c.get("name", "") or c.get("username", "Адміністратор"),
            })
        elif role == "editor":
            editors += 1
            staff.append({
                "role": "editor",
                "username": c.get("username", ""),
                "name": c.get("name", "") or c.get("username", "Редактор"),
            })
        else:
            guests += 1

    total_req = _metrics["total_requests"]
    err_rate = (_metrics["error_count"] / total_req) if total_req > 0 else 0
    avg_latency = (_metrics["total_latency_ms"] / total_req) if total_req > 0 else 0

    return {
        "online": total,
        "online_details": {
            "total": total,
            "guests": guests,
            "admins": admins,
            "editors": editors,
            "staff": staff,
        },
        "error_rate": err_rate,
        "avg_latency_ms": avg_latency,
        "last_successful_import": _metrics["last_successful_import"],
        "active_jobs": _metrics["active_jobs"],
    }

def get_online_count() -> int:
    return get_system_metrics()["online"]
