# -*- coding: utf-8 -*-
"""SQLite 数据层：连接、建表、读写档案。

设计：
- 每个用户拥有自己的档案（archives），可把档案分享给其他用户（shares，带 can_edit 开关）
- 业务数据拆成 regions / places / persons / relations 四张子表，全部挂 archive_id
- 读取时组装回前端现有的 data 结构（{regions, places, persons, relations, ...}）
- 保存时在一个事务里删旧插新（全量替换 + 乐观锁 version）
"""
import json
import os
import sqlite3

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PROJECT_DIR = os.path.dirname(BASE_DIR)
# 数据库文件放在项目根目录；可用环境变量 KINSHIP_DB 覆盖（测试时指向临时文件）
DB_PATH = os.environ.get("KINSHIP_DB", os.path.join(PROJECT_DIR, "family.db"))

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