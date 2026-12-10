# -*- coding: utf-8 -*-
"""在线备份 SQLite 数据库（服务运行中也能安全备份）。

用法（项目根目录）：
    python -m backend.backup_db
    python -m backend.backup_db --out D:\\backups

生成 backups/family-YYYYmmdd-HHMMSS.db。恢复时停服，用它替换 family.db，
并删除同目录下的 family.db-wal / family.db-shm。
"""
import argparse
import datetime
import os
import sqlite3
import sys

from . import db


def backup(out_dir=None):
    if not os.path.exists(db.DB_PATH):
        raise FileNotFoundError("数据库不存在：%s（先启动一次服务）" % db.DB_PATH)
    out_dir = out_dir or os.path.join(db.PROJECT_DIR, "backups")
    os.makedirs(out_dir, exist_ok=True)
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    target = os.path.join(out_dir, "family-%s.db" % stamp)
    n = 1
    while os.path.exists(target):
        n += 1
        target = os.path.join(out_dir, "family-%s-%d.db" % (stamp, n))

    src = sqlite3.connect(db.DB_PATH, timeout=10)
    dst = sqlite3.connect(target)
    try:
        with dst:
            src.backup(dst)
    finally:
        src.close()
        dst.close()
    return target


def main():
    ap = argparse.ArgumentParser(description="备份 family.db")
    ap.add_argument("--out", default=None, help="输出目录，默认项目下 backups/")
    args = ap.parse_args()
    try:
        target = backup(args.out)
    except FileNotFoundError as e:
        print(e)
        return 1
    size = os.path.getsize(target)
    print("备份完成：%s（%.1f KB）" % (target, size / 1024.0))
    print("恢复：停服 → 用该文件替换 family.db → 删除 family.db-wal / family.db-shm → 再启动。")
    return 0


if __name__ == "__main__":
    sys.exit(main())