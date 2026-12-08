import { availableParallelism } from 'node:os';

/** The command line as `{ only?, rerunFailed, json, keep, skipBuild, concurrency }`. */
export function parseArgs(argv) {
  const opts = {
    only: undefined,
    rerunFailed: false,
    json: false,
    keep: false,
    skipBuild: false,
    concurrency: availableParallelism(),
  };
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) {
      throw new Error(`${name} needs a value`);
    }
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--only':
        opts.only = value(i++, arg)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        if (opts.only.length === 0) {
          throw new Error('--only needs at least one filter');
        }
        break;
      case '--rerun-failed':
        opts.rerunFailed = true;
        break;
      case '--json':
        opts.json = true;
        break;
      case '--keep':
        opts.keep = true;
        break;
      case '--skip-build':
        opts.skipBuild = true;
        break;
      case '--concurrency': {
        const n = Number(value(i++, arg));
        if (!Number.isInteger(n) || n < 1) {
          throw new Error('--concurrency must be a positive integer');
        }
        opts.concurrency = n;
        break;
      }
      default:
        throw new Error(`unknown option ${arg}`);
    }
  }
  return opts;
}
