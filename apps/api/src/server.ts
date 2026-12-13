import { createDatabase } from '@agent/database';
import { createApp } from './app.js';
import { readConfig } from './config.js';
import { createRedis } from './redis.js';
import { configuredEmbeddings } from './knowledge/config.js';

const config = readConfig(process.env);
const db = createDatabase(config.DATABASE_URL);
const redis = createRedis(config.REDIS_URL);
const server = createApp(config, { db, redis, embeddings: configuredEmbeddings(process.env) }).listen(config.API_PORT, config.API_HOST, () => {
  console.info(JSON.stringify({ event: 'api.listening', host: config.API_HOST, port: config.API_PORT }));
});

function shutdown() {
  server.close(() => {
    redis.disconnect();
    void db.$disconnect();
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
