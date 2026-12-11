# 第一阶段：构建 Vue 前端
FROM node:24-alpine AS frontend
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html vite.config.mjs ./
COPY web ./web
COPY public ./public
RUN npm run build

# 第二阶段：Python + FastAPI，托管 dist 和 API
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    KINSHIP_DB=/app/data/family.db \
    KINSHIP_HOST=0.0.0.0 \
    KINSHIP_PORT=8001

WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY backend ./backend
COPY run_backend.py ./
COPY --from=frontend /app/dist ./dist
RUN mkdir -p /app/data

EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8001/api/health', timeout=3)"

CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8001"]