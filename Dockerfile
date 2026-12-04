FROM node:22-bookworm-slim AS build

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY web/ ./web/
COPY scripts/build.mjs ./scripts/
COPY demo-fixtures/public-examples/bookshop/first-screen.png \
     demo-fixtures/public-examples/bookshop/bookshop-clip.mp4 \
     ./demo-fixtures/public-examples/bookshop/
RUN npm run build

FROM node:22-bookworm-slim

WORKDIR /app
ENV HOST=0.0.0.0 PORT=4191 CLOSEUP_DATA=/data CLOSEUP_LOCAL=0

RUN install -d -m 700 -o node -g node /data \
    && install -m 600 -o node -g node /dev/null /data/.keep
COPY package.json ./
COPY --from=build /app/node_modules/ ./node_modules/
COPY --from=build /app/dist/ ./dist/
COPY scripts/preview.mjs ./scripts/
COPY web/domain.js ./web/
COPY server/ ./server/

USER node
EXPOSE 4191
CMD ["node", "server/index.mjs"]
