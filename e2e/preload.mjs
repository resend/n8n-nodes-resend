import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';

/**
 * Loaded into n8n with `node --import <abs>/e2e/preload.mjs`. It patches
 * `http.request`, `http.get`, `https.request`, `https.get` and
 * `globalThis.fetch` so that:
 * - `api.resend.com` goes to the fake at `E2E_FAKE_URL` over plain http, with
 *   method, path, query, headers and body unchanged and any `agent` dropped;
 * - `localhost`, `127.0.0.1` and `::1` pass through;
 * - every other host gets an `E2E blocked request to <host>` error (code
 *   `E2E_BLOCKED`) before any socket opens, and is reported to the fake at
 *   `POST /__fake/blocked`.
 * Without a loopback `E2E_FAKE_URL` it fails closed: api.resend.com is
 * blocked too.
 */

const RESEND_HOST = 'api.resend.com';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);
const SELF = fileURLToPath(import.meta.url);
/**
 * A stack frame inside a `n8n-nodes-resend` directory. A whole path segment,
 * so n8n's cache at `n8n-nodes-resend-e2e/` does not count.
 */
const NODE_FRAME = /[\\/]n8n-nodes-resend[\\/]/;

const original = {
  httpRequest: http.request,
  httpsRequest: https.request,
  fetch: globalThis.fetch,
};

/** `[a-z.]` host without brackets, port or trailing dot. */
function normalizeHost(host) {
  let value = String(host).trim().toLowerCase();
  if (value.startsWith('[')) {
    value = value.slice(1, value.indexOf(']'));
  } else if (value.split(':').length === 2) {
    value = value.split(':')[0];
  }
  return value.replace(/\.$/, '');
}

const isLoopback = (host) => LOOPBACK.has(host);

function readFakeUrl() {
  const raw = process.env.E2E_FAKE_URL;
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol === 'http:' && isLoopback(normalizeHost(url.hostname))) {
      return url;
    }
  } catch {}
  process.stderr.write(
    `[e2e preload] ignoring E2E_FAKE_URL ${raw}: not http on loopback\n`,
  );
  return undefined;
}

const FAKE = readFakeUrl();

/** `'node'` when n8n-nodes-resend code is on the stack, else `'n8n'`. */
function detectSource() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = Number.POSITIVE_INFINITY;
  const stack = new Error().stack ?? '';
  Error.stackTraceLimit = limit;
  const fromNode = stack
    .split('\n')
    .some((line) => NODE_FRAME.test(line) && !line.includes(SELF));
  return fromNode ? 'node' : 'n8n';
}

/** Fire-and-forget record of a blocked request, sent around the patches. */
function report(host, url, source) {
  process.stderr.write(`[e2e preload] blocked ${source} request to ${url}\n`);
  if (!FAKE) return;
  try {
    const body = JSON.stringify({ host, url, source });
    const req = original.httpRequest(
      new URL('/__fake/blocked', FAKE),
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => res.resume(),
    );
    req.on('error', () => {});
    req.end(body);
  } catch {}
}

function blockedError(host) {
  const error = new Error(`E2E blocked request to ${host}`);
  error.code = 'E2E_BLOCKED';
  return error;
}

/** Decides where a request for `host` (and `path`, if absolute) goes. */
function classify(host, path) {
  if (typeof path === 'string' && /^https?:\/\//i.test(path)) {
    // Absolute-form request target (forward proxy): the real target is here.
    try {
      const target = new URL(path);
      return {
        ...classify(target.hostname),
        path: `${target.pathname}${target.search}`,
      };
    } catch {
      return { action: 'block', host };
    }
  }
  if (isLoopback(host)) return { action: 'pass' };
  if (host === RESEND_HOST && FAKE) return { action: 'redirect' };
  return { action: 'block', host };
}

/** Node's `request(url?, options?, cb?)` arguments as one options object. */
function parseArgs(args, defaultProtocol) {
  let index = 0;
  let fromUrl = {};
  let href;
  if (typeof args[0] === 'string' || args[0] instanceof URL) {
    const url = new URL(args[0]);
    href = url.href;
    fromUrl = {
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
    };
    index = 1;
  }
  let options = {};
  if (args[index] && typeof args[index] === 'object') {
    options = args[index];
    index += 1;
  }
  const callback = typeof args[index] === 'function' ? args[index] : undefined;
  const merged = { ...fromUrl, ...options };
  // Same precedence as Node: an empty or missing hostname falls back.
  const rawHost = merged.hostname || merged.host || 'localhost';
  const host = normalizeHost(rawHost);
  const protocol = merged.protocol ?? defaultProtocol;
  const path = merged.path || '/';
  const port = merged.port ? `:${merged.port}` : '';
  const shownHost = host.includes(':') ? `[${host}]` : host;
  return {
    merged,
    callback,
    host,
    path,
    url: href ?? `${protocol}//${shownHost}${port}${path}`,
    socketPath: merged.socketPath,
  };
}

