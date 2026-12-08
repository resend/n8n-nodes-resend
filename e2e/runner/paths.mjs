import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Where the repository and the e2e files the runner and scripts use live. */

export const ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
);
/** The preload every n8n process runs first. */
export const PRELOAD = join(ROOT, 'e2e', 'preload.mjs');
/** One folder per run: its report, n8n's data and logs. */
export const RUNS_DIR = join(ROOT, 'e2e', '.runs');
