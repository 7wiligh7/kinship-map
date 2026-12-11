# -*- coding: utf-8 -*-
"""亲属关系地图 — 单文件后端（FastAPI + SQLite）

启动：
    python server.py                  # 0.0.0.0:8000
    python server.py --host 127.0.0.1 --port 8000
    python server.py --reload         # 开发模式

其他命令：
    python server.py seed-demo        # 创建演示账号 demo / demo1234
    python server.py backup           # 在线备份 family.db 到 backups/

环境变量：
    KINSHIP_DB / KINSHIP_HOST / KINSHIP_PORT / KINSHIP_ALLOW_REGISTER
    KINSHIP_SESSION_DAYS / KINSHIP_CORS_ORIGINS

设计：用户账号 → 档案（archives）→ regions/places/persons/relations 四张子表；
档案可用分享码共享，分享时可选只读/可编辑。保存使用全量替换 + version 乐观锁。
"""
import argparse
import datetime
import json
import logging
import os
import secrets
import sqlite3
import sys
from contextlib import asynccontextmanager
from typing import Any

import bcrypt
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = BASE_DIR
DB_PATH = os.environ.get("KINSHIP_DB", os.path.join(PROJECT_DIR, "family.db"))

log = logging.getLogger("uvicorn.error")


# ---------- 配置 ----------

def _env_bool(name, default):
    v = os.environ.get(name)
    if v is None:
        return default
    return v.strip().lower() not in ("0", "false", "no", "off", "")


def allow_register():
    """是否允许新用户注册。公开部署时可设 KINSHIP_ALLOW_REGISTER=0。"""
    return _env_bool("KINSHIP_ALLOW_REGISTER", True)


def session_days():
    """登录有效期（天），默认 30。"""
    try:
        n = int(os.environ.get("KINSHIP_SESSION_DAYS", "30"))
    except ValueError:
        return 30
    return n if 1 <= n <= 365 else 30


def cors_origins():
    """跨域来源白名单，逗号分隔；留空表示只允许同源（推荐）。"""
    raw = os.environ.get("KINSHIP_CORS_ORIGINS", "").strip()
    if not raw:
        return []
    return [x.strip() for x in raw.split(",") if x.strip()]


def host():
    return os.environ.get("KINSHIP_HOST", "0.0.0.0")


def port():
    try:
        n = int(os.environ.get("KINSHIP_PORT", "8000"))
    except ValueError:
        return 8000
    return n if 1 <= n <= 65535 else 8000


# ---------- 认证 ----------

def hash_password(password):
    return bcrypt.hashpw(password.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def verify_password(password, password_hash):
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("utf-8"))
    except (ValueError, TypeError):
        return False


def new_token():
    return secrets.token_urlsafe(32)


def now_str():
    return datetime.datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")


def expires_str(days=None):
    if days is None:
        days = session_days()
    t = datetime.datetime.utcnow() + datetime.timedelta(days=days)
    return t.strftime("%Y-%m-%d %H:%M:%S")


def new_archive_id():
    return "ws_" + secrets.token_hex(6)


def new_share_code():
    # 去掉容易混淆的字符（0/O、1/I/L），方便口头/手抄传递
    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(8))


