FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates python3 python3-venv \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt ./
RUN python3 -m venv /venv && /venv/bin/pip install --no-cache-dir -r requirements.txt
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
# 99:100 is Unraid's nobody:users. The codex folder must exist before the first sign-in.
RUN mkdir -p /data/codex && chmod 700 /data/codex && chown -R 99:100 /data
ENV NODE_ENV=production PYTHON=/venv/bin/python DATA_DIR=/data MODEL_DIR=/data/models HOME=/data \
    CODEX_HOME=/data/codex PATH=/app/node_modules/.bin:$PATH
# Only has an effect when the container is started with the NVIDIA runtime.
ENV NVIDIA_VISIBLE_DEVICES=all NVIDIA_DRIVER_CAPABILITIES=compute,utility
EXPOSE 8080
USER 99:100
CMD ["node", "src/index.js"]
