package com.kinship;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import com.fasterxml.jackson.databind.ObjectMapper;

import jakarta.annotation.PostConstruct;

import org.springframework.stereotype.Component;

/**
 * SQLite 数据层：连接、建表、档案读写。
 *
 * 设计：
 * - 每个用户拥有自己的档案（archives），可把档案分享给其他用户（shares，带 can_edit 开关）
 * - 业务数据拆成 regions / places / persons / relations 四张子表，全部挂 archive_id
 * - 读取时组装回前端现有的 data 结构
 * - 保存时在一个事务里全量替换，用 version 乐观锁
 */
@Component
public class Db {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static final String SCHEMA = """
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
            """;

    private static final String INDEXES = """
            CREATE INDEX IF NOT EXISTS idx_regions_ws ON regions(archive_id);
            CREATE INDEX IF NOT EXISTS idx_places_ws ON places(archive_id);
            CREATE INDEX IF NOT EXISTS idx_persons_ws ON persons(archive_id);
            CREATE INDEX IF NOT EXISTS idx_relations_ws ON relations(archive_id);
            CREATE INDEX IF NOT EXISTS idx_shares_user ON shares(user_id);
            CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
            """;

    /** 早期版本主键只有 id，不同档案同 id 会互相覆盖；升级为 (archive_id, id)。 */
    private static final Map<String, String> REBUILD_DDL = Map.of(
            "regions", """
                    CREATE TABLE regions (
                      archive_id TEXT NOT NULL REFERENCES archives(id) ON DELETE CASCADE,
                      id TEXT NOT NULL,
                      name TEXT,
                      polygon TEXT,
                      ord INTEGER NOT NULL DEFAULT 0,
                      PRIMARY KEY (archive_id, id)
                    );""",
            "places", """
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
            "persons", """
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
                    );""");

    private final AppConfig config;
    private final String url;

    public Db(AppConfig config) {
        this.config = config;
        this.url = "jdbc:sqlite:" + config.dbPath();
        try {
            java.nio.file.Files.createDirectories(config.dbPath().toAbsolutePath().getParent());
        } catch (java.io.IOException e) {
            throw new IllegalStateException("创建数据目录失败：" + config.dbPath(), e);
        }
    }

    public Connection get() throws SQLException {
        Connection c = DriverManager.getConnection(url);
        try (Statement s = c.createStatement()) {
            s.execute("PRAGMA foreign_keys=ON");
            s.execute("PRAGMA busy_timeout=10000");
            try {
                s.execute("PRAGMA journal_mode=WAL");
            } catch (SQLException ignored) {
                // 某些只读环境不允许改 journal 模式
            }
        }
        return c;
    }

    @PostConstruct
    public void init() {
        try (Connection c = get()) {
            c.setAutoCommit(true);
            try (Statement s = c.createStatement()) {
                s.execute("PRAGMA foreign_keys=OFF");
                for (String sql : SCHEMA.split(";")) {
                    if (!sql.isBlank()) s.execute(sql);
                }
            }
            upgradeCompositePk(c);
            try (Statement s = c.createStatement()) {
                for (String sql : INDEXES.split(";")) {
                    if (!sql.isBlank()) s.execute(sql);
                }
            }
            hashLegacySessionTokens(c);
        } catch (SQLException e) {
            throw new IllegalStateException("初始化数据库失败：" + config.dbPath(), e);
        }
    }

    /** 旧库里的会话 token 是明文；启动时原地换成 SHA-256，已有登录不用重新登录。 */
    private void hashLegacySessionTokens(Connection c) throws SQLException {
        List<String> raw = new ArrayList<>();
        try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("SELECT token FROM sessions")) {
            while (rs.next()) {
                String t = rs.getString(1);
                if (t != null && t.length() != 64) raw.add(t);
            }
        }
        if (raw.isEmpty()) return;
        c.setAutoCommit(false);
        try {
            for (String token : raw) {
                try (PreparedStatement ps = c.prepareStatement("UPDATE sessions SET token=? WHERE token=?")) {
                    ps.setString(1, Crypto.sha256Hex(token));
                    ps.setString(2, token);
                    ps.executeUpdate();
                }
            }
            c.commit();
        } catch (SQLException e) {
            c.rollback();
            throw e;
        } finally {
            c.setAutoCommit(true);
        }
    }

    private void upgradeCompositePk(Connection c) throws SQLException {
        for (String table : List.of("regions", "places", "persons")) {
            List<String> columns = new ArrayList<>();
            List<String> pks = new ArrayList<>();
            try (Statement s = c.createStatement(); ResultSet rs = s.executeQuery("PRAGMA table_info(" + table + ")")) {
                while (rs.next()) {
                    columns.add(rs.getString("name"));
                    if (rs.getInt("pk") > 0) pks.add(rs.getString("name"));
                }
            }
            if (pks.equals(List.of("archive_id", "id"))) continue;
            String cols = String.join(", ", columns);
            try (Statement s = c.createStatement()) {
                s.execute("ALTER TABLE " + table + " RENAME TO " + table + "_old");
                s.execute(REBUILD_DDL.get(table));
                s.execute("INSERT INTO " + table + " (" + cols + ") SELECT " + cols + " FROM " + table + "_old");
                s.execute("DROP TABLE " + table + "_old");
            }
        }
    }

    /* ================= 档案读写 ================= */

    public record Access(Map<String, Object> archive, boolean isOwner, boolean canEdit) {}

    public static class VersionConflict extends RuntimeException {
        private final int current;

        public VersionConflict(int current) {
            super("版本冲突");
            this.current = current;
        }

        public int current() {
            return current;
        }
    }

    public static class MissingArchive extends RuntimeException {
        public MissingArchive() {
            super("档案不存在");
        }
    }

    public Map<String, Object> archiveRow(Connection c, String archiveId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM archives WHERE id=?")) {
            ps.setString(1, archiveId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                return rowToMap(rs);
            }
        }
    }

    private static Map<String, Object> rowToMap(ResultSet rs) throws SQLException {
        Map<String, Object> m = new LinkedHashMap<>();
        var meta = rs.getMetaData();
        for (int i = 1; i <= meta.getColumnCount(); i++) {
            m.put(meta.getColumnLabel(i), rs.getObject(i));
        }
        return m;
    }

    /** 返回访问权限；档案不存在 404，未分享 403。 */
    public Access access(Connection c, String archiveId, int userId) throws SQLException {
        Map<String, Object> a = archiveRow(c, archiveId);
        if (a == null) throw new ApiException(404, "档案不存在");
        int ownerId = ((Number) a.get("owner_id")).intValue();
        if (ownerId == userId) return new Access(a, true, true);
        try (PreparedStatement ps = c.prepareStatement(
                "SELECT can_edit FROM shares WHERE archive_id=? AND user_id=?")) {
            ps.setString(1, archiveId);
            ps.setInt(2, userId);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) throw new ApiException(403, "无权访问该档案");
                return new Access(a, false, rs.getInt(1) != 0);
            }
        }
    }

    /** 把档案从子表组装回前端 data 结构；不存在返回 null。 */
    public Map<String, Object> readArchive(Connection c, String archiveId) throws SQLException {
        Map<String, Object> a = archiveRow(c, archiveId);
        if (a == null) return null;

        List<Map<String, Object>> regions = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM regions WHERE archive_id=? ORDER BY ord, id")) {
            ps.setString(1, archiveId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> r = new LinkedHashMap<>();
                    r.put("id", rs.getString("id"));
                    r.put("name", rs.getString("name") == null ? "" : rs.getString("name"));
                    Object polygon = fromJson(rs.getString("polygon"));
                    r.put("polygon", polygon instanceof List ? polygon : List.of());
                    regions.add(r);
                }
            }
        }

        List<Map<String, Object>> places = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM places WHERE archive_id=? ORDER BY ord, id")) {
            ps.setString(1, archiveId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> p = new LinkedHashMap<>();
                    p.put("id", rs.getString("id"));
                    p.put("name", rs.getString("name") == null ? "" : rs.getString("name"));
                    p.put("note", rs.getString("note") == null ? "" : rs.getString("note"));
                    p.put("lat", rs.getObject("lat"));
                    p.put("lng", rs.getObject("lng"));
                    p.put("regionId", rs.getString("region_id"));
                    places.add(p);
                }
            }
        }

        List<Map<String, Object>> persons = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM persons WHERE archive_id=? ORDER BY ord, id")) {
            ps.setString(1, archiveId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> p = new LinkedHashMap<>();
                    p.put("id", rs.getString("id"));
                    p.put("name", rs.getString("name") == null ? "" : rs.getString("name"));
                    p.put("gender", rs.getString("gender") == null ? "" : rs.getString("gender"));
                    p.put("age", rs.getObject("age"));
                    Object titles = fromJson(rs.getString("titles"));
                    p.put("titles", titles instanceof List ? titles : List.of());
                    p.put("placeId", rs.getString("place_id"));
                    if (rs.getInt("is_ego") != 0) p.put("isEgo", true);
                    persons.add(p);
                }
            }
        }

        List<Map<String, Object>> relations = new ArrayList<>();
        try (PreparedStatement ps = c.prepareStatement("SELECT * FROM relations WHERE archive_id=? ORDER BY id")) {
            ps.setString(1, archiveId);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> r = new LinkedHashMap<>();
                    r.put("from", rs.getString("from_id"));
                    r.put("to", rs.getString("to_id"));
                    r.put("type", rs.getString("type"));
                    relations.add(r);
                }
            }
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", a.get("id"));
        out.put("name", a.get("name"));
        out.put("emoji", a.get("emoji"));
        out.put("owner_id", a.get("owner_id"));
        out.put("version", a.get("version"));
        out.put("activeRegionId", a.get("active_region_id"));
        out.put("regionsCleared", ((Number) a.get("regions_cleared")).intValue() != 0);
        out.put("titlesSplit", a.get("titles_split"));
        out.put("updated_at", a.get("updated_at"));
        out.put("regions", regions);
        out.put("places", places);
        out.put("persons", persons);
        out.put("relations", relations);
        return out;
    }

    /**
     * 全量替换档案数据。
     * 关键：先用带 version 条件的 UPDATE 抢占写入权，再改子表；失败整体回滚。
     * 这样两个用户同时保存时，第二个一定拿到 409，而不是覆盖或 500。
     */
    public int writeArchive(String archiveId, Dtos.ArchiveIn data, int expectedVersion) throws SQLException {
        try (Connection c = get()) {
            c.setAutoCommit(false);
            try {
                int updated;
                try (PreparedStatement ps = c.prepareStatement(
                        "UPDATE archives SET version=version+1, updated_at=datetime('now'), "
                                + "active_region_id=?, regions_cleared=?, titles_split=? "
                                + "WHERE id=? AND version=?")) {
                    ps.setString(1, data.activeRegionId());
                    ps.setInt(2, data.regionsCleared() ? 1 : 0);
                    ps.setInt(3, data.titlesSplit());
                    ps.setString(4, archiveId);
                    ps.setInt(5, expectedVersion);
                    updated = ps.executeUpdate();
                }
                if (updated == 0) {
                    Integer current = currentVersion(c, archiveId);
                    if (current == null) throw new MissingArchive();
                    throw new VersionConflict(current);
                }

                for (String table : List.of("regions", "places", "persons", "relations")) {
                    try (PreparedStatement ps = c.prepareStatement("DELETE FROM " + table + " WHERE archive_id=?")) {
                        ps.setString(1, archiveId);
                        ps.executeUpdate();
                    }
                }

                insertRegions(c, archiveId, data.regions());
                insertPlaces(c, archiveId, data.places());
                insertPersons(c, archiveId, data.persons());
                insertRelations(c, archiveId, data.relations());

                c.commit();
                return expectedVersion + 1;
            } catch (RuntimeException | SQLException e) {
                try {
                    c.rollback();
                } catch (SQLException ignored) {
                    // 保留原始异常
                }
                throw e;
            }
        }
    }

    public Integer currentVersion(Connection c, String archiveId) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("SELECT version FROM archives WHERE id=?")) {
            ps.setString(1, archiveId);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getInt(1) : null;
            }
        }
    }

    private void insertRegions(Connection c, String archiveId, List<Map<String, Object>> list) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "INSERT OR REPLACE INTO regions(id, archive_id, name, polygon, ord) VALUES(?,?,?,?,?)")) {
            int i = 0;
            for (Map<String, Object> r : list) {
                ps.setString(1, str(r.get("id")));
                ps.setString(2, archiveId);
                ps.setString(3, str(r.get("name")));
                ps.setString(4, toJson(r.get("polygon")));
                ps.setInt(5, i++);
                ps.addBatch();
            }
            ps.executeBatch();
        }
    }

    private void insertPlaces(Connection c, String archiveId, List<Map<String, Object>> list) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "INSERT OR REPLACE INTO places(id, archive_id, name, note, lat, lng, region_id, ord) "
                        + "VALUES(?,?,?,?,?,?,?,?)")) {
            int i = 0;
            for (Map<String, Object> p : list) {
                ps.setString(1, str(p.get("id")));
                ps.setString(2, archiveId);
                ps.setString(3, str(p.get("name")));
                ps.setString(4, str(p.get("note")));
                setDouble(ps, 5, p.get("lat"));
                setDouble(ps, 6, p.get("lng"));
                ps.setString(7, str(p.get("regionId")));
                ps.setInt(8, i++);
                ps.addBatch();
            }
            ps.executeBatch();
        }
    }

    private void insertPersons(Connection c, String archiveId, List<Map<String, Object>> list) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "INSERT OR REPLACE INTO persons(id, archive_id, name, gender, age, titles, place_id, is_ego, ord) "
                        + "VALUES(?,?,?,?,?,?,?,?,?)")) {
            int i = 0;
            for (Map<String, Object> p : list) {
                ps.setString(1, str(p.get("id")));
                ps.setString(2, archiveId);
                ps.setString(3, str(p.get("name")));
                ps.setString(4, str(p.get("gender")));
                setInt(ps, 5, p.get("age"));
                ps.setString(6, toJson(p.get("titles")));
                ps.setString(7, str(p.get("placeId")));
                ps.setInt(8, Boolean.TRUE.equals(p.get("isEgo")) ? 1 : 0);
                ps.setInt(9, i++);
                ps.addBatch();
            }
            ps.executeBatch();
        }
    }

    private void insertRelations(Connection c, String archiveId, List<Map<String, Object>> list) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement(
                "INSERT INTO relations(archive_id, from_id, to_id, type) VALUES(?,?,?,?)")) {
            for (Map<String, Object> r : list) {
                String from = str(r.get("from"));
                String to = str(r.get("to"));
                String type = str(r.get("type"));
                if (from == null || to == null || type == null) continue;
                ps.setString(1, archiveId);
                ps.setString(2, from);
                ps.setString(3, to);
                ps.setString(4, type);
                ps.addBatch();
            }
            ps.executeBatch();
        }
    }

    /* ================= 小工具 ================= */

    private static String str(Object v) {
        return v == null ? null : String.valueOf(v);
    }

    private static void setDouble(PreparedStatement ps, int i, Object v) throws SQLException {
        Double d = asDouble(v);
        if (d == null) ps.setNull(i, java.sql.Types.REAL);
        else ps.setDouble(i, d);
    }

    private static void setInt(PreparedStatement ps, int i, Object v) throws SQLException {
        Integer n = asInt(v);
        if (n == null) ps.setNull(i, java.sql.Types.INTEGER);
        else ps.setInt(i, n);
    }

    public static Integer asInt(Object v) {
        if (v == null || v instanceof Boolean) return null;
        try {
            return (int) Math.floor(Double.parseDouble(String.valueOf(v).trim()));
        } catch (NumberFormatException e) {
            return null;
        }
    }

    public static Double asDouble(Object v) {
        if (v == null) return null;
        try {
            return Double.parseDouble(String.valueOf(v).trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static String toJson(Object v) {
        try {
            return JSON.writeValueAsString(v == null ? List.of() : v);
        } catch (Exception e) {
            throw new IllegalStateException("JSON 序列化失败", e);
        }
    }

    private static Object fromJson(String s) {
        if (s == null || s.isBlank()) return null;
        try {
            return JSON.readValue(s, Object.class);
        } catch (Exception e) {
            return null;
        }
    }
}