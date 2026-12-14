package com.kinship;

import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;

import com.fasterxml.jackson.databind.ObjectMapper;

/** 命令行工具：seed-demo（演示账号）与 backup（在线备份）。 */
public final class Cli {

    private static final ObjectMapper JSON = new ObjectMapper();

    private Cli() {}

    public static int run(String[] args) throws Exception {
        AppConfig config = new AppConfig();
        Db db = new Db(config);
        db.init();
        Auth auth = new Auth(config, db);

        if ("seed-demo".equals(args[0])) return seedDemo(args, db, auth);
        if ("backup".equals(args[0])) return backup(args, config, db);
        System.out.println("未知命令：" + args[0]);
        return 1;
    }

    private static String opt(String[] args, String name, String def) {
        for (int i = 1; i < args.length - 1; i++) {
            if (args[i].equals(name)) return args[i + 1];
        }
        return def;
    }

    private static int seedDemo(String[] args, Db db, Auth auth) throws Exception {
        String username = opt(args, "--username", "demo");
        String password = opt(args, "--password", "demo1234");
        String name = opt(args, "--name", "演示家族");
        if (password.length() < 6) {
            System.out.println("密码至少 6 位");
            return 1;
        }

        String aid;
        try (Connection c = db.get()) {
            try (PreparedStatement ps = c.prepareStatement("SELECT id FROM users WHERE username=?")) {
                ps.setString(1, username);
                try (ResultSet rs = ps.executeQuery()) {
                    if (rs.next()) {
                        System.out.println("账号「" + username + "」已存在，未做修改。");
                        return 0;
                    }
                }
            }
            String hash = auth.hashPassword(password);
            c.setAutoCommit(false);
            try {
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO users(username, password_hash) VALUES(?, ?)")) {
                    ps.setString(1, username);
                    ps.setString(2, hash);
                    ps.executeUpdate();
                }
                int uid;
                try (PreparedStatement ps = c.prepareStatement("SELECT id FROM users WHERE username=?")) {
                    ps.setString(1, username);
                    try (ResultSet rs = ps.executeQuery()) {
                        rs.next();
                        uid = rs.getInt(1);
                    }
                }
                aid = auth.newArchiveId();
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO archives(id, owner_id, name, emoji) VALUES(?, ?, ?, ?)")) {
                    ps.setString(1, aid);
                    ps.setInt(2, uid);
                    ps.setString(3, name);
                    ps.setString(4, "🏡");
                    ps.executeUpdate();
                }
                c.commit();
            } catch (Exception e) {
                c.rollback();
                throw e;
            }
        }

        Dtos.ArchiveIn demo;
        try (InputStream in = Cli.class.getResourceAsStream("/demo.json")) {
            demo = JSON.readValue(in, Dtos.ArchiveIn.class);
        }
        db.writeArchive(aid, demo, 0);

        System.out.println("已创建演示账号：");
        System.out.println("  用户名：" + username);
        System.out.println("  密码：  " + password);
        System.out.println("  档案：  " + name + "（" + aid + "）");
        System.out.println("启动服务后打开 http://127.0.0.1:8000 登录即可。");
        return 0;
    }

    private static int backup(String[] args, AppConfig config, Db db) throws Exception {
        Path dbFile = config.dbPath();
        if (!Files.exists(dbFile)) {
            System.out.println("数据库不存在：" + dbFile + "（先启动一次服务）");
            return 1;
        }
        String out = opt(args, "--out", null);
        Path outDir = out == null ? AppConfig.PROJECT_DIR.resolve("data").resolve("backups") : Path.of(out);
        Files.createDirectories(outDir);

        String stamp = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss"));
        Path target = outDir.resolve("family-" + stamp + ".db");
        int n = 1;
        while (Files.exists(target)) {
            target = outDir.resolve("family-" + stamp + "-" + (++n) + ".db");
        }

        String sql = "VACUUM INTO '" + target.toAbsolutePath().toString().replace("'", "''") + "'";
        try (Connection c = db.get(); Statement s = c.createStatement()) {
            s.execute(sql);
        }
        System.out.println("备份完成：" + target + "（" + (Files.size(target) / 1024) + " KB）");
        System.out.println("恢复：停服 → 用该文件替换 " + dbFile + " → 删除同目录 family.db-wal / family.db-shm → 再启动。");
        return 0;
    }
}