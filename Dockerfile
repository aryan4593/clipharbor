FROM node:22-bookworm-slim AS pot
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/* \
  && git clone --depth 1 https://github.com/Brainicism/bgutil-ytdlp-pot-provider.git /opt/pot
WORKDIR /opt/pot/server
RUN npm ci && npx tsc

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
COPY client/package*.json ./client/
COPY server/package*.json ./server/
RUN npm install
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg python3 python3-pip ca-certificates && rm -rf /var/lib/apt/lists/* \
  && python3 -m pip install --no-cache-dir --break-system-packages --pre "yt-dlp[default,curl-cffi]" bgutil-ytdlp-pot-provider
WORKDIR /app
COPY package*.json ./
COPY server/package*.json ./server/
RUN npm install --omit=dev
COPY --from=pot /opt/pot/server/package*.json /opt/pot/server/
COPY --from=pot /opt/pot/server/node_modules /opt/pot/server/node_modules
COPY --from=pot /opt/pot/server/build /opt/pot/server/build
COPY --from=build /app/client/dist ./client/dist
COPY server/src ./server/src
RUN mkdir -p /app/server/downloads
ENV PORT=8787
EXPOSE 8787
CMD ["npm", "start"]

