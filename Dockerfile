# 第一阶段：构建 Vue 前端（frontend/dist）
FROM node:24-alpine AS frontend
WORKDIR /app/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci

COPY frontend/index.html frontend/vite.config.mjs ./
COPY frontend/src ./src
COPY frontend/public ./public
RUN npm run build

# 第二阶段：Spring Boot 后端，把 dist 打进 jar 的 static/
FROM maven:3.9-eclipse-temurin-21 AS backend
WORKDIR /app/backend

COPY backend/pom.xml ./
RUN mvn -B -q dependency:go-offline

COPY backend/src ./src
COPY --from=frontend /app/frontend/dist /app/frontend/dist
RUN mvn -B -DskipTests package

# 第三阶段：只带 JRE 的运行镜像
FROM eclipse-temurin:21-jre

ENV KINSHIP_DB=/app/data/family.db \
    KINSHIP_HOST=0.0.0.0 \
    KINSHIP_PORT=8000

WORKDIR /app

# curl 供 HEALTHCHECK；创建非 root 用户并让 /app 可写
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 1001 kinmap \
    && useradd --system --uid 1001 --gid kinmap --home-dir /app --no-create-home kinmap \
    && mkdir -p /app/data

COPY --from=backend /app/backend/target/kinship-map.jar ./kinship-map.jar
RUN chown -R kinmap:kinmap /app

USER kinmap

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8000/api/health >/dev/null || exit 1

CMD ["java", "-jar", "kinship-map.jar"]