# 亲属关系地图 — 后端

FastAPI + SQLite。用户账号、档案存取、分享码共享。

## 依赖

```bash
pip install fastapi uvicorn bcrypt
```

（测试另需 `httpx`。）

## 启动

在项目根目录：

```bash
python run_backend.py                 # 0.0.0.0:8001，局域网可访问
python run_backend.py --port 9000     # 换端口
```

同一个端口同时提供网页和 API：本机打开 `http://127.0.0.1:8001/`，其他设备打开 `http://<本机局域网IP>:8001/`。

网页需要的源码/文档/数据库路径已在中间件里拦截（`/backend`、`*.py`、`*.db`、`*.md` 等返回 404）。

## 数据

- 数据库文件：项目根目录 `family.db`（已加入 .gitignore，**含真实数据，不要提交**）
- 备份：**复制 `family.db` 即可**；建议停服或用 SQLite 的 `.backup` 命令
- 表结构：`users / sessions / archives / shares / share_codes / regions / places / persons / relations`

## 主要 API

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/register` | 注册（自动建默认档案） |
| POST | `/api/login` | 登录 → token |
| POST | `/api/logout` | 注销（token 失效） |
| GET | `/api/me` | 当前用户 |
| GET | `/api/archives` | 我的 + 分享给我的档案 |
| POST | `/api/archives` | 新建档案 |
| GET | `/api/archives/{id}` | 读档案（整包 data） |
| PUT | `/api/archives/{id}` | 保存（带 version 乐观锁，冲突 409） |
| DELETE | `/api/archives/{id}` | 删除（仅 owner） |
| POST | `/api/archives/{id}/share-code` | 生成分享码（可选 can_edit） |
| POST | `/api/share-codes/redeem` | 兑换分享码 |
| GET | `/api/archives/{id}/shares` | 分享成员（owner） |
| DELETE | `/api/archives/{id}/shares/{uid}` | 取消分享（owner） |
| GET | `/api/archives/{id}/export` | 导出 JSON |

除注册/登录/兑换码外，其余接口需请求头 `Authorization: Bearer <token>`。

## 测试

```bash
python -m backend.test_api
```

用临时数据库，不碰 `family.db`。