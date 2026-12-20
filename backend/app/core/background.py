"""Fire-and-forget tasks that must not share the lifetime of the HTTP request.

Since FastAPI 0.118 the request's ``yield`` dependencies (our DB session) are closed only
after the response *and its BackgroundTasks* have finished. A background job that opens
its own session therefore needs a second pool connection while the request still holds
the first one. Under a burst of requests every pooled connection ends up held by a request
waiting for a second one, and the API stalls until ``pool_timeout`` (found by the k6 spike
test: p99 15 s, 0.6–1.7 % errors). Jobs started here run independently of the request.
"""
import asyncio
import logging
from collections.abc import Awaitable, Callable
from typing import Any

logger = logging.getLogger(__name__)

# Strong references: the event loop keeps only weak references to tasks.
_RUNNING: set[asyncio.Task] = set()


def spawn(job: Callable[..., Awaitable[Any]], *args: Any, **kwargs: Any) -> asyncio.Task | None:
    try:
        task = asyncio.get_running_loop().create_task(job(*args, **kwargs))
    except RuntimeError:  # no running loop (sync context): nothing to schedule
        return None

    def _done(finished: asyncio.Task) -> None:
        _RUNNING.discard(finished)
        if not finished.cancelled() and finished.exception() is not None:
            logger.warning("Background job %s failed: %r", getattr(job, "__name__", job), finished.exception())

    _RUNNING.add(task)
    task.add_done_callback(_done)
    return task
