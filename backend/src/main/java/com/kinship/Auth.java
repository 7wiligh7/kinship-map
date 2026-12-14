package com.kinship;

import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.Optional;

import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.stereotype.Component;

/**
 * 认证：bcrypt 密码哈希 + 随机 token（存 sessions 表）。
 * 与原来的 Python 版本使用同一套 bcrypt 哈希和表结构，已有账号可直接登录。
 */
@Component
public class Auth {

    public record User(int id, String username) {}

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final DateTimeFormatter FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final String SHARE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

    private final AppConfig config;
    private final Db db;
    // 与 Python bcrypt.gensalt() 默认代价一致
    private final BCryptPasswordEncoder encoder = new BCryptPasswordEncoder(12);

    public Auth(AppConfig config, Db db) {
        this.config = config;
        this.db = db;
    }

    public String hashPassword(String password) {
        int bytes = password.getBytes(StandardCharsets.UTF_8).length;
        if (bytes > 72) {
            throw new ApiException(400, "密码过长：最多 72 字节（中文约 24 个字）");
        }
        return encoder.encode(password);
    }

    public boolean verifyPassword(String password, String hash) {
        try {
            return encoder.matches(password, hash);
        } catch (RuntimeException e) {
            return false;
        }
    }

    public String newToken() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    public String newArchiveId() {
        byte[] bytes = new byte[6];
        RANDOM.nextBytes(bytes);
        StringBuilder sb = new StringBuilder("ws_");
        for (byte b : bytes) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    public String newShareCode() {
        StringBuilder sb = new StringBuilder(8);
        for (int i = 0; i < 8; i++) sb.append(SHARE_ALPHABET.charAt(RANDOM.nextInt(SHARE_ALPHABET.length())));
        return sb.toString();
    }

    public String nowStr() {
        return LocalDateTime.now(ZoneOffset.UTC).format(FMT);
    }

    public String expiresStr() {
        return LocalDateTime.now(ZoneOffset.UTC).plusDays(config.sessionDays()).format(FMT);
    }

    public String expiresHours(int hours) {
        return LocalDateTime.now(ZoneOffset.UTC).plusHours(hours).format(FMT);
    }

    /**
     * 按明文 token 查登录用户。token 在库里只存 SHA-256 摘要。
     * 由 TokenAuthFilter 调用，查不到返回 empty。
     */
    public Optional<User> findUser(String token) {
        if (token == null || token.isBlank()) return Optional.empty();
        try (Connection c = db.get();
             PreparedStatement ps = c.prepareStatement(
                     "SELECT u.id, u.username FROM sessions s JOIN users u ON u.id=s.user_id "
                             + "WHERE s.token=? AND s.expires_at > ?")) {
            ps.setString(1, Crypto.sha256Hex(token));
            ps.setString(2, nowStr());
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return Optional.empty();
                return Optional.of(new User(rs.getInt("id"), rs.getString("username")));
            }
        } catch (SQLException e) {
            throw new IllegalStateException("读取登录状态失败", e);
        }
    }

    /**
     * 当前登录用户。身份由 Spring Security 的 SecurityContext 提供，
     * 在 TokenAuthFilter 认证成功后由过滤器链写入。
     * authorization 参数保留是为了兼容现有控制器调用。
     */
    public User currentUser(String authorization) {
        Authentication authentication = SecurityContextHolder.getContext().getAuthentication();
        if (authentication != null && authentication.getPrincipal() instanceof User user) {
            return user;
        }
        throw new ApiException(401, "未登录");
    }

    /** 顺手清掉过期令牌，避免 sessions 表无限增长。 */
    public void cleanupSessions(Connection c) throws SQLException {
        try (PreparedStatement ps = c.prepareStatement("DELETE FROM sessions WHERE expires_at <= ?")) {
            ps.setString(1, nowStr());
            ps.executeUpdate();
        }
    }
}