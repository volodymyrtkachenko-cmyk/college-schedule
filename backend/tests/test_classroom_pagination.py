"""Пагінація Google Classroom: частковий збій не повинен виглядати як повний список."""
import asyncio

from app.services.classroom.sync import _fetch_paginated_classroom_response


class _Resp:
    def __init__(self, status_code, payload=None):
        self.status_code = status_code
        self._payload = payload or {}

    def json(self):
        return self._payload


class _FakeClient:
    def __init__(self, pages):
        self.pages = list(pages)
        self.calls = []

    async def get(self, url, params=None, headers=None):
        self.calls.append(dict(params or {}))
        return self.pages.pop(0)


def _run(pages, max_pages=5):
    client = _FakeClient(pages)
    resp = asyncio.run(_fetch_paginated_classroom_response(
        client, "https://classroom.googleapis.com/v1/courses/1/courseWork", "courseWork", {}, {"pageSize": 100},
        max_pages=max_pages,
    ))
    return resp, client


def test_all_pages_merged_and_complete():
    resp, client = _run([
        _Resp(200, {"courseWork": [{"id": "a"}], "nextPageToken": "t1"}),
        _Resp(200, {"courseWork": [{"id": "b"}]}),
    ])
    assert resp.status_code == 200
    assert [cw["id"] for cw in resp.json()["courseWork"]] == ["a", "b"]
    assert getattr(resp, "complete", True) is True
    assert client.calls[1]["pageToken"] == "t1"


def test_rate_limited_second_page_marks_response_incomplete():
    resp, _ = _run([
        _Resp(200, {"courseWork": [{"id": "a"}], "nextPageToken": "t1"}),
        _Resp(429, {"error": {"status": "RESOURCE_EXHAUSTED"}}),
    ])
    assert resp.status_code == 200
    assert [cw["id"] for cw in resp.json()["courseWork"]] == ["a"]
    assert resp.complete is False


def test_max_pages_reached_marks_response_incomplete():
    resp, _ = _run([
        _Resp(200, {"courseWork": [{"id": "a"}], "nextPageToken": "t1"}),
        _Resp(200, {"courseWork": [{"id": "b"}], "nextPageToken": "t2"}),
    ], max_pages=2)
    assert resp.complete is False


def test_single_page_returns_original_response():
    first = _Resp(200, {"courseWork": [{"id": "a"}]})
    resp, _ = _run([first])
    assert resp is first
    assert getattr(resp, "complete", True) is True
