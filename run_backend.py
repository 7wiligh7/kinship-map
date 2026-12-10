# -*- coding: utf-8 -*-
"""启动亲属关系地图后端（FastAPI + SQLite）。

    python run_backend.py            # 监听 0.0.0.0:8001，局域网可访问
    python run_backend.py --port 9000
"""
import argparse

import uvicorn


def main():
    ap = argparse.ArgumentParser(description="亲属关系地图后端")
    ap.add_argument("--host", default="0.0.0.0", help="绑定地址，默认 0.0.0.0（局域网可达）")
    ap.add_argument("--port", type=int, default=8001, help="端口，默认 8001")
    args = ap.parse_args()
    uvicorn.run("backend.main:app", host=args.host, port=args.port)


if __name__ == "__main__":
    main()