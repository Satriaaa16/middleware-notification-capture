FROM ghcr.io/puppeteer/puppeteer:23.11.1

USER root
WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/data && chown -R pptruser:pptruser /app
USER pptruser

ENV NODE_ENV=production
ENV CHROME_PATH=/home/pptruser/.cache/puppeteer/chrome/linux-131.0.6778.204/chrome-linux64/chrome

EXPOSE 3000 8080
CMD ["node", "middle-server.js"]
