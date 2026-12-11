# 亲属关系地图 — 后端

FastAPI + SQLite。用户账号、档案存取、分享码共享。

## 依赖

```bash
pip install -r requirements.txt        # 运行
pip install -r requirements-dev.txt    # 测试
```

## 启动

前端由 Vite 构建到 `dist/`，FastAPI 托管该目录。首次运行：

```bash
npm install
npm run build
python run_backend.py                 # 0.0.0.0:8000，局域网可访问
python run_backend.py --port 9000     # 换端口
python run_backend.py --reload        # 开发模式（后端热重载）
```

前端开发时另开一个终端：

```bash
python run_backend.py     # API 8000
npm run dev               # Vite 5173，/api 自动代理到 8000
```

同一个端口同时提供网页和 API：本机打开 `http://127.0.0.1:8000/`，其他设备打开 `http://<本机局域网IP>:8000/`。

未构建 `dist/` 时，访问 `/` 会返回一段“请先 npm run build”的提示；API 不受影响。

网页需要的源码/文档/数据库路径已在中间件里拦截（`/backend`、`*.py`、`*.db`、`*.md` 等返回 404），并附带基础安全响应头。

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `KINSHIP_DB` | `<项目>/family.db` | SQLite 路径 |
| `KINSHIP_ALLOW_REGISTER` | `1` | 是否允许注册 |
| `KINSHIP_SESSION_DAYS` | `30` | 登录有效期 |
| `KINSHIP_HOST` / `KINSHIP_PORT` | `0.0.0.0` / `8000` | `run_backend.py` 监听地址 |
| `KINSHIP_CORS_ORIGINS` | 空 | 跨域白名单，留空=同源 |

## Docker

```bash
cp .env.example .env
docker compose up -d --build
```

数据库在宿主机 `./data/family.db`；`docker compose down` 停止但保留数据。

## 演示账号

```bash
python -m backend.seed_demo
# demo / demo1234，含 4 地点 / 8 人物 / 7 关系
```

## 数据与备份

- 数据库：`family.db`（已 gitignore，**含真实数据，不要提交**）
- 表结构：`users / sessions / archives / shares / share_codes / regions / places / persons / relations`
- 在线备份（运行中也可）：

  ```bash
  python -m backend.backup_db
  python -m backend.backup_db --out D:\backups
  ```

  恢复：停服 → 用备份替换 `family.db` → 删除 `family.db-wal` / `family.db-shm` → 启动。

## 主要 API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 存活检查（含数据库） |
| POST | `/api/register` | 注册（自动建默认档案；可被 `KINSHIP_ALLOW_REGISTER=0` 关闭） |
| POST | `/api/login` | 登录 → token |
| POST | `/api/logout` | 注销（token 失效） |
| GET | `/api/me` | 当前用户 |
| GET | `/api/archives` | 我的 + 分享给我的档案 |
| POST | `/api/archives` | 新建档案 |
| GET | `/api/archives/{id}` | 读档案（整包 data） |
| PUT | `/api/archives/{id}` | 保存（带 version 乐观锁，冲突 409） |
| PATCH | `/api/archives/{id}` | 改名 / 换图标（owner） |
| DELETE | `/api/archives/{id}` | 删除（仅 owner） |
| POST | `/api/archives/{id}/share-code` | 生成分享码（可选 can_edit） |
| POST | `/api/share-codes/redeem` | 兑换分享码 |
| GET | `/api/archives/{id}/shares` | 分享成员（owner） |
| DELETE | `/api/archives/{id}/shares/{uid}` | 取消分享（owner） |
| GET | `/api/archives/{id}/export` | 导出 JSON |

除注册/登录/兑换码外，其余接口需请求头 `Authorization: Bearer <token>`。

## 测试

```bash
python -m backend.test_api    # API：注册/登录/档案/版本冲突/分享/权限/跨档案隔离
python -m backend.test_ops    # 运维：演示数据/健康检查/安全头/注册开关/备份
```

都用临时数据库，不碰 `family.db`。