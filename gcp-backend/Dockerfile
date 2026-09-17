FROM node:20-alpine AS deps
WORKDIR /app

# Install dependencies first (better caching)
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:20-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Build only if you have a build script (TS, etc.)
RUN npm run build --if-present
RUN mkdir -p dist/services/ezcaterPortal/scraping && cp src/services/ezcaterPortal/scraping/*.py dist/services/ezcaterPortal/scraping/

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
# HTTP extraction uses Python's standard library; Chrome stays on the VPS host.
RUN apk add --no-cache python3

# Copy app + deps
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app ./

# Expose whatever your backend listens on (your earlier code uses 4000)
EXPOSE 4000

# Start (expects "start" script in package.json)
CMD ["npm", "run", "start"]
