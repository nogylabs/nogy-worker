import 'dotenv/config';
import { resolveModes } from './runtime/mode-registry.js';
import { runWorker } from './runtime/worker-host.js';

try {
  const modes = resolveModes(process.env.WORKER_MODE);
  await runWorker(modes);
} catch (error) {
  console.error('[nogira-worker]', error instanceof Error ? error.message : error);
  process.exit(1);
}
