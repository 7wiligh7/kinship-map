package com.kinship;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.client.TestRestTemplate;
import org.springframework.http.HttpEntity;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

/**
 * 后端黑盒测试：注册/登录/退出、档案读写、version 乐观锁、分享码、只读权限、跨档案隔离。
 * 使用临时数据库，不碰 family.db。
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class BackendApiTest {

    static Path tmp;

    static {
        try {
            tmp = Files.createTempDirectory("kinmap_java_test_");
            System.setProperty("KINSHIP_DB", tmp.resolve("test.db").toString());
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }

    @Autowired
    TestRestTemplate rest;

    @Autowired
    Auth auth;

    @Autowired
    Db db;

    @AfterAll
    static void cleanup() throws IOException {
        if (tmp != null) {
            try (var files = Files.walk(tmp)) {
                files.sorted((a, b) -> b.compareTo(a)).forEach(p -> {
                    try {
                        Files.deleteIfExists(p);
                    } catch (IOException ignored) {
                        // 忽略清理失败
                    }
                });
            }
        }
    }

    private static HttpHeaders bearer(String token) {
        HttpHeaders h = new HttpHeaders();
        h.setBearerAuth(token);
        return h;
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> body(ResponseEntity<Map> res) {
        return res.getBody() == null ? Map.of() : (Map<String, Object>) res.getBody();
    }

    private ResponseEntity<Map> post(String url, Object body, String token) {
        HttpHeaders h = token == null ? new HttpHeaders() : bearer(token);
        return rest.exchange(url, HttpMethod.POST, new HttpEntity<>(body, h), Map.class);
    }

    private ResponseEntity<Map> get(String url, String token) {
        HttpHeaders h = token == null ? new HttpHeaders() : bearer(token);
        return rest.exchange(url, HttpMethod.GET, new HttpEntity<>(h), Map.class);
    }

    private ResponseEntity<Map> put(String url, Object body, String token) {
        return rest.exchange(url, HttpMethod.PUT, new HttpEntity<>(body, bearer(token)), Map.class);
    }

    private ResponseEntity<Map> delete(String url, String token) {
        return rest.exchange(url, HttpMethod.DELETE, new HttpEntity<>(bearer(token)), Map.class);
    }

    private static Map<String, Object> payload(int version) {
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("version", version);
        p.put("persons", List.of(
                Map.of("id", "__self__", "name", "我", "gender", "m", "titles", List.of(), "placeId", ""),
                Map.of("id", "p1", "name", "6公", "gender", "m", "titles", List.of(), "placeId", "pl1")));
        p.put("places", List.of(Map.of("id", "pl1", "name", "老家", "note", "",
                "lat", 31.0, "lng", 111.0, "regionId", "")));
        p.put("relations", List.of(Map.of("from", "p1", "to", "__self__", "type", "6公")));
        p.put("regions", List.of());
        return p;
    }

    @Test
    @SuppressWarnings("unchecked")
    void fullFlow() {
        // 注册
        ResponseEntity<Map> r = post("/api/register", Map.of("username", "alice", "password", "secret1"), null);
        assertEquals(HttpStatus.OK, r.getStatusCode());
        Map<String, Object> a = body(r);
        String tokA = (String) a.get("token");
        String aid = (String) a.get("archiveId");
        assertNotNull(tokA);
        assertNotNull(aid);

        assertEquals(HttpStatus.CONFLICT,
                post("/api/register", Map.of("username", "alice", "password", "secret1"), null).getStatusCode());

        // 长密码：bcrypt 上限 72 字节，应返回 400 而不是 500
        String longPwd = "密".repeat(30);
        assertEquals(HttpStatus.BAD_REQUEST,
                post("/api/register", Map.of("username", "longpwd", "password", longPwd), null).getStatusCode());

        assertEquals(HttpStatus.UNAUTHORIZED,
                post("/api/login", Map.of("username", "alice", "password", "wrong"), null).getStatusCode());

        // 新档案为空
        Map<String, Object> d = body(get("/api/archives/" + aid, tokA));
        assertEquals(List.of(), d.get("persons"));

        // 保存 + 版本冲突
        assertEquals(HttpStatus.OK, put("/api/archives/" + aid, payload(0), tokA).getStatusCode());
        ResponseEntity<Map> conflict = put("/api/archives/" + aid, payload(0), tokA);
        assertEquals(HttpStatus.CONFLICT, conflict.getStatusCode());
        Map<String, Object> detail = (Map<String, Object>) body(conflict).get("detail");
        assertEquals(1, ((Number) detail.get("current_version")).intValue());

        // 未登录 + 无效 token
        assertEquals(HttpStatus.UNAUTHORIZED, get("/api/archives/" + aid, null).getStatusCode());
        assertEquals(HttpStatus.UNAUTHORIZED, get("/api/me", "not-a-real-token").getStatusCode());
        // 健康检查公开
        assertEquals(HttpStatus.OK, get("/api/health", null).getStatusCode());

        // 第二个用户：数据隔离
        Map<String, Object> b = body(post("/api/register", Map.of("username", "bob", "password", "secret2"), null));
        String tokB = (String) b.get("token");
        String bid = (String) b.get("archiveId");
        assertEquals(HttpStatus.FORBIDDEN, get("/api/archives/" + aid, tokB).getStatusCode());

        // 可编辑分享
        Map<String, Object> codeRes = body(post("/api/archives/" + aid + "/share-code",
                Map.of("can_edit", true), tokA));
        String code = (String) codeRes.get("code");
        assertEquals(HttpStatus.OK, post("/api/share-codes/redeem", Map.of("code", code), tokB).getStatusCode());
        assertTrue((Boolean) body(get("/api/archives/" + aid, tokB)).get("can_edit"));
        assertEquals(HttpStatus.OK, put("/api/archives/" + aid, payload(1), tokB).getStatusCode());

        // 只读分享
        Map<String, Object> c = body(post("/api/register", Map.of("username", "carol", "password", "secret3"), null));
        String tokC = (String) c.get("token");
        String code2 = (String) body(post("/api/archives/" + aid + "/share-code",
                Map.of("can_edit", false), tokA)).get("code");
        post("/api/share-codes/redeem", Map.of("code", code2), tokC);
        assertEquals(HttpStatus.FORBIDDEN, put("/api/archives/" + aid, payload(2), tokC).getStatusCode());
        assertEquals(HttpStatus.BAD_REQUEST,
                post("/api/share-codes/redeem", Map.of("code", code2), tokC).getStatusCode());

        // 导出
        ResponseEntity<Map> exp = get("/api/archives/" + aid + "/export", tokA);
        assertEquals(HttpStatus.OK, exp.getStatusCode());
        assertTrue(String.valueOf(exp.getHeaders().getFirst("Content-Disposition")).contains("attachment"));

        // 非 owner 不能删除
        assertEquals(HttpStatus.FORBIDDEN, delete("/api/archives/" + aid, tokB).getStatusCode());

        // 成员列表 + 取消分享
        List<Map<String, Object>> shares = (List<Map<String, Object>>) body(
                get("/api/archives/" + aid + "/shares", tokA)).get("shares");
        assertEquals(2, shares.size());
        assertEquals(HttpStatus.OK, delete("/api/archives/" + aid + "/shares/" + shares.get(0).get("user_id"), tokA)
                .getStatusCode());

        // 相同业务 id 在不同档案互不覆盖
        Map<String, Object> sameA = samePayload(2, "A");
        Map<String, Object> sameB = samePayload(0, "B");
        assertEquals(HttpStatus.OK, put("/api/archives/" + aid, sameA, tokA).getStatusCode());
        assertEquals(HttpStatus.OK, put("/api/archives/" + bid, sameB, tokB).getStatusCode());
        Map<String, Object> da = body(get("/api/archives/" + aid, tokA));
        Map<String, Object> db = body(get("/api/archives/" + bid, tokB));
        assertEquals("我A", ((List<Map<String, Object>>) da.get("persons")).get(0).get("name"));
        assertEquals("我B", ((List<Map<String, Object>>) db.get("persons")).get(0).get("name"));

        // 退出后 token 立即失效
        assertEquals(HttpStatus.OK, post("/api/logout", null, tokB).getStatusCode());
        assertEquals(HttpStatus.UNAUTHORIZED, get("/api/archives/" + bid, tokB).getStatusCode());

        // 静态入口
        ResponseEntity<String> index = rest.getForEntity("/", String.class);
        assertEquals(HttpStatus.OK, index.getStatusCode());
        assertTrue(index.getBody() != null && index.getBody().contains("亲属关系地图"));
    }

    private static Map<String, Object> samePayload(int version, String label) {
        Map<String, Object> p = new LinkedHashMap<>();
        p.put("version", version);
        p.put("persons", List.of(Map.of("id", "__self__", "name", "我" + label, "gender", "m",
                "titles", List.of(), "placeId", "pl_same")));
        p.put("places", List.of(Map.of("id", "pl_same", "name", "同 id 地点" + label, "note", "",
                "lat", 30.0, "lng", 110.0, "regionId", "")));
        p.put("relations", new ArrayList<>());
        p.put("regions", List.of());
        return p;
    }

    @Test
    void rawSessionTokensAreMigrated() throws Exception {
        String raw = "raw-token-for-migration-test";
        try (Connection c = db.get()) {
            c.createStatement().executeUpdate(
                    "INSERT INTO users(username, password_hash) VALUES('migrate','x')");
            int uid;
            try (ResultSet rs = c.createStatement().executeQuery("SELECT id FROM users WHERE username='migrate'")) {
                rs.next();
                uid = rs.getInt(1);
            }
            c.createStatement().executeUpdate(
                    "INSERT INTO archives(id, owner_id) VALUES('ws_migrate'," + uid + ")");
            try (PreparedStatement ps = c.prepareStatement(
                    "INSERT INTO sessions(token, user_id, expires_at) VALUES(?,?,?)")) {
                ps.setString(1, raw);
                ps.setInt(2, uid);
                ps.setString(3, "2999-01-01 00:00:00");
                ps.executeUpdate();
            }
        }

        db.init(); // 第二次初始化应把明文 token 原地换成哈希

        try (Connection c = db.get();
             ResultSet rs = c.createStatement().executeQuery(
                     "SELECT token FROM sessions WHERE user_id=(SELECT id FROM users WHERE username='migrate')")) {
            assertTrue(rs.next());
            assertEquals(Crypto.sha256Hex(raw), rs.getString(1));
            assertEquals(64, rs.getString(1).length());
        }
    }

    @Test
    void bcryptCompatibilityAndPasswordLimit() {
        // Python bcrypt 生成的 $2b$ 哈希（密码 compat123），Java 必须能校验，
        // 否则 existing family.db 里的账号无法登录。
        String pythonHash = "$2b$12$cBXscCgIMGxPIPUDM5F1Eu8TtXYBlFqIadBnwQEVTMr5puhZUVM12";
        assertTrue(auth.verifyPassword("compat123", pythonHash));
        assertFalse(auth.verifyPassword("wrong", pythonHash));

        String hash = auth.hashPassword("compat123");
        assertTrue(auth.verifyPassword("compat123", hash));
        assertFalse(auth.verifyPassword("wrong", hash));
        assertThrows(ApiException.class, () -> auth.hashPassword("密".repeat(30)));
    }
}