/** Headers for the fake: everything kept except `host`, which is the fake's. */
function fakeHeaders(headers) {
  if (Array.isArray(headers)) {
    const out = [];
    for (let i = 0; i < headers.length; i += 2) {
      if (String(headers[i]).toLowerCase() !== 'host') {
        out.push(headers[i], headers[i + 1]);
      }
    }
    out.push('host', FAKE.host);
    return out;
  }
  const out = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() !== 'host') out[name] = value;
  }
  out.host = FAKE.host;
  return out;
}

/** Options that survive the redirect; agent and TLS options are dropped. */
const KEPT_OPTIONS = [
  'method',
  'auth',
  'timeout',
  'signal',
  'maxHeaderSize',
  'insecureHTTPParser',
  'joinDuplicateHeaders',
  'uniqueHeaders',
];

function redirect(parsed, path, callback) {
  const options = {
    protocol: 'http:',
    hostname: FAKE.hostname.replace(/^\[|\]$/g, ''),
    port: FAKE.port,
    path,
    headers: fakeHeaders(parsed.merged.headers),
  };
  for (const name of KEPT_OPTIONS) {
    if (parsed.merged[name] !== undefined) options[name] = parsed.merged[name];
  }
  return original.httpRequest(options, callback);
}

/** A socket that goes nowhere: writes are swallowed, nothing is read. */
class NullSocket extends Duplex {
  _read() {}
  _write(_chunk, _encoding, callback) {
    callback();
  }
  setTimeout() {
    return this;
  }
  setNoDelay() {
    return this;
  }
  setKeepAlive() {
    return this;
  }
  ref() {
    return this;
  }
  unref() {
    return this;
  }
}

/**
 * A real `ClientRequest` on a `NullSocket` that errors on the next tick, so
 * the caller can attach its listeners first. No connection is ever made.
 */
function block(parsed, host, callback) {
  report(host, parsed.url, detectSource());
  const method =
    typeof parsed.merged.method === 'string' ? parsed.merged.method : 'GET';
  const options = {
    host: '127.0.0.1',
    method,
    path: '/',
    createConnection: () => new NullSocket(),
  };
  let req;
  try {
    req = new http.ClientRequest(options, callback);
  } catch {
    req = new http.ClientRequest({ ...options, method: 'GET' }, callback);
  }
  process.nextTick(() => req.destroy(blockedError(host)));
  return req;
}

function patchedRequest(originalRequest, defaultProtocol) {
  return function request(...args) {
    let parsed;
    try {
      parsed = parseArgs(args, defaultProtocol);
    } catch {
      // Unparseable input: Node's own request throws on it synchronously.
      return originalRequest.apply(this, args);
    }
    if (parsed.socketPath !== undefined && !/^https?:\/\//i.test(parsed.path)) {
      return originalRequest.apply(this, args);
    }
    const decision = classify(parsed.host, parsed.path);
    if (decision.action === 'pass') return originalRequest.apply(this, args);
    if (decision.action === 'redirect') {
      return redirect(parsed, decision.path ?? parsed.path, parsed.callback);
    }
    return block(parsed, decision.host, parsed.callback);
  };
}

function patchedGet(request) {
  return function get(...args) {
    const req = request.apply(this, args);
    req.end();
    return req;
  };
}

function patchedFetch(input, init) {
  let url;
  try {
    url = new URL(input instanceof Request ? input.url : String(input));
  } catch {
    return original.fetch(input, init);
  }
  const host = normalizeHost(url.hostname);
  if (isLoopback(host)) return original.fetch(input, init);
  if (host === RESEND_HOST && FAKE) {
    const target = new URL(`${url.pathname}${url.search}`, FAKE);
    if (!(input instanceof Request)) return original.fetch(target, init);
    const copy = {
      method: input.method,
      headers: input.headers,
      body: input.body,
      signal: input.signal,
      redirect: input.redirect,
    };
    if (input.body) copy.duplex = 'half';
    return original.fetch(new Request(target, copy), init);
  }
  report(host, url.href, detectSource());
  return Promise.reject(blockedError(host));
}

http.request = patchedRequest(original.httpRequest, 'http:');
https.request = patchedRequest(original.httpsRequest, 'https:');
http.get = patchedGet(http.request);
https.get = patchedGet(https.request);
if (typeof original.fetch === 'function') globalThis.fetch = patchedFetch;
syncBuiltinESMExports();
