# syntax=docker/dockerfile:1.7
# Built from the repository root, because this is an npm workspaces project and
# the only lock file is the root one. Build with:
#   docker build -f frontend/Dockerfile .

FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
RUN npm ci --ignore-scripts

FROM node:20-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./
COPY backend ./backend
COPY frontend ./frontend
ENV NEXT_TELEMETRY_DISABLED=1
# Baked into the client bundle, so these must be the public URLs the browser
# can reach. The AI key is never passed here; the frontend talks only to the API.
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_WS_URL
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_WS_URL=$NEXT_PUBLIC_WS_URL
RUN npm run build --workspace=frontend

FROM node:20-alpine AS runner
WORKDIR /app/frontend
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
RUN addgroup -S appgroup && adduser -S appuser -G appgroup
COPY --from=builder /app/frontend/public ./public
COPY --from=builder --chown=appuser:appgroup /app/frontend/.next/standalone/frontend ./
# The standalone output hoists dependencies to the workspace root, so they sit
# above the app directory and Node resolves them by walking up.
COPY --from=builder --chown=appuser:appgroup /app/frontend/.next/standalone/node_modules /app/node_modules
COPY --from=builder --chown=appuser:appgroup /app/frontend/.next/static ./.next/static
USER appuser
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
HEALTHCHECK --interval=10s --timeout=5s --retries=5 --start-period=15s \
  CMD node -e "fetch('http://localhost:3000').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
