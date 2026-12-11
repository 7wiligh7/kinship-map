# -*- coding: utf-8 -*-
"""创建一个带演示数据的账号，方便交作业/给别人试用。

用法（项目根目录）：
    python -m backend.seed_demo
    python -m backend.seed_demo --username demo --password demo1234 --name 演示家族

注意：演示数据是通用虚构人物，不含任何真实家族信息。
重复执行不会覆盖已有同名账号。
"""
import argparse
import sys

from . import auth, db

# 与前端 demoData() 对齐：4 个地点、8 个人物、7 条关系
DEMO_DATA = {
    "version": 0,
    "activeRegionId": "r_demo",
    "regionsCleared": False,
    "titlesSplit": 0,
    "regions": [{
        "id": "r_demo",
        "name": "演示区域",
        "polygon": [[30.9988, 110.9988], [30.9988, 111.0022],
                    [31.0022, 111.0022], [31.0022, 110.9988]],
    }],
    "places": [
        {"id": "pl_grand", "name": "爷爷奶奶家", "note": "", "lat": 31.0016, "lng": 111.0004, "regionId": "r_demo"},
        {"id": "pl_home", "name": "我家", "note": "", "lat": 31.0003, "lng": 111.0002, "regionId": "r_demo"},
        {"id": "pl_uncle", "name": "伯父家", "note": "", "lat": 31.0010, "lng": 110.9996, "regionId": "r_demo"},
        {"id": "pl_yi", "name": "小姨家", "note": "", "lat": 30.9995, "lng": 111.0015, "regionId": "r_demo"},
    ],
    "persons": [
        {"id": "__self__", "name": "我", "gender": "", "age": None, "titles": [], "placeId": None, "isEgo": True},
        {"id": "d_gf", "name": "爷爷", "gender": "m", "age": 78, "titles": [], "placeId": "pl_grand"},
        {"id": "d_gm", "name": "奶奶", "gender": "f", "age": 76, "titles": [], "placeId": "pl_grand"},
        {"id": "d_fa", "name": "爸", "gender": "m", "age": 50, "titles": [], "placeId": "pl_home"},
        {"id": "d_mo", "name": "妈", "gender": "f", "age": 48, "titles": [], "placeId": "pl_home"},
        {"id": "d_bo", "name": "伯父", "gender": "m", "age": 52, "titles": [], "placeId": "pl_uncle"},
        {"id": "d_co", "name": "堂哥", "gender": "m", "age": 27, "titles": [], "placeId": "pl_uncle"},
        {"id": "d_yi", "name": "小姨", "gender": "f", "age": 43, "titles": [], "placeId": "pl_yi"},
    ],
    "relations": [
        {"from": "d_gf", "to": "d_fa", "type": "父亲"},
        {"from": "d_gm", "to": "d_fa", "type": "母亲"},
        {"from": "d_fa", "to": "__self__", "type": "父亲"},
        {"from": "d_mo", "to": "__self__", "type": "母亲"},
        {"from": "d_bo", "to": "d_fa", "type": "哥哥"},
        {"from": "d_co", "to": "d_bo", "type": "儿子"},
        {"from": "d_yi", "to": "d_mo", "type": "妹妹"},
    ],
}


def seed(username="demo", password="demo1234", name="演示家族"):
    """创建账号+演示档案。返回 (user_id, archive_id)；账号已存在返回 None。"""
    db.init_db()
    conn = db.get_conn()
    try:
        exists = conn.execute("SELECT id FROM users WHERE username=?", (username,)).fetchone()
        if exists:
            return None
        conn.execute(
            "INSERT INTO users(username, password_hash) VALUES(?, ?)",
            (username, auth.hash_password(password)),
        )
        uid = conn.execute("SELECT id FROM users WHERE username=?", (username,)).fetchone()["id"]
        aid = auth.new_archive_id()
        conn.execute(
            "INSERT INTO archives(id, owner_id, name, emoji) VALUES(?, ?, ?, ?)",
            (aid, uid, name, "🏡"),
        )
        conn.commit()
        db.write_archive(conn, aid, DEMO_DATA, 0)
        return uid, aid
    finally:
        conn.close()


def main():
    ap = argparse.ArgumentParser(description="创建演示账号（含演示档案）")
    ap.add_argument("--username", default="demo")
    ap.add_argument("--password", default="demo1234")
    ap.add_argument("--name", default="演示家族")
    args = ap.parse_args()
    if len(args.password) < 6:
        print("密码至少 6 位")
        return 1
    result = seed(args.username, args.password, args.name)
    if result is None:
        print("账号「%s」已存在，未做修改。" % args.username)
        return 0
    uid, aid = result
    print("已创建演示账号：")
    print("  用户名：%s" % args.username)
    print("  密码：  %s" % args.password)
    print("  档案：  %s（%s）" % (args.name, aid))
    print("启动服务后打开 http://127.0.0.1:8000 登录即可。")
    print("提示：公开演示前请改掉默认密码，或只用演示数据。")
    return 0


if __name__ == "__main__":
    sys.exit(main())