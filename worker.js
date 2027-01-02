import { Worker, NativeConnection } from '@temporalio/worker';
import * as activities from './activities.js';
import { fileURLToPath } from 'url';
import path from 'path';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const temporalAddress = process.env.TEMPORAL_ADDRESS || 'localhost:7233';

async function run() {
  const connection = await NativeConnection.connect({ address: temporalAddress });

  const worker = await Worker.create({
    connection,
    workflowsPath: path.join(__dirname, 'workflows.js'),
    activities,
    taskQueue: 'uptime-kuma-sre-queue',
    maxConcurrentActivityTaskExecutions: 2,
  });

  console.log(`Temporal SRE Worker active on queue: uptime-kuma-sre-queue (${temporalAddress})`);
  await worker.run();
}

run().catch((err) => {
  console.error('[WORKER FATAL]', err);
  process.exit(1);
});

// Graceful shutdown
const shutdown = async (signal) => {
  console.log(`[worker] Received ${signal}, shutting down gracefully...`);
  try {
    if (typeof worker !== 'undefined' && worker?.shutdown) {
      await worker.shutdown();
    }
  } finally {
    process.exit(0);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
