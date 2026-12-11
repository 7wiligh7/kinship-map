# -*- coding: utf-8 -*-
"""启动亲属关系地图后端（FastAPI + SQLite）。

    python run_backend.py            # 监听 0.0.0.0:8000，局域网可访问
    python run_backend.py --port 9000
    python run_backend.py --host 127.0.0.1

环境变量：KINSHIP_HOST / KINSHIP_PORT / KINSHIP_DB / KINSHIP_ALLOW_REGISTER /
          KINSHIP_CORS_ORIGINS / KINSHIP_SESSION_DAYS（见 .env.example）
"""
import argparse

import uvicorn

from backend import config


def main():
    ap = argparse.ArgumentParser(description="亲属关系地图后端")
    ap.add_argument("--host", default=config.host(),
                    help="绑定地址，默认 0.0.0.0（局域网可达）")
    ap.add_argument("--port", type=int, default=config.port(),
                    help="端口，默认 8000")
    ap.add_argument("--reload", action="store_true", help="开发模式：改代码自动重启")
    args = ap.parse_args()
    uvicorn.run("backend.main:app", host=args.host, port=args.port, reload=args.reload)


if __name__ == "__main__":
    main()


if __name__ == "__main__":
    main()