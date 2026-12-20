import asyncio
import logging

from app.services.push import push_loop
from app.services.importer.worker import schedule_auto_import_loop
from app.services.classroom.worker import classroom_auto_sync_loop


async def run() -> None:
    await asyncio.gather(
        push_loop(),
        classroom_auto_sync_loop(),
        schedule_auto_import_loop(),
    )


if __name__ == "__main__":
    from app.core.observability import configure_logging

    configure_logging()
    try:
        asyncio.run(run())
    except KeyboardInterrupt:
        pass
