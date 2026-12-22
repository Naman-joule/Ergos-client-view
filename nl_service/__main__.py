"""Run the service: python -m nl_service [--host 127.0.0.1] [--port 8090]

Works on Linux and Windows. On Windows, psycopg's async driver needs the selector event loop
(the default Proactor loop is not supported), so it is chosen here instead of relying on uvicorn's CLI.
"""
from __future__ import annotations

import argparse
import asyncio
import sys

import uvicorn


def main() -> None:
    ap = argparse.ArgumentParser(prog="python -m nl_service")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8090)
    ap.add_argument("--log-level", default="info")
    a = ap.parse_args()
    server = uvicorn.Server(uvicorn.Config("nl_service.app:app", host=a.host, port=a.port, log_level=a.log_level))
    if sys.platform == "win32":
        asyncio.run(server.serve(), loop_factory=asyncio.SelectorEventLoop)
    else:
        server.run()


if __name__ == "__main__":
    main()
