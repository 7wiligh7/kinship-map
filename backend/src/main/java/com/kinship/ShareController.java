package com.kinship;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 分享码生成 / 兑换，已分享成员查看 / 移除。 */
@RestController
@RequestMapping("/api")
public class ShareController {

    private final Db db;
    private final Auth auth;

    public ShareController(Db db, Auth auth) {
        this.db = db;
        this.auth = auth;
    }

    @PostMapping("/archives/{archiveId}/share-code")
    public Map<String, Object> createCode(@PathVariable String archiveId,
            @RequestBody Dtos.ShareCodeIn body,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        int rawHours = body.expiresHours() == null ? 72 : body.expiresHours();
        int hours = Math.max(1, Math.min(rawHours, 24 * 30));
        String expires = auth.expiresHours(hours);

        try (Connection c = db.get()) {
            Db.Access access = db.access(c, archiveId, user.id());
            if (!access.isOwner()) throw new ApiException(403, "只有档案所有者能分享");

            String code = auth.newShareCode();
            for (int i = 0; i < 5; i++) {
                try (PreparedStatement ps = c.prepareStatement("SELECT 1 FROM share_codes WHERE code=?")) {
                    ps.setString(1, code);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (!rs.next()) break;
                    }
                }
                code = auth.newShareCode();
            }

            try (PreparedStatement ps = c.prepareStatement(
                    "INSERT INTO share_codes(code, archive_id, can_edit, expires_at) VALUES(?, ?, ?, ?)")) {
                ps.setString(1, code);
                ps.setString(2, archiveId);
                ps.setInt(3, body.canEdit() ? 1 : 0);
                ps.setString(4, expires);
                ps.executeUpdate();
            }
            return Map.of("code", code, "can_edit", body.canEdit(), "expires_at", expires);
        }
    }

    @PostMapping("/share-codes/redeem")
    public Map<String, Object> redeem(@RequestBody Dtos.RedeemIn body,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        String code = body.code() == null ? "" : body.code().trim().toUpperCase();

        try (Connection c = db.get()) {
            c.setAutoCommit(false);
            try {
                String archiveId;
                boolean canEdit;
                try (PreparedStatement ps = c.prepareStatement("SELECT * FROM share_codes WHERE code=?")) {
                    ps.setString(1, code);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (!rs.next()) throw new ApiException(404, "分享码无效");
                        if (rs.getObject("used_by") != null) throw new ApiException(400, "分享码已被使用");
                        String exp = rs.getString("expires_at");
                        if (exp != null && exp.compareTo(auth.nowStr()) < 0) {
                            throw new ApiException(400, "分享码已过期");
                        }
                        archiveId = rs.getString("archive_id");
                        canEdit = rs.getInt("can_edit") != 0;
                    }
                }

                try (PreparedStatement ps = c.prepareStatement("SELECT owner_id FROM archives WHERE id=?")) {
                    ps.setString(1, archiveId);
                    try (ResultSet rs = ps.executeQuery()) {
                        if (!rs.next()) throw new ApiException(404, "档案不存在");
                        if (rs.getInt(1) == user.id()) throw new ApiException(400, "这是你自己的档案");
                    }
                }

                // 原子占用：并发兑换同一个码时只有一个账号能成功
                int claimed;
                try (PreparedStatement ps = c.prepareStatement(
                        "UPDATE share_codes SET used_by=? WHERE code=? AND used_by IS NULL")) {
                    ps.setInt(1, user.id());
                    ps.setString(2, code);
                    claimed = ps.executeUpdate();
                }
                if (claimed == 0) throw new ApiException(400, "分享码已被使用");

                // 不降级已有权限：只读码不能把可编辑分享改成只读
                try (PreparedStatement ps = c.prepareStatement(
                        "INSERT INTO shares(archive_id, user_id, can_edit) VALUES(?, ?, ?) "
                                + "ON CONFLICT(archive_id, user_id) DO UPDATE SET "
                                + "can_edit = MAX(shares.can_edit, excluded.can_edit)")) {
                    ps.setString(1, archiveId);
                    ps.setInt(2, user.id());
                    ps.setInt(3, canEdit ? 1 : 0);
                    ps.executeUpdate();
                }

                c.commit();
                return Map.of("archiveId", archiveId, "can_edit", canEdit);
            } catch (RuntimeException | SQLException e) {
                c.rollback();
                throw e;
            }
        }
    }

    @GetMapping("/archives/{archiveId}/shares")
    public Map<String, Object> listShares(@PathVariable String archiveId,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        List<Map<String, Object>> out = new ArrayList<>();
        try (Connection c = db.get()) {
            Db.Access access = db.access(c, archiveId, user.id());
            if (!access.isOwner()) throw new ApiException(403, "只有档案所有者能查看分享");
            try (PreparedStatement ps = c.prepareStatement(
                    "SELECT s.user_id, u.username, s.can_edit, s.created_at "
                            + "FROM shares s JOIN users u ON u.id=s.user_id "
                            + "WHERE s.archive_id=? ORDER BY s.created_at")) {
                ps.setString(1, archiveId);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        Map<String, Object> m = new LinkedHashMap<>();
                        m.put("user_id", rs.getInt("user_id"));
                        m.put("username", rs.getString("username"));
                        m.put("can_edit", rs.getInt("can_edit") != 0);
                        m.put("created_at", rs.getString("created_at"));
                        out.add(m);
                    }
                }
            }
        }
        return Map.of("shares", out);
    }

    @DeleteMapping("/archives/{archiveId}/shares/{targetUserId}")
    public Map<String, Object> removeShare(@PathVariable String archiveId,
            @PathVariable int targetUserId,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        try (Connection c = db.get()) {
            Db.Access access = db.access(c, archiveId, user.id());
            if (!access.isOwner()) throw new ApiException(403, "只有档案所有者能取消分享");
            try (PreparedStatement ps = c.prepareStatement(
                    "DELETE FROM shares WHERE archive_id=? AND user_id=?")) {
                ps.setString(1, archiveId);
                ps.setInt(2, targetUserId);
                ps.executeUpdate();
            }
        }
        return Map.of("ok", true);
    }
}