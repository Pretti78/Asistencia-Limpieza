FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# better-sqlite3 ya incluye binarios precompilados: no hace falta compilar nada.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
COPY public ./public
EXPOSE 3000
CMD ["node", "src/server.js"]
