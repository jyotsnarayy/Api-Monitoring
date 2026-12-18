FROM node:24-alpine

WORKDIR /app

COPY package.json yarn.lock ./

RUN yarn install --frozen-lockfile

COPY . .

RUN yarn build && yarn install --frozen-lockfile --production && yarn cache clean && mkdir -p logs

EXPOSE 5000

CMD ["node", "--import", "./dist/src/shared/config/telemetry.js", "dist/src/server.js"]
