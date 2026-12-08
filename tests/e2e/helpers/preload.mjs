/**
 * Running a script under `e2e/preload.mjs` on the Node n8n runs on, for the
 * tests of the preload and of what it patches.
 */
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

export const PRELOAD = resolve(import.meta.dirname, '../../../e2e/preload.mjs');

/** `E2E_PRELOAD_NODE` runs the children on another Node (n8n's Node 24). */
export const NODE = process.env.E2E_PRELOAD_NODE || process.execPath;

/**
 * Runs `NODE args` in a neutral folder (`-e` frames are named after the
 * cwd) and resolves to `{ code, stdout, stderr }` once it has closed.
 */
export function runNode(args, env = process.env) {
  return new Promise((done, fail) => {
    const child = spawn(NODE, args, { env, cwd: tmpdir() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => {
      stdout += c;
    });
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
  });
}