# ---------- 数据层 ----------

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS archives (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '我的家族',
  emoji TEXT NOT NULL DEFAULT '🏡',
  active_region_id TEXT,
  regions_cleared INTEGER NOT NULL DEFAULT 0,
  titles_split INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS shares (
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  can_edit INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (archive_id, user_id)
);

CREATE TABLE IF NOT EXISTS share_codes (
  code TEXT PRIMARY KEY,
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  can_edit INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT,
  used_by INTEGER
);

CREATE TABLE IF NOT EXISTS regions (
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT,
  polygon TEXT,
  ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (archive_id, id)
);

CREATE TABLE IF NOT EXISTS places (
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT,
  note TEXT,
  lat REAL,
  lng REAL,
  region_id TEXT,
  ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (archive_id, id)
);

CREATE TABLE IF NOT EXISTS persons (
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT,
  gender TEXT,
  age INTEGER,
  titles TEXT,
  place_id TEXT,
  is_ego INTEGER NOT NULL DEFAULT 0,
  ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (archive_id, id)
);

CREATE TABLE IF NOT EXISTS relations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  type TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_regions_ws ON regions(archive_id);
CREATE INDEX IF NOT EXISTS idx_places_ws ON places(archive_id);
CREATE INDEX IF NOT EXISTS idx_persons_ws ON persons(archive_id);
CREATE INDEX IF NOT EXISTS idx_relations_ws ON relations(archive_id);
CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
"""

# 早期版本的三张子表主键只用了 id（全局唯一），不同档案里同名的 "__self__"
# 会互相覆盖。init_db 检测到旧主键时重建为 (archive_id, id) 联合主键。
_REBUILD_DDL = {
    "regions": """
CREATE TABLE regions (
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT,
  polygon TEXT,
  ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (archive_id, id)
);""",
    "places": """
CREATE TABLE places (
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT,
  note TEXT,
  lat REAL,
  lng REAL,
  region_id TEXT,
  ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (archive_id, id)
);""",
    "persons": """
CREATE TABLE persons (
  archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  name TEXT,
  gender TEXT,
  age INTEGER,
  titles TEXT,
  place_id TEXT,
  is_ego INTEGER NOT NULL DEFAULT 0,
  ord INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (archive_id, id)
);""",
}

_INDEXES = """
CREATE INDEX IF NOT EXISTS idx_regions_ws ON regions(archive_id);
CREATE INDEX IF NOT EXISTS idx_places_ws ON places(archive_id);
CREATE INDEX IF NOT EXISTS idx_persons_ws ON persons(archive_id);
CREATE INDEX IF NOT EXISTS idx_relations_ws ON relations(archive_id);
CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
"""


def get_conn():
    """打开一个连接。SQLite 连接很轻，按请求开关即可；开 WAL 让读写并发更顺。"""
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    try:
        conn.execute("PRAGMA journal_mode=WAL")
    except sqlite3.DatabaseError:
        pass
    return conn


def _upgrade_composite_pk(conn):
    """把旧版单列主键的 regions/places/persons 重建为 (archive_id, id)。

    只在检测到旧结构时执行；已有数据原样搬过去。
    """
    for table in ("regions", "places", "persons"):
        info = conn.execute("PRAGMA table_info(%s)" % table).fetchall()
        pks = [row["name"] for row in info if row["pk"]]
        if pks == ["archive_id", "id"]:
            continue
        cols = [row["name"] for row in info]
        col_list = ", ".join(cols)
        conn.execute("ALTER TABLE %s RENAME TO %s_old" % (table, table))
        conn.execute(_REBUILD_DDL[table])
        conn.execute(
            "INSERT INTO %s (%s) SELECT %s FROM %s_old"
            % (table, col_list, col_list, table)
        )
        conn.execute("DROP TABLE %s_old" % table)


def init_db():
    conn = get_conn()
    try:
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.executescript(SCHEMA)
        _upgrade_composite_pk(conn)
        conn.executescript(_INDEXES)
        conn.commit()
    finally:
        conn.close()


# ---------- 档案读写 ----------

def read_archive(conn, archive_id):
    """把档案从子表组装回前端 data 结构；不存在返回 None。"""
    a = conn.execute("SELECT * FROM archives WHERE id=?", (archive_id,)).fetchone()
    if not a:
        return None
    regions = []
    for r in conn.execute("SELECT * FROM regions WHERE archive_id=? ORDER BY ord, id", (archive_id,)):
        try:
            polygon = json.loads(r["polygon"]) if r["polygon"] else []
        except (ValueError, TypeError):
            polygon = []
        regions.append({"id": r["id"], "name": r["name"] or "", "polygon": polygon})
    places = []
    for p in conn.execute("SELECT * FROM places WHERE archive_id=? ORDER BY ord, id", (archive_id,)):
        places.append({
            "id": p["id"], "name": p["name"] or "", "note": p["note"] or "",
            "lat": p["lat"], "lng": p["lng"], "regionId": p["region_id"],
        })
    persons = []
    for p in conn.execute("SELECT * FROM persons WHERE archive_id=? ORDER BY ord, id", (archive_id,)):
        try:
            titles = json.loads(p["titles"]) if p["titles"] else []
        except (ValueError, TypeError):
            titles = []
        item = {
            "id": p["id"], "name": p["name"] or "",
            "gender": p["gender"] or "", "age": p["age"],
            "titles": titles if isinstance(titles, list) else [],
            "placeId": p["place_id"],
        }
        if p["is_ego"]:
            item["isEgo"] = True
        persons.append(item)
    relations = []
    for r in conn.execute("SELECT * FROM relations WHERE archive_id=? ORDER BY id", (archive_id,)):
        relations.append({"from": r["from_id"], "to": r["to_id"], "type": r["type"]})
    return {
        "id": a["id"],
        "name": a["name"],
        "emoji": a["emoji"],
        "owner_id": a["owner_id"],
        "version": a["version"],
        "activeRegionId": a["active_region_id"],
        "regionsCleared": bool(a["regions_cleared"]),
        "titlesSplit": a["titles_split"],
        "updated_at": a["updated_at"],
        "regions": regions,
        "places": places,
        "persons": persons,
        "relations": relations,
    }


def _as_int(v):
    try:
        return int(v)
    except (ValueError, TypeError):
        return None


def _as_float(v):
    try:
        return float(v)
    except (ValueError, TypeError):
        return None


def write_archive(conn, archive_id, data, expected_version):
    """全量替换档案数据（事务）。版本不一致时抛 VersionConflict。

    返回新的 version。调用方负责权限校验。
    """
    cur = conn.execute("SELECT version FROM archives WHERE id=?", (archive_id,))
    row = cur.fetchone()
    if not row:
        raise LookupError("档案不存在")
    if int(row["version"]) != int(expected_version):
        raise VersionConflict(int(row["version"]))

    conn.execute("DELETE FROM regions WHERE archive_id=?", (archive_id,))
    conn.execute("DELETE FROM places WHERE archive_id=?", (archive_id,))
    conn.execute("DELETE FROM persons WHERE archive_id=?", (archive_id,))
    conn.execute("DELETE FROM relations WHERE archive_id=?", (archive_id,))

    for i, r in enumerate(data.get("regions") or []):
        conn.execute(
            "INSERT OR REPLACE INTO regions(id, archive_id, name, polygon, ord) VALUES(?,?,?,?,?)",
            (str(r.get("id")), archive_id, r.get("name") or "",
             json.dumps(r.get("polygon") or [], ensure_ascii=False), i),
        )
    for i, p in enumerate(data.get("places") or []):
        conn.execute(
            "INSERT OR REPLACE INTO places(id, archive_id, name, note, lat, lng, region_id, ord) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (str(p.get("id")), archive_id, p.get("name") or "", p.get("note") or "",
             _as_float(p.get("lat")), _as_float(p.get("lng")),
             (str(p.get("regionId")) if p.get("regionId") is not None else None), i),
        )
    for i, p in enumerate(data.get("persons") or []):
        conn.execute(
            "INSERT OR REPLACE INTO persons(id, archive_id, name, gender, age, titles, place_id, is_ego, ord) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (str(p.get("id")), archive_id, p.get("name") or "",
             p.get("gender") or "", _as_int(p.get("age")),
             json.dumps(p.get("titles") or [], ensure_ascii=False),
             (str(p.get("placeId")) if p.get("placeId") is not None else None),
             1 if p.get("isEgo") else 0, i),
        )
    for r in data.get("relations") or []:
        if not r.get("from") or not r.get("to") or not r.get("type"):
            continue
        conn.execute(
            "INSERT INTO relations(archive_id, from_id, to_id, type) VALUES(?,?,?,?)",
            (archive_id, str(r.get("from")), str(r.get("to")), str(r.get("type"))),
        )

    new_version = int(expected_version) + 1
    conn.execute(
        "UPDATE archives SET version=?, updated_at=datetime('now'), "
        "active_region_id=?, regions_cleared=?, titles_split=? WHERE id=?",
        (new_version,
         (str(data.get("activeRegionId")) if data.get("activeRegionId") is not None else None),
         1 if data.get("regionsCleared") else 0,
         _as_int(data.get("titlesSplit")) or 0,
         archive_id),
    )
    conn.commit()
    return new_version


class VersionConflict(Exception):
    def __init__(self, current):
        super().__init__("版本冲突")
        self.current = current


# ---------- FastAPI 应用 ----------

# 默认同源（网页和 API 同一个端口），不开放跨域。
# 只有把前端单独放在别的端口/域名时，才用 KINSHIP_CORS_ORIGINS 配置白名单。
_cors = cors_origins()


@asynccontextmanager
async def lifespan(_app):
    init_db()
    log.info(
        "kinmap ready: db=%s register=%s cors=%s",
        DB_PATH,
        "on" if allow_register() else "off",
        ",".join(_cors) if _cors else "same-origin",
    )
    yield


app = FastAPI(title="亲属关系地图 API", version="1.0", lifespan=lifespan)

if _cors:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )


# 一体化部署：同一个端口同时提供网页与 API。拦截源码/数据/文档等敏感路径，
# 只让前端资源（html/js/css/vendor 等）通过。
_SENSITIVE_PREFIXES = ("/backend", "/.git", "/.idea", "/tests", "/__pycache__")
_SENSITIVE_SUFFIXES = (".py", ".pyc", ".db", ".db-wal", ".db-shm", ".doc", ".docx", ".pdf", ".md")


@app.middleware("http")
async def block_sensitive(request: Request, call_next):
    path = request.url.path
    low = path.lower()
    blocked = (path.startswith(_SENSITIVE_PREFIXES) or low.endswith(_SENSITIVE_SUFFIXES)
               or low in ("/.gitignore", "/server.py"))
    if blocked:
        resp = JSONResponse(status_code=404, content={"detail": "Not Found"})
    else:
        resp = await call_next(request)
    # 基础安全响应头（不引入 CSP，避免影响 Leaflet 与内联样式）
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "same-origin")
    resp.headers.setdefault("Permissions-Policy", "geolocation=(self)")
    return resp


# ---------- 请求模型 ----------

class RegisterIn(BaseModel):
    username: str = Field(min_length=1, max_length=32)
    password: str = Field(min_length=6, max_length=128)


class LoginIn(BaseModel):
    username: str
    password: str


class ShareCodeIn(BaseModel):
    can_edit: bool = False
    expires_hours: int = 72


class RedeemIn(BaseModel):
    code: str


class ArchiveMetaIn(BaseModel):
    name: str | None = None
    emoji: str | None = None


class ArchiveIn(BaseModel):
    version: int = 0
    activeRegionId: str | None = None
    regionsCleared: bool = False
    titlesSplit: int = 0
    regions: list[dict[str, Any]] = []
    places: list[dict[str, Any]] = []
    persons: list[dict[str, Any]] = []
    relations: list[dict[str, Any]] = []


# ---------- 认证依赖 ----------

def current_user(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="未登录")
    token = authorization[7:].strip()
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT u.id, u.username FROM sessions s JOIN users u ON u.id=s.user_id "
            "WHERE s.token=? AND s.expires_at > ?",
            (token, now_str()),
        ).fetchone()
    finally:
        conn.close()
    if not row:
        raise HTTPException(status_code=401, detail="登录已过期，请重新登录")
    return {"id": row["id"], "username": row["username"]}


def _access(conn, archive_id: str, user_id: int) -> dict:
    """返回 {archive, is_owner, can_edit}；无权限则 404/403。"""
    a = conn.execute("SELECT * FROM archives WHERE id=?", (archive_id,)).fetchone()
    if not a:
        raise HTTPException(status_code=404, detail="档案不存在")
    if a["owner_id"] == user_id:
        return {"archive": a, "is_owner": True, "can_edit": True}
    s = conn.execute(
        "SELECT can_edit FROM shares WHERE archive_id=? AND user_id=?",
        (archive_id, user_id),
    ).fetchone()
    if not s:
        raise HTTPException(status_code=403, detail="无权访问该档案")
    return {"archive": a, "is_owner": False, "can_edit": bool(s["can_edit"])}


# ---------- 健康检查 ----------

@app.get("/api/health")
def health():
    """存活检查：同时确认 SQLite 能读，供 Docker HEALTHCHECK / 监控使用。"""
    try:
        conn = get_conn()
        try:
            conn.execute("SELECT 1").fetchone()
        finally:
            conn.close()
    except Exception:
        log.exception("health check failed")
        return JSONResponse(status_code=503, content={"ok": False, "db": False})
    return {"ok": True, "db": True}


# ---------- 账号 ----------

def _cleanup_sessions(conn):
    """顺手清掉过期令牌，避免 sessions 表无限增长。"""
    conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now_str(),))


@app.post("/api/register")
def register(body: RegisterIn):
    if not allow_register():
        raise HTTPException(status_code=403, detail="注册已关闭")
    username = body.username.strip()
    if not username:
        raise HTTPException(status_code=400, detail="用户名不能为空")
    conn = get_conn()
    try:
        if conn.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
            raise HTTPException(status_code=409, detail="用户名已存在")
        conn.execute(
            "INSERT INTO users(username, password_hash) VALUES(?, ?)",
            (username, hash_password(body.password)),
        )
        uid = conn.execute("SELECT id FROM users WHERE username=?", (username,)).fetchone()["id"]
        aid = new_archive_id()
        conn.execute(
            "INSERT INTO archives(id, owner_id, name, emoji) VALUES(?, ?, ?, ?)",
            (aid, uid, username + "的家族", "🏡"),
        )
        _cleanup_sessions(conn)
        token = new_token()
        conn.execute(
            "INSERT INTO sessions(token, user_id, expires_at) VALUES(?, ?, ?)",
            (token, uid, expires_str()),
        )
        conn.commit()
    finally:
        conn.close()
    return {"token": token, "user": {"id": uid, "username": username}, "archiveId": aid}


@app.post("/api/login")
def login(body: LoginIn):
    conn = get_conn()
    try:
        row = conn.execute(
            "SELECT id, username, password_hash FROM users WHERE username=?",
            (body.username.strip(),),
        ).fetchone()
        if not row or not verify_password(body.password, row["password_hash"]):
            raise HTTPException(status_code=401, detail="用户名或密码错误")
        _cleanup_sessions(conn)
        token = new_token()
        conn.execute(
            "INSERT INTO sessions(token, user_id, expires_at) VALUES(?, ?, ?)",
            (token, row["id"], expires_str()),
        )
        conn.commit()
        aid = conn.execute(
            "SELECT id FROM archives WHERE owner_id=? ORDER BY created_at, id LIMIT 1",
            (row["id"],),
        ).fetchone()
    finally:
        conn.close()
    return {
        "token": token,
        "user": {"id": row["id"], "username": row["username"]},
        "archiveId": aid["id"] if aid else None,
    }


@app.post("/api/logout")
def logout(user: dict = Depends(current_user), authorization: str | None = Header(default=None)):
    token = (authorization or "")[7:].strip()
    conn = get_conn()
    try:
        conn.execute("DELETE FROM sessions WHERE token=?", (token,))
        conn.commit()
    finally:
        conn.close()
    return {"ok": True}


@app.get("/api/me")
def me(user: dict = Depends(current_user)):
    return {"user": user}


# ---------- 档案 ----------

@app.get("/api/archives")
def list_archives(user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        rows = conn.execute(
            """
            SELECT a.id, a.name, a.emoji, a.owner_id, a.version, a.updated_at,
                   u.username AS owner_name,
                   CASE WHEN a.owner_id=? THEN 1 ELSE 0 END AS is_owner,
                   COALESCE(s.can_edit, 0) AS shared_can_edit,
                   (SELECT COUNT(*) FROM persons p WHERE p.archive_id = a.id) AS person_count
            FROM archives a
            JOIN users u ON u.id = a.owner_id
            LEFT JOIN shares s ON s.archive_id = a.id AND s.user_id = ?
            WHERE a.owner_id = ? OR s.user_id IS NOT NULL
            ORDER BY a.updated_at DESC
            """,
            (user["id"], user["id"], user["id"]),
        ).fetchall()
    finally:
        conn.close()
    out = []
    for r in rows:
        is_owner = bool(r["is_owner"])
        out.append({
            "id": r["id"], "name": r["name"], "emoji": r["emoji"],
            "version": r["version"], "updated_at": r["updated_at"],
            "owner_id": r["owner_id"], "owner_name": r["owner_name"],
            "person_count": r["person_count"],
            "is_owner": is_owner,
            "can_edit": True if is_owner else bool(r["shared_can_edit"]),
        })
    return {"archives": out}


@app.post("/api/archives")
def create_archive(user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        aid = new_archive_id()
        conn.execute(
            "INSERT INTO archives(id, owner_id, name, emoji) VALUES(?, ?, ?, ?)",
            (aid, user["id"], user["username"] + "的家族", "🏡"),
        )
        conn.commit()
    finally:
        conn.close()
    return {"id": aid}


@app.get("/api/archives/{archive_id}")
def get_archive(archive_id: str, user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        data = read_archive(conn, archive_id)
    finally:
        conn.close()
    return {
        "id": data["id"], "name": data["name"], "emoji": data["emoji"],
        "version": data["version"], "updated_at": data["updated_at"],
        "is_owner": acc["is_owner"], "can_edit": acc["can_edit"],
        "activeRegionId": data["activeRegionId"],
        "regionsCleared": data["regionsCleared"],
        "titlesSplit": data["titlesSplit"],
        "regions": data["regions"],
        "places": data["places"],
        "persons": data["persons"],
        "relations": data["relations"],
    }


@app.put("/api/archives/{archive_id}")
def save_archive(archive_id: str, body: ArchiveIn, user: dict = Depends(current_user)):
    if len(body.persons) > 20000 or len(body.relations) > 100000:
        raise HTTPException(status_code=413, detail="数据量过大")
    conn = get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        if not acc["can_edit"]:
            raise HTTPException(status_code=403, detail="只读分享，不能修改")
        new_version = write_archive(conn, archive_id, body.model_dump(), body.version)
    except VersionConflict as e:
        raise HTTPException(status_code=409, detail={
            "message": "数据已被其他人修改，请刷新后再改", "current_version": e.current,
        })
    finally:
        conn.close()
    return {"version": new_version}


@app.patch("/api/archives/{archive_id}")
def update_archive_meta(archive_id: str, body: ArchiveMetaIn, user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        if not acc["is_owner"]:
            raise HTTPException(status_code=403, detail="只有档案所有者能修改")
        if body.name is not None:
            name = body.name.strip()[:64]
            if not name:
                raise HTTPException(status_code=400, detail="名称不能为空")
            conn.execute("UPDATE archives SET name=? WHERE id=?", (name, archive_id))
        if body.emoji is not None:
            conn.execute("UPDATE archives SET emoji=? WHERE id=?", (body.emoji[:8], archive_id))
        conn.commit()
    finally:
        conn.close()
    return {"ok": True}


@app.delete("/api/archives/{archive_id}")
def delete_archive(archive_id: str, user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        if not acc["is_owner"]:
            raise HTTPException(status_code=403, detail="只有档案所有者能删除")
        conn.execute("DELETE FROM archives WHERE id=?", (archive_id,))
        conn.commit()
    finally:
        conn.close()
    return {"ok": True}


# ---------- 分享 ----------

@app.post("/api/archives/{archive_id}/share-code")
def create_share_code(archive_id: str, body: ShareCodeIn, user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        if not acc["is_owner"]:
            raise HTTPException(status_code=403, detail="只有档案所有者能分享")
        hours = max(1, min(int(body.expires_hours), 24 * 30))
        import datetime
        expires = (datetime.datetime.utcnow() + datetime.timedelta(hours=hours)).strftime("%Y-%m-%d %H:%M:%S")
        code = new_share_code()
        # 极小概率撞码：撞了就换一个
        for _ in range(5):
            if not conn.execute("SELECT 1 FROM share_codes WHERE code=?", (code,)).fetchone():
                break
            code = new_share_code()
        conn.execute(
            "INSERT INTO share_codes(code, archive_id, can_edit, expires_at) VALUES(?, ?, ?, ?)",
            (code, archive_id, 1 if body.can_edit else 0, expires),
        )
        conn.commit()
    finally:
        conn.close()
    return {"code": code, "can_edit": bool(body.can_edit), "expires_at": expires}


@app.post("/api/share-codes/redeem")
def redeem_share_code(body: RedeemIn, user: dict = Depends(current_user)):
    code = body.code.strip().upper()
    conn = get_conn()
    try:
        row = conn.execute("SELECT * FROM share_codes WHERE code=?", (code,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="分享码无效")
        if row["used_by"]:
            raise HTTPException(status_code=400, detail="分享码已被使用")
        if row["expires_at"] and row["expires_at"] < now_str():
            raise HTTPException(status_code=400, detail="分享码已过期")
        a = conn.execute("SELECT owner_id FROM archives WHERE id=?", (row["archive_id"],)).fetchone()
        if not a:
            raise HTTPException(status_code=404, detail="档案不存在")
        if a["owner_id"] == user["id"]:
            raise HTTPException(status_code=400, detail="这是你自己的档案")
        conn.execute(
            "INSERT OR REPLACE INTO shares(archive_id, user_id, can_edit) VALUES(?, ?, ?)",
            (row["archive_id"], user["id"], row["can_edit"]),
        )
        conn.execute("UPDATE share_codes SET used_by=? WHERE code=?", (user["id"], code))
        conn.commit()
    finally:
        conn.close()
    return {
        "archiveId": row["archive_id"],
        "can_edit": bool(row["can_edit"]),
    }


@app.get("/api/archives/{archive_id}/shares")
def list_shares(archive_id: str, user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        if not acc["is_owner"]:
            raise HTTPException(status_code=403, detail="只有档案所有者能查看分享")
        rows = conn.execute(
            "SELECT s.user_id, u.username, s.can_edit, s.created_at "
            "FROM shares s JOIN users u ON u.id=s.user_id WHERE s.archive_id=? ORDER BY s.created_at",
            (archive_id,),
        ).fetchall()
    finally:
        conn.close()
    return {"shares": [dict(r) for r in rows]}


@app.delete("/api/archives/{archive_id}/shares/{target_user_id}")
def remove_share(archive_id: str, target_user_id: int, user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        if not acc["is_owner"]:
            raise HTTPException(status_code=403, detail="只有档案所有者能取消分享")
        conn.execute("DELETE FROM shares WHERE archive_id=? AND user_id=?", (archive_id, target_user_id))
        conn.commit()
    finally:
        conn.close()
    return {"ok": True}


# ---------- 导出 ----------

@app.get("/api/archives/{archive_id}/export")
def export_archive(archive_id: str, user: dict = Depends(current_user)):
    conn = get_conn()
    try:
        _access(conn, archive_id, user["id"])
        data = read_archive(conn, archive_id)
    finally:
        conn.close()
    payload = {
        "version": 3,
        "regions": data["regions"],
        "activeRegionId": data["activeRegionId"],
        "regionsCleared": data["regionsCleared"],
        "places": data["places"],
        "persons": data["persons"],
        "relations": data["relations"],
        "titlesSplit": data["titlesSplit"],
    }
    return JSONResponse(
        content=payload,
        headers={"Content-Disposition": f'attachment; filename="family_{archive_id}.json"'},
    )


# ---------- 静态前端（同端口一体化） ----------
# Vite 构建产物在 dist/；API 路由先注册，StaticFiles 只兜底其余路径。
# 敏感路径已在中间件里拦截。
FRONTEND_DIR = os.path.join(PROJECT_DIR, "dist")
if os.path.isdir(FRONTEND_DIR):
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="static")
else:
    @app.get("/")
    def frontend_not_built():
        return HTMLResponse(
            "<meta charset='utf-8'><h1>前端尚未构建</h1>"
            "<p>请先在项目根目录运行：</p>"
            "<pre>npm install\nnpm run build</pre>"
            "<p>然后刷新本页。开发模式可运行 <code>npm run dev</code>（默认 5173，自动代理 /api）。</p>",
            status_code=503,
        )


# ---------- 演示数据 ----------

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


def seed_demo(username="demo", password="demo1234", name="演示家族"):
    """创建账号+演示档案。返回 (user_id, archive_id)；账号已存在返回 None。"""
    init_db()
    conn = get_conn()
    try:
        exists = conn.execute("SELECT id FROM users WHERE username=?", (username,)).fetchone()
        if exists:
            return None
        conn.execute(
            "INSERT INTO users(username, password_hash) VALUES(?, ?)",
            (username, hash_password(password)),
        )
        uid = conn.execute("SELECT id FROM users WHERE username=?", (username,)).fetchone()["id"]
        aid = new_archive_id()
        conn.execute(
            "INSERT INTO archives(id, owner_id, name, emoji) VALUES(?, ?, ?, ?)",
            (aid, uid, name, "🏡"),
        )
        conn.commit()
        write_archive(conn, aid, DEMO_DATA, 0)
        return uid, aid
    finally:
        conn.close()





# ---------- 在线备份 ----------

def backup_database(out_dir=None):
    if not os.path.exists(DB_PATH):
        raise FileNotFoundError("数据库不存在：%s（先启动一次服务）" % DB_PATH)
    out_dir = out_dir or os.path.join(PROJECT_DIR, "backups")
    os.makedirs(out_dir, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    target = os.path.join(out_dir, "family-%s.db" % stamp)
    n = 1
    while os.path.exists(target):
        n += 1
        target = os.path.join(out_dir, "family-%s-%d.db" % (stamp, n))

    src = sqlite3.connect(DB_PATH, timeout=10)
    dst = sqlite3.connect(target)
    try:
        with dst:
            src.backup(dst)
    finally:
        src.close()
        dst.close()
    return target





# ---------- 命令行入口 ----------

def main():
    ap = argparse.ArgumentParser(description="亲属关系地图后端（单文件）")
    ap.add_argument("--host", default=host(), help="绑定地址，默认 0.0.0.0")
    ap.add_argument("--port", type=int, default=port(), help="端口，默认 8000")
    ap.add_argument("--reload", action="store_true", help="开发模式：改代码自动重启")

    sub = ap.add_subparsers(dest="cmd")

    p_seed = sub.add_parser("seed-demo", help="创建演示账号（demo / demo1234）")
    p_seed.add_argument("--username", default="demo")
    p_seed.add_argument("--password", default="demo1234")
    p_seed.add_argument("--name", default="演示家族")

    p_backup = sub.add_parser("backup", help="在线备份 SQLite")
    p_backup.add_argument("--out", default=None, help="输出目录，默认项目下 backups/")

    args = ap.parse_args()

    if args.cmd == "seed-demo":
        if len(args.password) < 6:
            print("密码至少 6 位")
            return 1
        result = seed_demo(args.username, args.password, args.name)
        if result is None:
            print("账号「%s」已存在，未做修改。" % args.username)
            return 0
        _, aid = result
        print("已创建演示账号：")
        print("  用户名：%s" % args.username)
        print("  密码：  %s" % args.password)
        print("  档案：  %s（%s）" % (args.name, aid))
        print("启动服务后打开 http://127.0.0.1:8000 登录即可。")
        return 0

    if args.cmd == "backup":
        try:
            target = backup_database(args.out)
        except FileNotFoundError as e:
            print(e)
            return 1
        size = os.path.getsize(target)
        print("备份完成：%s（%.1f KB）" % (target, size / 1024.0))
        print("恢复：停服 → 用该文件替换 family.db → 删除 family.db-wal / family.db-shm → 再启动。")
        return 0

    import uvicorn

    if args.reload:
        uvicorn.run("server:app", host=args.host, port=args.port, reload=True)
    else:
        uvicorn.run(app, host=args.host, port=args.port)
    return 0


if __name__ == "__main__":
    sys.exit(main())
