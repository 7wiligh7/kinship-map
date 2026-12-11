# -*- coding: utf-8 -*-
"""后端 API 冒烟测试：注册/登录/档案读写/版本冲突/分享码/只读权限/导出。

运行（项目根目录）：
    python tests/backend_api_test.py
用临时数据库，不碰正式 family.db。
"""
import os
import shutil
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

TMP = tempfile.mkdtemp(prefix="kinmap_test_")
os.environ["KINSHIP_DB"] = os.path.join(TMP, "test.db")

from fastapi.testclient import TestClient  # noqa: E402

from server import app  # noqa: E402

fail = 0


def ok(cond, msg):
    global fail
    print(("OK   " if cond else "FAIL ") + msg)
    if not cond:
        fail += 1


def H(tok):
    return {"Authorization": "Bearer " + tok}


try:
    with TestClient(app) as c:
        # 注册 A
        r = c.post("/api/register", json={"username": "alice", "password": "secret1"})
        ok(r.status_code == 200, "注册 alice")
        a = r.json()
        tokA, aid = a["token"], a["archiveId"]
        ok(bool(tokA and aid), "注册返回 token 与默认档案")

        # 空档案
        r = c.get(f"/api/archives/{aid}", headers=H(tokA))
        ok(r.status_code == 200 and r.json()["persons"] == [], "新档案为空")

        # 保存
        payload = {
            "version": 0,
            "persons": [
                {"id": "__self__", "name": "我", "gender": "m", "age": None,
                 "titles": [], "placeId": None, "isEgo": True},
                {"id": "p1", "name": "6公", "gender": "m", "age": None,
                 "titles": [], "placeId": "pl1"},
            ],
            "places": [{"id": "pl1", "name": "老家", "note": "", "lat": 31.0,
                        "lng": 111.0, "regionId": None}],
            "relations": [{"from": "p1", "to": "__self__", "type": "6公"}],
            "regions": [],
        }
        r = c.put(f"/api/archives/{aid}", json=payload, headers=H(tokA))
        ok(r.status_code == 200 and r.json()["version"] == 1, "保存成功，version=1")

        # 版本冲突
        r = c.put(f"/api/archives/{aid}", json=payload, headers=H(tokA))
        ok(r.status_code == 409, "旧 version 再保存返回 409")

        # 读回
        d = c.get(f"/api/archives/{aid}", headers=H(tokA)).json()
        ok(len(d["persons"]) == 2 and d["relations"][0]["type"] == "6公", "读回数据正确")

        # 未登录
        r = c.get(f"/api/archives/{aid}")
        ok(r.status_code == 401, "未登录访问返回 401")

        # 注册 B，不能读 A
        b_info = c.post("/api/register", json={"username": "bob", "password": "secret2"}).json()
        tokB, bid = b_info["token"], b_info["archiveId"]
        r = c.get(f"/api/archives/{aid}", headers=H(tokB))
        ok(r.status_code == 403, "他人档案未分享返回 403")

        # A 分享可编辑
        code = c.post(f"/api/archives/{aid}/share-code",
                      json={"can_edit": True}, headers=H(tokA)).json()["code"]
        r = c.post("/api/share-codes/redeem", json={"code": code}, headers=H(tokB))
        ok(r.status_code == 200, "B 兑换可编辑分享码")
        d = c.get(f"/api/archives/{aid}", headers=H(tokB)).json()
        ok(d["can_edit"] is True, "B 拿到可编辑权限")

        payload2 = dict(payload)
        payload2["version"] = 1
        r = c.put(f"/api/archives/{aid}", json=payload2, headers=H(tokB))
        ok(r.status_code == 200 and r.json()["version"] == 2, "B 可编辑保存 version=2")

        # 只读分享
        tokC = c.post("/api/register", json={"username": "carol", "password": "secret3"}).json()["token"]
        code2 = c.post(f"/api/archives/{aid}/share-code",
                       json={"can_edit": False}, headers=H(tokA)).json()["code"]
        c.post("/api/share-codes/redeem", json={"code": code2}, headers=H(tokC))
        payload3 = dict(payload)
        payload3["version"] = 2
        r = c.put(f"/api/archives/{aid}", json=payload3, headers=H(tokC))
        ok(r.status_code == 403, "只读分享不能保存")

        # 分享码不可复用
        r = c.post("/api/share-codes/redeem", json={"code": code2}, headers=H(tokC))
        ok(r.status_code == 400, "分享码不能重复使用")

        # 导出
        r = c.get(f"/api/archives/{aid}/export", headers=H(tokA))
        ok(r.status_code == 200 and "attachment" in r.headers.get("content-disposition", ""),
           "导出返回附件 JSON")

        # 非 owner 不能删
        r = c.delete(f"/api/archives/{aid}", headers=H(tokB))
        ok(r.status_code == 403, "非 owner 不能删除档案")

        # owner 撤分享
        shares = c.get(f"/api/archives/{aid}/shares", headers=H(tokA)).json()["shares"]
        ok(len(shares) == 2, "owner 看到 2 个分享成员")
        r = c.delete(f"/api/archives/{aid}/shares/{shares[0]['user_id']}", headers=H(tokA))
        ok(r.status_code == 200, "owner 可取消分享")

        # 不同档案用相同业务 id（__self__ / 地点 id）互不覆盖
        def same_payload(ver, label):
            return {
                "version": ver,
                "persons": [
                    {"id": "__self__", "name": "我" + label, "gender": "m", "age": None,
                     "titles": [], "placeId": "pl_same"},
                ],
                "places": [{"id": "pl_same", "name": "同 id 地点" + label, "note": "",
                            "lat": 30.0, "lng": 110.0, "regionId": None}],
                "relations": [],
                "regions": [],
            }

        r = c.put(f"/api/archives/{aid}", json=same_payload(2, "A"), headers=H(tokA))
        ok(r.status_code == 200, "A 档案写入同名 id")
        r = c.put(f"/api/archives/{bid}", json=same_payload(0, "B"), headers=H(tokB))
        ok(r.status_code == 200, "B 档案写入同名 id")
        da = c.get(f"/api/archives/{aid}", headers=H(tokA)).json()
        db_ = c.get(f"/api/archives/{bid}", headers=H(tokB)).json()
        ok(len(da["persons"]) == 1 and da["persons"][0]["name"] == "我A"
           and len(da["places"]) == 1 and da["places"][0]["name"] == "同 id 地点A",
           "A 档案数据未被 B 覆盖")
        ok(len(db_["persons"]) == 1 and db_["persons"][0]["name"] == "我B"
           and len(db_["places"]) == 1 and db_["places"][0]["name"] == "同 id 地点B",
           "B 档案数据未被 A 覆盖")
finally:
    shutil.rmtree(TMP, ignore_errors=True)

print(f"\nfail={fail}")
sys.exit(1 if fail else 0)