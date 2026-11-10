FROM node:18-alpine AS build
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
COPY vendor/email-branding ./vendor/email-branding
COPY prisma ./prisma
COPY tsconfig.json ./
COPY src ./src
RUN npm ci && npx prisma generate && npm run build

FROM node:18-alpine
WORKDIR /app
RUN apk add --no-cache dumb-init openssl
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY vendor/email-branding ./vendor/email-branding
COPY prisma ./prisma
RUN npm ci --omit=dev && npx prisma generate
COPY --from=build /app/dist ./dist
HEALTHCHECK --interval=60s --timeout=10s --start-period=120s --retries=3 \
  CMD pgrep -f "dist/main.js" || exit 1
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "dist/main.js"]
