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

FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

# Copy app + deps
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app ./

# Expose whatever your backend listens on (your earlier code uses 4000)
EXPOSE 4000

# Start (expects "start" script in package.json)
CMD ["npm", "run", "start"]
