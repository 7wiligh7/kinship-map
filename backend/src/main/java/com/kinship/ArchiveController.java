package com.kinship;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 档案列表、读取、保存、改名、删除、导出。 */
@RestController
@RequestMapping("/api")
public class ArchiveController {

    private final Db db;
    private final Auth auth;

    public ArchiveController(Db db, Auth auth) {
        this.db = db;
        this.auth = auth;
    }

    @GetMapping("/archives")
    public Map<String, Object> list(@RequestHeader(value = "Authorization", required = false) String header)
            throws SQLException {
        Auth.User user = auth.currentUser(header);
        List<Map<String, Object>> out = new ArrayList<>();
        try (Connection c = db.get();
             PreparedStatement ps = c.prepareStatement("""
                     SELECT a.id, a.name, a.emoji, a.owner_id, a.version, a.updated_at,
                            u.username AS owner_name,
                            CASE WHEN a.owner_id=? THEN 1 ELSE 0 END AS is_owner,
                            COALESCE(s.can_edit, 0) AS shared_can_edit,
                            (SELECT COUNT(*) FROM persons p WHERE p.archive_id = a.id) AS person_count
                     FROM archives a
                     JOIN users u ON u.id = a.owner_id
                     LEFT JOIN shares s ON s.archive_id = a.id AND s.user_id = ?
                     WHERE a.owner_id = ? OR s.user_id IS NOT NULL
                     ORDER BY a.updated_at DESC
                     """)) {
            ps.setInt(1, user.id());
            ps.setInt(2, user.id());
            ps.setInt(3, user.id());
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    boolean isOwner = rs.getInt("is_owner") != 0;
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("id", rs.getString("id"));
                    m.put("name", rs.getString("name"));
                    m.put("emoji", rs.getString("emoji"));
                    m.put("version", rs.getInt("version"));
                    m.put("updated_at", rs.getString("updated_at"));
                    m.put("owner_id", rs.getInt("owner_id"));
                    m.put("owner_name", rs.getString("owner_name"));
                    m.put("person_count", rs.getInt("person_count"));
                    m.put("is_owner", isOwner);
                    m.put("can_edit", isOwner || rs.getInt("shared_can_edit") != 0);
                    out.add(m);
                }
            }
        }
        return Map.of("archives", out);
    }

    @PostMapping("/archives")
    public Map<String, Object> create(@RequestHeader(value = "Authorization", required = false) String header)
            throws SQLException {
        Auth.User user = auth.currentUser(header);
        String aid = auth.newArchiveId();
        try (Connection c = db.get();
             PreparedStatement ps = c.prepareStatement(
                     "INSERT INTO archives(id, owner_id, name, emoji) VALUES(?, ?, ?, ?)")) {
            ps.setString(1, aid);
            ps.setInt(2, user.id());
            ps.setString(3, user.username() + "的家族");
            ps.setString(4, "🏡");
            ps.executeUpdate();
        }
        return Map.of("id", aid);
    }

    @GetMapping("/archives/{archiveId}")
    public Map<String, Object> get(@PathVariable String archiveId,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        try (Connection c = db.get()) {
            Db.Access access = db.access(c, archiveId, user.id());
            Map<String, Object> data = db.readArchive(c, archiveId);
            if (data == null) throw new ApiException(404, "档案不存在");
            data.put("is_owner", access.isOwner());
            data.put("can_edit", access.canEdit());
            return data;
        }
    }

    @PutMapping("/archives/{archiveId}")
    public Map<String, Object> save(@PathVariable String archiveId,
            @RequestBody Dtos.ArchiveIn body,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        if (body.persons().size() > 20000 || body.relations().size() > 100000) {
            throw new ApiException(413, "数据量过大");
        }
        try (Connection c = db.get()) {
            Db.Access access = db.access(c, archiveId, user.id());
            if (!access.canEdit()) throw new ApiException(403, "只读分享，不能修改");
        }
        try {
            int version = db.writeArchive(archiveId, body, body.version());
            return Map.of("version", version);
        } catch (Db.VersionConflict e) {
            Map<String, Object> detail = new LinkedHashMap<>();
            detail.put("message", "数据已被其他人修改，请刷新后再改");
            detail.put("current_version", e.current());
            throw new ApiException(409, detail);
        } catch (Db.MissingArchive e) {
            throw new ApiException(404, "档案不存在");
        }
    }

    @PatchMapping("/archives/{archiveId}")
    public Map<String, Object> updateMeta(@PathVariable String archiveId,
            @RequestBody Dtos.ArchiveMetaIn body,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        try (Connection c = db.get()) {
            Db.Access access = db.access(c, archiveId, user.id());
            if (!access.isOwner()) throw new ApiException(403, "只有档案所有者能修改");
            if (body.name() != null) {
                String name = body.name().trim();
                if (name.isEmpty()) throw new ApiException(400, "名称不能为空");
                if (name.length() > 64) name = name.substring(0, 64);
                try (PreparedStatement ps = c.prepareStatement("UPDATE archives SET name=? WHERE id=?")) {
                    ps.setString(1, name);
                    ps.setString(2, archiveId);
                    ps.executeUpdate();
                }
            }
            if (body.emoji() != null) {
                String emoji = firstCodePoints(body.emoji(), 8);
                try (PreparedStatement ps = c.prepareStatement("UPDATE archives SET emoji=? WHERE id=?")) {
                    ps.setString(1, emoji);
                    ps.setString(2, archiveId);
                    ps.executeUpdate();
                }
            }
        }
        return Map.of("ok", true);
    }

    @DeleteMapping("/archives/{archiveId}")
    public Map<String, Object> delete(@PathVariable String archiveId,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        try (Connection c = db.get()) {
            Db.Access access = db.access(c, archiveId, user.id());
            if (!access.isOwner()) throw new ApiException(403, "只有档案所有者能删除");
            try (PreparedStatement ps = c.prepareStatement("DELETE FROM archives WHERE id=?")) {
                ps.setString(1, archiveId);
                ps.executeUpdate();
            }
        }
        return Map.of("ok", true);
    }

    @GetMapping("/archives/{archiveId}/export")
    public ResponseEntity<Map<String, Object>> export(@PathVariable String archiveId,
            @RequestHeader(value = "Authorization", required = false) String header) throws SQLException {
        Auth.User user = auth.currentUser(header);
        Map<String, Object> data;
        try (Connection c = db.get()) {
            db.access(c, archiveId, user.id());
            data = db.readArchive(c, archiveId);
        }
        if (data == null) throw new ApiException(404, "档案不存在");

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("version", 3);
        payload.put("regions", data.get("regions"));
        payload.put("activeRegionId", data.get("activeRegionId"));
        payload.put("regionsCleared", data.get("regionsCleared"));
        payload.put("places", data.get("places"));
        payload.put("persons", data.get("persons"));
        payload.put("relations", data.get("relations"));
        payload.put("titlesSplit", data.get("titlesSplit"));

        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"family_" + archiveId + ".json\"")
                .contentType(MediaType.APPLICATION_JSON)
                .body(payload);
    }

    private static String firstCodePoints(String s, int max) {
        int[] cps = s.codePoints().limit(max).toArray();
        return new String(cps, 0, cps.length);
    }
}