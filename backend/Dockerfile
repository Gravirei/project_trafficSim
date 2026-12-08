# syntax=docker/dockerfile:1.7
# Built from the repository root, because this is an npm workspaces project and
# the only lock file is the root one. Build with:
#   docker build -f backend/Dockerfile .

FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN npm ci --omit=dev --ignore-scripts

FROM node:20-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN npm ci --ignore-scripts
COPY backend/tsconfig.json ./backend/
COPY backend/src ./backend/src
COPY backend/database ./backend/database
RUN npm run build --workspace=backend

FROM node:20-alpine AS runner
WORKDIR /app/backend
ENV NODE_ENV=production
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
COPY --from=deps /app/node_modules /app/node_modules
COPY --from=builder /app/backend/dist ./dist
COPY --from=builder /app/backend/database ./database
COPY backend/package.json ./
USER appuser
EXPOSE 3001
HEALTHCHECK --interval=10s --timeout=5s --retries=5 --start-period=10s \
  CMD node -e "fetch('http://localhost:3001/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "dist/server.js"]
