import { createServer } from 'node:http';
import { parseDuration } from './clock.mjs';
import { fakeError, notFound, validationError } from './errors.mjs';

/**
 * The fake over real HTTP on 127.0.0.1. Every path goes to `fake.handle`,
 * except the `/__fake/*` control endpoints, which never appear in
 * `fake.records`:
 * - `POST /__fake/clock` `{ advance: '2m' | 120000 }` or `{ set: iso }` moves
 *   the clock of the bearer key's account, then settles it (`fake.settle`).
 * - `POST /__fake/blocked` `{ host, url, source }` (no key) appends to
 *   `fake.blocked`.
 * - `POST /__fake/hello` `{ pid, argv0, script }` (no key) appends to
 *   `fake.hellos`: a process announcing that it loaded the preload.
 * - `POST /__fake/patch` `{ pid, name, applied, pollMs?, reason? }` (no
 *   key) appends to `fake.patches`: what the preload did to n8n, such as
 *   shortening its WaitTracker's poll (`name: 'waitTracker'`).
 */

const CONTROL_PREFIX = '/__fake/';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

const ok = (body) => ({ status: 200, headers: {}, body });

function clockControl(fake, req, body) {
  const auth = fake.authenticate(req.headers.authorization);
  if (auth.error) return auth.error;
  const { account } = auth.entry;
  const { clock } = account;
  try {
    if (body.advance !== undefined) {
      clock.advance(parseDuration(body.advance));
    } else if (typeof body.set === 'string') {
      clock.set(body.set);
    } else {
      return validationError('Send `advance` (duration) or `set` (ISO time)');
    }
  } catch (error) {
    return validationError(error.message);
  }
  // What the clock passed happens now, in every area, and its webhook
  // events go out (without waiting for them), whether or not a request
  // comes after.
  fake.settle(account);
  return ok({ now: clock.iso() });
}

function blockedControl(fake, body) {
  const { host, url, source } = body;
  if (typeof host !== 'string' || host === '') {
    return validationError('`host` is required');
  }
  fake.blocked.push({ host, url, source });
  return ok({ recorded: true });
}

function helloControl(fake, body) {
  const { pid, argv0, script } = body;
  if (!Number.isInteger(pid) || pid <= 0) {
    return validationError('`pid` must be a positive integer');
  }
  fake.hellos.push({
    pid,
    argv0: typeof argv0 === 'string' ? argv0 : null,
    script: typeof script === 'string' ? script : null,
  });
  return ok({ recorded: true });
}

function patchControl(fake, body) {
  const { pid, name, applied, pollMs, reason } = body;
  if (!Number.isInteger(pid) || pid <= 0) {
    return validationError('`pid` must be a positive integer');
  }
  if (typeof name !== 'string' || name === '') {
    return validationError('`name` is required');
  }
  if (typeof applied !== 'boolean') {
    return validationError('`applied` must be true or false');
  }
  if (pollMs !== undefined && !(Number.isFinite(pollMs) && pollMs > 0)) {
    return validationError('`pollMs` must be a positive number');
  }
  if (reason !== undefined && typeof reason !== 'string') {
    return validationError('`reason` must be a string');
  }
  fake.patches.push({
    pid,
    name,
    applied,
    pollMs: pollMs ?? null,
    reason: reason ?? null,
  });
  return ok({ recorded: true });
}

const CONTROL_ROUTES = new Set([
  'POST /__fake/clock',
  'POST /__fake/blocked',
  'POST /__fake/hello',
  'POST /__fake/patch',
]);

function control(fake, req, path, buffer) {
  const route = `${req.method} ${path}`;
  if (!CONTROL_ROUTES.has(route)) return notFound('Route not found');
  let body;
  try {
    body = buffer.length > 0 ? JSON.parse(buffer.toString('utf8')) : {};
  } catch {
    return validationError('Invalid JSON in the request body');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return validationError('The request body must be a JSON object');
  }
  if (path === '/__fake/clock') return clockControl(fake, req, body);
  if (path === '/__fake/hello') return helloControl(fake, body);
  if (path === '/__fake/patch') return patchControl(fake, body);
  return blockedControl(fake, body);
}

function send(res, { status, headers = {}, body }) {
  const out = { ...headers };
  const hasType = Object.keys(out).some(
    (name) => name.toLowerCase() === 'content-type',
  );
  let payload;
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    payload = body;
    if (!hasType) out['content-type'] = 'text/plain; charset=utf-8';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    if (!hasType) out['content-type'] = 'application/json; charset=utf-8';
  }
  res.writeHead(status, out);
  res.end(payload);
}

/** Serves `fake` on 127.0.0.1; `port` 0 picks a free one. */
export function listen(fake, { port = 0 } = {}) {
  const server = createServer(async (req, res) => {
    try {
      const buffer = await readBody(req);
      const path = new URL(req.url, 'http://fake.invalid').pathname;
      const response =
        path.startsWith(CONTROL_PREFIX) || path === '/__fake'
          ? control(fake, req, path, buffer)
          : await fake.handle({
              method: req.method,
              url: req.url,
              headers: req.headers,
              body: buffer.length > 0 ? buffer : undefined,
            });
      send(res, response);
    } catch (error) {
      if (res.headersSent) {
        res.destroy(error);
        return;
      }
      send(
        res,
        fakeError(
          500,
          'internal_server_error',
          `Fake server: ${error.message}`,
        ),
      );
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      const actual = server.address().port;
      resolve({
        url: `http://127.0.0.1:${actual}`,
        port: actual,
        close: () =>
          new Promise((done, fail) => {
            server.close((error) => (error ? fail(error) : done()));
            server.closeAllConnections();
          }),
      });
    });
  });
}
