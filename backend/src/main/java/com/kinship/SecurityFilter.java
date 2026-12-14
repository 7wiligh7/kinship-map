package com.kinship;

import java.io.IOException;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * 基础安全响应头 + 敏感路径拦截。
 * 静态资源只来自 jar 内的 static/，这里是额外的防线。
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class SecurityFilter extends OncePerRequestFilter {

    private static final String[] SENSITIVE_PREFIXES = {
            "/backend", "/.git", "/.idea", "/tests", "/__pycache__", "/src/main", "/target"
    };
    private static final String[] SENSITIVE_SUFFIXES = {
            ".py", ".pyc", ".db", ".db-wal", ".db-shm", ".doc", ".docx", ".pdf", ".md",
            ".java", ".class", ".jar", ".pom"
    };

    /** 单个请求体上限（普通浏览器 JSON 请求都带 Content-Length）。 */
    private static final long MAX_BODY = 10L * 1024 * 1024;

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        response.setHeader("X-Content-Type-Options", "nosniff");
        response.setHeader("X-Frame-Options", "DENY");
        response.setHeader("Referrer-Policy", "same-origin");
        response.setHeader("Permissions-Policy", "geolocation=(self)");

        String path = request.getRequestURI();
        String low = path.toLowerCase();
        boolean blocked = false;
        for (String p : SENSITIVE_PREFIXES) {
            if (path.startsWith(p)) blocked = true;
        }
        for (String s : SENSITIVE_SUFFIXES) {
            if (low.endsWith(s)) blocked = true;
        }

        if (request.getContentLengthLong() > MAX_BODY) {
            response.setStatus(413);
            response.setContentType("application/json;charset=UTF-8");
            response.getWriter().write("{\"detail\":\"请求体过大\"}");
            return;
        }

        if (blocked) {
            response.setStatus(HttpServletResponse.SC_NOT_FOUND);
            response.setContentType("application/json;charset=UTF-8");
            response.getWriter().write("{\"detail\":\"Not Found\"}");
            return;
        }
        chain.doFilter(request, response);
    }
}