FROM node:20-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev || npm install --omit=dev; mkdir -p node_modules

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
# git is needed to read HEAD/branch and list tracked files of the analyzed repo
# ca-certificates provides the public CA bundle so git can verify HTTPS remotes
# (e.g. github.com); without it clones fail with "CAfile: none".
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && update-ca-certificates \
    && rm -rf /var/lib/apt/lists/*
EXPOSE 5002
CMD ["node", "src/index.js"]
