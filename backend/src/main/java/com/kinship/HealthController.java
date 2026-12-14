package com.kinship;

import java.sql.Connection;
import java.sql.Statement;
import java.util.LinkedHashMap;
import java.util.Map;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** 存活检查：同时确认 SQLite 能读。 */
@RestController
public class HealthController {

    private final Db db;

    public HealthController(Db db) {
        this.db = db;
    }

    @GetMapping("/api/health")
    public ResponseEntity<Map<String, Object>> health() {
        try (Connection c = db.get(); Statement s = c.createStatement()) {
            s.executeQuery("SELECT 1").close();
            Map<String, Object> ok = new LinkedHashMap<>();
            ok.put("ok", true);
            ok.put("db", true);
            return ResponseEntity.ok(ok);
        } catch (Exception e) {
            Map<String, Object> bad = new LinkedHashMap<>();
            bad.put("ok", false);
            bad.put("db", false);
            return ResponseEntity.status(HttpStatus.SERVICE_UNAVAILABLE).body(bad);
        }
    }
}