# ---- Stage 1: Build React/Vite frontend ----
FROM node:20-alpine AS builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---- Stage 2: Python production image ----
FROM python:3.11-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --create-home --uid 1000 user
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/ ./backend/
COPY skills/ ./skills/
COPY scripts/ ./scripts/
COPY --from=builder /app/frontend/dist ./frontend/dist

# Flagsmith CLI v2 (checksum-verified installer) so live CLI X-Ray queries work in the container.
RUN curl -fsSL https://get.flagsmith.com | sh -s -- --bin-dir /usr/local/bin --no-modify-path \
    && flagsmith --version
ENV PORT=7860
EXPOSE 7860
USER user
CMD ["sh", "-c", "uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-7860}"]
