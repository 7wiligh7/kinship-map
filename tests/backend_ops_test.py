# -*- coding: utf-8 -*-
"""运维脚本测试：演示数据、健康检查、安全响应头、在线备份、注册开关。

运行（项目根目录）：
    python tests/backend_ops_test.py
用临时数据库，不碰正式 family.db。
"""
import os
import shutil
import sqlite3
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

TMP = tempfile.mkdtemp(prefix="kinmap_ops_")
os.environ["KINSHIP_DB"] = os.path.join(TMP, "test.db")

from fastapi.testclient import TestClient  # noqa: E402

import server  # noqa: E402
from server import app  # noqa: E402

fail = 0


def ok(cond, msg):
    global fail
    print(("OK   " if cond else "FAIL ") + msg)
    if not cond:
        fail += 1


try:
    server.init_db()

    # 演示数据：创建 + 幂等
    created = server.seed_demo("demo", "demo1234", "演示家族")
    ok(created is not None, "创建演示账号与档案")
    ok(server.seed_demo("demo", "demo1234", "演示家族") is None, "重复执行不覆盖已有账号")

    with TestClient(app) as c:
        r = c.get("/api/health")
        ok(r.status_code == 200 and r.json().get("db") is True, "健康检查包含数据库")
        ok(r.headers.get("x-content-type-options") == "nosniff", "带安全响应头 nosniff")
        ok(r.headers.get("x-frame-options") == "DENY", "带安全响应头 X-Frame-Options")

        r = c.post("/api/login", json={"username": "demo", "password": "demo1234"})
        ok(r.status_code == 200, "演示账号可登录")
        tok = r.json()["token"]
        h = {"Authorization": "Bearer " + tok}

        archives = c.get("/api/archives", headers=h).json()["archives"]
        ok(len(archives) == 1 and archives[0]["name"] == "演示家族", "档案列表有演示家族")
        ok(archives[0]["person_count"] == 8, "列表演示人数为 8")

        aid = archives[0]["id"]
        data = c.get("/api/archives/" + aid, headers=h).json()
        ok(len(data["persons"]) == 8 and len(data["places"]) == 4, "演示档案内容完整")
        ok(len(data["relations"]) == 7, "演示关系为 7 条")

        # 注册开关：关闭时 403，打开后恢复
        os.environ["KINSHIP_ALLOW_REGISTER"] = "0"
        r = c.post("/api/register", json={"username": "nobody", "password": "secret1"})
        ok(r.status_code == 403, "关闭注册后返回 403")
        os.environ["KINSHIP_ALLOW_REGISTER"] = "1"
        r = c.post("/api/register", json={"username": "nobody", "password": "secret1"})
        ok(r.status_code == 200, "重新打开注册后可注册")

    # 在线备份：生成的文件能独立打开且数据齐全
    out_dir = os.path.join(TMP, "backups")
    target = server.backup_database(out_dir)
    ok(os.path.exists(target) and os.path.getsize(target) > 0, "备份文件已生成")
    conn = sqlite3.connect(target)
    try:
        users = conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        persons = conn.execute("SELECT COUNT(*) FROM persons").fetchone()[0]
    finally:
        conn.close()
    ok(users >= 2, "备份包含用户")
    ok(persons == 8, "备份包含演示人物")
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print("\nfail=%d" % fail)
sys.exit(1 if fail else 0)