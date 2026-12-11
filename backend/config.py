# -*- coding: utf-8 -*-
"""运行时配置：全部来自环境变量。

这样本机、Docker、云主机可以共用同一份代码，不需要改文件。
只放"部署相关"的开关；地图/搜索等前端配置仍在 config.js。
"""
import os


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