FROM node:22-alpine

WORKDIR /app

# Install deps first for better layer caching. package-lock.json is optional
# (glob keeps the COPY from failing if it's absent).
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

# App source. config.local.js is excluded via .dockerignore and mounted at
# runtime instead, so the Real-Debrid key never lands in an image layer.
COPY . .

ENV PORT=7010
EXPOSE 7010

CMD ["node", "index.js"]
