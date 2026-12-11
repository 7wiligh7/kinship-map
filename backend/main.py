# -*- coding: utf-8 -*-
"""亲属关系地图 — Web 后端 API（FastAPI + SQLite）

启动（在项目根目录）：
    python -m uvicorn backend.main:app --host 0.0.0.0 --port 8001

数据模型：用户账号 → 档案（archives）→ 四张子表（regions/places/persons/relations）；
档案可通过"分享码"共享给其他用户，分享时可选是否允许编辑。
"""
from typing import Any
import logging
import os

from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import auth, config, db

log = logging.getLogger("uvicorn.error")

app = FastAPI(title="亲属关系地图 API", version="1.0")

# 默认同源（网页和 API 同一个端口），不开放跨域。
# 只有把前端单独放在别的端口/域名时，才用 KINSHIP_CORS_ORIGINS 配置白名单。
_cors = config.cors_origins()
if _cors:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=_cors,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )


@app.on_event("startup")
def _startup():
    db.init_db()
    log.info(
        "kinmap ready: db=%s register=%s cors=%s",
        db.DB_PATH,
        "on" if config.allow_register() else "off",
        ",".join(_cors) if _cors else "same-origin",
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
               or low in ("/.gitignore", "/run_backend.py"))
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
    conn = db.get_conn()
    try:
        row = conn.execute(
            "SELECT u.id, u.username FROM sessions s JOIN users u ON u.id=s.user_id "
            "WHERE s.token=? AND s.expires_at > ?",
            (token, auth.now_str()),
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
        conn = db.get_conn()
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
    conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (auth.now_str(),))


@app.post("/api/register")
def register(body: RegisterIn):
    if not config.allow_register():
        raise HTTPException(status_code=403, detail="注册已关闭")
    username = body.username.strip()
    if not username:
        raise HTTPException(status_code=400, detail="用户名不能为空")
    conn = db.get_conn()
    try:
        if conn.execute("SELECT 1 FROM users WHERE username=?", (username,)).fetchone():
            raise HTTPException(status_code=409, detail="用户名已存在")
        conn.execute(
            "INSERT INTO users(username, password_hash) VALUES(?, ?)",
            (username, auth.hash_password(body.password)),
        )
        uid = conn.execute("SELECT id FROM users WHERE username=?", (username,)).fetchone()["id"]
        aid = auth.new_archive_id()
        conn.execute(
            "INSERT INTO archives(id, owner_id, name, emoji) VALUES(?, ?, ?, ?)",
            (aid, uid, username + "的家族", "🏡"),
        )
        _cleanup_sessions(conn)
        token = auth.new_token()
        conn.execute(
            "INSERT INTO sessions(token, user_id, expires_at) VALUES(?, ?, ?)",
            (token, uid, auth.expires_str()),
        )
        conn.commit()
    finally:
        conn.close()
    return {"token": token, "user": {"id": uid, "username": username}, "archiveId": aid}


@app.post("/api/login")
def login(body: LoginIn):
    conn = db.get_conn()
    try:
        row = conn.execute(
            "SELECT id, username, password_hash FROM users WHERE username=?",
            (body.username.strip(),),
        ).fetchone()
        if not row or not auth.verify_password(body.password, row["password_hash"]):
            raise HTTPException(status_code=401, detail="用户名或密码错误")
        _cleanup_sessions(conn)
        token = auth.new_token()
        conn.execute(
            "INSERT INTO sessions(token, user_id, expires_at) VALUES(?, ?, ?)",
            (token, row["id"], auth.expires_str()),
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
    conn = db.get_conn()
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
    conn = db.get_conn()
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
    conn = db.get_conn()
    try:
        aid = auth.new_archive_id()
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
    conn = db.get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        data = db.read_archive(conn, archive_id)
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
    conn = db.get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        if not acc["can_edit"]:
            raise HTTPException(status_code=403, detail="只读分享，不能修改")
        new_version = db.write_archive(conn, archive_id, body.model_dump(), body.version)
    except db.VersionConflict as e:
        raise HTTPException(status_code=409, detail={
            "message": "数据已被其他人修改，请刷新后再改", "current_version": e.current,
        })
    finally:
        conn.close()
    return {"version": new_version}


@app.patch("/api/archives/{archive_id}")
def update_archive_meta(archive_id: str, body: ArchiveMetaIn, user: dict = Depends(current_user)):
    conn = db.get_conn()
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
    conn = db.get_conn()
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
    conn = db.get_conn()
    try:
        acc = _access(conn, archive_id, user["id"])
        if not acc["is_owner"]:
            raise HTTPException(status_code=403, detail="只有档案所有者能分享")
        hours = max(1, min(int(body.expires_hours), 24 * 30))
        import datetime
        expires = (datetime.datetime.utcnow() + datetime.timedelta(hours=hours)).strftime("%Y-%m-%d %H:%M:%S")
        code = auth.new_share_code()
        # 极小概率撞码：撞了就换一个
        for _ in range(5):
            if not conn.execute("SELECT 1 FROM share_codes WHERE code=?", (code,)).fetchone():
                break
            code = auth.new_share_code()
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
    conn = db.get_conn()
    try:
        row = conn.execute("SELECT * FROM share_codes WHERE code=?", (code,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="分享码无效")
        if row["used_by"]:
            raise HTTPException(status_code=400, detail="分享码已被使用")
        if row["expires_at"] and row["expires_at"] < auth.now_str():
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
    conn = db.get_conn()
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
    conn = db.get_conn()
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
    conn = db.get_conn()
    try:
        _access(conn, archive_id, user["id"])
        data = db.read_archive(conn, archive_id)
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
FRONTEND_DIR = os.path.join(db.PROJECT_DIR, "dist")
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