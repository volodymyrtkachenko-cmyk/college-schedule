"""TCP-проксі з затримкою: імітує мережу між Heroku та Neon під час локального навантаження.

Локальний Postgres відповідає за ~0.1 мс, а реальна база в іншому дата-центрі — за 1–100 мс.
Без цього локальні цифри занадто оптимістичні, а виснаження пулу з'єднань не видно.

    python load_tests/tools/latency_proxy.py --listen 5434 --target 127.0.0.1:5433 --delay-ms 5
    DATABASE_URL=postgresql+psycopg://user:pass@127.0.0.1:5434/db uvicorn app.main:app ...

Затримка додається до кожного пакета в обидва боки (RTT ≈ 2 × delay).
"""
import argparse
import asyncio


async def pipe(reader: asyncio.StreamReader, writer: asyncio.StreamWriter, delay: float) -> None:
    try:
        while True:
            chunk = await reader.read(65536)
            if not chunk:
                break
            if delay:
                await asyncio.sleep(delay)
            writer.write(chunk)
            await writer.drain()
    except (ConnectionError, asyncio.CancelledError):
        pass
    finally:
        try:
            writer.close()
        except Exception:
            pass


async def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--listen", type=int, default=5434)
    parser.add_argument("--target", default="127.0.0.1:5432")
    parser.add_argument("--delay-ms", type=float, default=5.0)
    args = parser.parse_args()
    host, port = args.target.rsplit(":", 1)
    delay = args.delay_ms / 1000

    async def handle(client_reader, client_writer):
        server_reader, server_writer = await asyncio.open_connection(host, int(port))
        await asyncio.gather(pipe(client_reader, server_writer, delay), pipe(server_reader, client_writer, delay))

    server = await asyncio.start_server(handle, "127.0.0.1", args.listen)
    print(f"latency proxy :{args.listen} -> {args.target}, +{args.delay_ms} ms each way", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    asyncio.run(main())
