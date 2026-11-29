# ClipIQ Cloud Gateway — Lightweight Production Container
# Build from repository root:
#   node scripts/build-gateway.cjs
#   docker build -f server/cloud-gateway/Dockerfile -t clipiq-cloud-gateway:latest .

FROM node:22-bookworm-slim

WORKDIR /app

# Create non-root data directory for credit ledger & optional routing config
RUN mkdir -p /data && chown -R node:node /app /data

COPY --chown=node:node server/cloud-gateway/dist/server.cjs /app/server.cjs
COPY --chown=node:node server/cloud-gateway/dist/server.cjs.map /app/server.cjs.map

USER node

ENV NODE_ENV=production \
    CLIPIQ_GATEWAY_HOST=0.0.0.0 \
    CLIPIQ_GATEWAY_PORT=8787 \
    CLIPIQ_GATEWAY_DATA_PATH=/data/cloud-gateway-ledger.json \
    CLIPIQ_GATEWAY_DEV_MODE=true \
    CLIPIQ_GATEWAY_STARTER_CREDITS=500

EXPOSE 8787

VOLUME ["/data"]

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.CLIPIQ_GATEWAY_PORT || 8787) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "/app/server.cjs"]
