# The buying-signals receiver. It has no runtime dependencies, so the image is Node and
# the compiled JavaScript. Build: docker build -t buying-signals .
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-alpine
LABEL org.opencontainers.image.title="buying-signals" \
      org.opencontainers.image.description="Receives signed GetSales events and forwards the ones you pick to Slack or any URL." \
      org.opencontainers.image.url="https://getsales.io/buying-signals/" \
      org.opencontainers.image.source="https://github.com/getsales-io/buying-signals" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.vendor="GetSales"
ENV NODE_ENV=production \
    PORT=8080
WORKDIR /app
COPY package.json ./
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
ENTRYPOINT ["node", "dist/bin.js"]
CMD ["serve"]
