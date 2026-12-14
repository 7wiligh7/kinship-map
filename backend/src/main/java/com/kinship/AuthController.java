package com.kinship;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.LinkedHashMap;
import java.util.Map;

import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 注册 / 登录 / 退出 / 当前用户。 */
@RestController
@RequestMapping("/api")
public class AuthController {

    private final Db db;
    private final Auth auth;
    private final AppConfig config;

    public AuthController(Db db, Auth auth, AppConfig config) {
        this.db = db;
        this.auth = auth;
        this.config = config;
    }

    private static Map<String, Object> userJson(Auth.User u) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id", u.id());
        m.put("username", u.username());
        return m;
    }

    @PostMapping("/register")
    public Map<String, Object> register(@RequestBody Dtos.RegisterIn body) throws SQLException {
        if (!config.allowRegister()) throw new ApiException(403, "注册已关闭");
        String username = body.username() == null ? "" : body.username().trim();
        String password = body.password() == null ? "" : body.password();
        if (username.isEmpty()) throw new ApiException(400, "用户名不能为空");
        if (username.length() > 32) throw new ApiException(400, "用户名最多 32 个字符");
        if (password.length() < 6) throw new ApiException(400, "密码至少 6 位");

        String hash = auth.hashPassword(password);

        try (Connection c = db.get()) {
            c.setAutoCommit(false);
            try {
                try (PreparedStatement ps = c.prepareStatement("SELECT 1 FROM users WHERE username=?")) {
                    ps.setString(1, username);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (rs.next()) throw new ApiException(409, "用户名已存在");
                    }
                }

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

                String aid = auth.newArchiveId();
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO archives(id, owner_id, name, emoji) VALUES(?, ?, ?, ?)")) {
                    ps.setString(1, aid);
                    ps.setInt(2, uid);
                    ps.setString(3, username + "的家族");
                    ps.setString(4, "🏡");
                    ps.executeUpdate();
                }

                auth.cleanupSessions(c);
                String token = auth.newToken();
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO sessions(token, user_id, expires_at) VALUES(?, ?, ?)")) {
                    ps.setString(1, Crypto.sha256Hex(token));
                    ps.setInt(2, uid);
                    ps.setString(3, auth.expiresStr());
                    ps.executeUpdate();
                }

                c.commit();
                Map<String, Object> user = new LinkedHashMap<>();
                user.put("id", uid);
                user.put("username", username);
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("token", token);
                out.put("user", user);
                out.put("archiveId", aid);
                return out;
            } catch (RuntimeException | SQLException e) {
                c.rollback();
                if (e instanceof SQLException && String.valueOf(e.getMessage()).contains("UNIQUE")) {
                    throw new ApiException(409, "用户名已存在");
                }
                throw e;
            }
        }
    }

    @PostMapping("/login")
    public Map<String, Object> login(@RequestBody Dtos.LoginIn body) throws SQLException {
        String username = body.username() == null ? "" : body.username().trim();
        String password = body.password() == null ? "" : body.password();

        try (Connection c = db.get()) {
            int uid;
            String name;
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT id, username, password_hash FROM users WHERE username=?")) {
                ps.setString(1, username);
                try (ResultSet rs = ps.executeQuery()) {
                    if (!rs.next() || !auth.verifyPassword(password, rs.getString("password_hash"))) {
                        throw new ApiException(401, "用户名或密码错误");
                    }
                    uid = rs.getInt("id");
                    name = rs.getString("username");
                }
            }

            c.setAutoCommit(false);
            try {
                auth.cleanupSessions(c);
                String token = auth.newToken();
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO sessions(token, user_id, expires_at) VALUES(?, ?, ?)")) {
                    ps.setString(1, Crypto.sha256Hex(token));
                    ps.setInt(2, uid);
                    ps.setString(3, auth.expiresStr());
                    ps.executeUpdate();
                }
                c.commit();

                String aid = null;
                try (PreparedStatement ps = c.prepareStatement(
                        "SELECT id FROM archives WHERE owner_id=? ORDER BY created_at, id LIMIT 1")) {
                    ps.setInt(1, uid);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (rs.next()) aid = rs.getString(1);
                    }
                }

                Map<String, Object> user = new LinkedHashMap<>();
                user.put("id", uid);
                user.put("username", name);
                Map<String, Object> out = new LinkedHashMap<>();
                out.put("token", token);
                out.put("user", user);
                out.put("archiveId", aid);
                return out;
            } catch (RuntimeException | SQLException e) {
                c.rollback();
                throw e;
            }
        }
    }

    @PostMapping("/logout")
    public Map<String, Object> logout(@RequestHeader(value = "Authorization", required = false) String header)
            throws SQLException {
        auth.currentUser(header);
        String token = header.substring(7).trim();
        try (Connection c = db.get();
             PreparedStatement ps = c.prepareStatement("DELETE FROM sessions WHERE token=?")) {
            ps.setString(1, Crypto.sha256Hex(token));
            ps.executeUpdate();
        }
        return Map.of("ok", true);
    }

    @GetMapping("/me")
    public Map<String, Object> me(@RequestHeader(value = "Authorization", required = false) String header) {
        return Map.of("user", userJson(auth.currentUser(header)));
    }
}