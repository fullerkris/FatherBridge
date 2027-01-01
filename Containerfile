FROM docker.io/library/node:24-bookworm-slim AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM docker.io/library/node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    FATHERBRIDGE_HOME=/data \
    FATHERBRIDGE_HOST=0.0.0.0
RUN install -d -m 0700 -o node -g node /data
COPY --from=dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY src/*.js ./src/
USER node
EXPOSE 8787
CMD ["node", "src/gateway.js"]
