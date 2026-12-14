package com.kinship;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

import org.springframework.stereotype.Component;

/**
 * 运行时配置：优先系统属性，其次环境变量，最后默认值。
 * 系统属性优先是为了让 JUnit 能在启动 Spring 上下文前指向临时数据库。
 */
@Component
public class AppConfig {

    public static final Path PROJECT_DIR = Path.of(System.getProperty("user.dir")).toAbsolutePath().normalize();

    private final Path dbPath;

    public AppConfig() {
        String db = prop("KINSHIP_DB", "");
        this.dbPath = db.isBlank()
                ? PROJECT_DIR.resolve("data").resolve("family.db")
                : Path.of(db).toAbsolutePath().normalize();
    }

    public static String prop(String name, String def) {
        String v = System.getProperty(name);
        if (v == null) v = System.getenv(name);
        return v == null ? def : v;
    }

    private static boolean bool(String name, boolean def) {
        String v = prop(name, null);
        if (v == null) return def;
        String s = v.trim().toLowerCase();
        return !(s.equals("0") || s.equals("false") || s.equals("no") || s.equals("off") || s.isEmpty());
    }

    public Path dbPath() {
        return dbPath;
    }

    /** 是否允许新用户注册。每次请求读取，便于运维时不重启改环境变量。 */
    public boolean allowRegister() {
        return bool("KINSHIP_ALLOW_REGISTER", true);
    }

    /** 登录有效期（天），默认 30。 */
    public int sessionDays() {
        String v = prop("KINSHIP_SESSION_DAYS", "30");
        try {
            int n = Integer.parseInt(v.trim());
            return n >= 1 && n <= 365 ? n : 30;
        } catch (NumberFormatException e) {
            return 30;
        }
    }

    /** 跨域白名单，逗号分隔；空表示只允许同源。 */
    public List<String> corsOrigins() {
        String raw = prop("KINSHIP_CORS_ORIGINS", "").trim();
        List<String> out = new ArrayList<>();
        if (raw.isEmpty()) return out;
        for (String part : raw.split(",")) {
            String s = part.trim();
            if (!s.isEmpty()) out.add(s);
        }
        return out;
    }
}