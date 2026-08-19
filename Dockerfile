# Runs Fieldboard as a small persistent Node service.
# Compose publishes the container port only on the host loopback interface.
FROM node:22-bookworm-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY public ./public
COPY scripts ./scripts
COPY src ./src

RUN npm run build

ENV NODE_ENV=production

CMD ["node", "src/index.mjs"]
