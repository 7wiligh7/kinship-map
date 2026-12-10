# -*- coding: utf-8 -*-
"""认证：密码哈希（bcrypt）+ 登录令牌（随机 token 存 sessions 表）。

不引入 JWT 库：令牌就是一个不可猜测的随机串，服务端查表校验，
注销即删行，天然支持"立即失效"，也少一个依赖。
"""
import datetime
import secrets

import bcrypt

from . import config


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
        days = config.session_days()
    t = datetime.datetime.utcnow() + datetime.timedelta(days=days)
    return t.strftime("%Y-%m-%d %H:%M:%S")


def new_archive_id():
    return "ws_" + secrets.token_hex(6)


def new_share_code():
    # 去掉容易混淆的字符（0/O、1/I/L），方便口头/手抄传递
    alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    return "".join(secrets.choice(alphabet) for _ in range(8))