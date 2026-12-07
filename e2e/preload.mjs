import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { Duplex } from 'node:stream';
import { fileURLToPath, urlToHttpOptions } from 'node:url';

/**
 * Loaded into n8n with `node --import <abs>/e2e/preload.mjs`. Two layers:
 *
 * 1. `http.request`, `http.get`, `https.request`, `https.get`,
 *    `http.ClientRequest` and `globalThis.fetch` are patched so that:
 *    - `api.resend.com` goes to the fake at `E2E_FAKE_URL` over plain http,
 *      with method, path, query, headers and body unchanged and any `agent`
 *      and TLS options dropped;
 *    - loopback hosts (`localhost`, `127.0.0.0/8`, `::1`) pass through;
 *    - every other host gets an `E2E blocked request to <host>` error (code
 *      `E2E_BLOCKED`) before any socket opens, and is reported to the fake at
 *      `POST /__fake/blocked`.
 * 2. A transport guard on `net.Socket.prototype.connect`, which `net`, `tls`,
 *    `http2`, undici (`fetch`, `WebSocket`, `EventSource`) and every agent go
 *    through: only unix sockets and loopback hosts and addresses connect.
 *    Anything else is destroyed with the same error and reported.
 *
 * Without a loopback `E2E_FAKE_URL` it fails closed: api.resend.com is
 * blocked too. Requests the preload itself makes use a no-proxy agent, so
 * Node's env proxy (`NODE_USE_ENV_PROXY`) can't carry them off the machine.
 */

const RESEND_HOST = 'api.resend.com';
const SELF = fileURLToPath(import.meta.url);
/**
 * A stack frame inside a `n8n-nodes-resend` directory. A whole path segment,
 * so n8n's cache at `n8n-nodes-resend-e2e/` does not count.
 */
const NODE_FRAME = /[\\/]n8n-nodes-resend[\\/]/;
const ABSOLUTE_URL = /^[a-z][a-z0-9+.-]*:\/\//i;

const original = {
  httpRequest: http.request,
  httpsRequest: https.request,
  ClientRequest: http.ClientRequest,
  fetch: globalThis.fetch,
  connect: net.Socket.prototype.connect,
};

/** Agents without Node's env proxy, for every request that passes. */
const directAgents = {
  'http:': new http.Agent({ keepAlive: true }),
  'https:': new https.Agent({ keepAlive: true }),
};

/** Lowercase host without brackets, `:port` or trailing dot. */
function normalizeHost(host) {
  let value = String(host).trim().toLowerCase();
  if (value.startsWith('[')) {
    value = value.slice(1, value.indexOf(']'));
  } else if (value.split(':').length === 2) {
    value = value.split(':')[0];
  }
  return value.replace(/\.$/, '');
}

/** `localhost`, `127.0.0.0/8` or `::1` (normalized). */
function isLoopback(host) {
  return (
    host === 'localhost' ||
    host === '::1' ||
    (net.isIPv4(host) && host.startsWith('127.'))
  );
}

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

function warnAboutEnvProxy() {
  const flag = '--use-env-proxy';
  const on =
    Boolean(process.env.NODE_USE_ENV_PROXY) ||
    process.execArgv.includes(flag) ||
    (process.env.NODE_OPTIONS ?? '').split(/\s+/).includes(flag);
  if (!on) return;
  process.stderr.write(
    "[e2e preload] warning: Node's env proxy is on (NODE_USE_ENV_PROXY or " +
      '--use-env-proxy). http(s) requests bypass it here, but fetch and ' +
      'WebSocket through a non-loopback proxy are blocked. Unset it for ' +
      'e2e runs.\n',
  );
}

warnAboutEnvProxy();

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

/**
 * Fire-and-forget record of a blocked request. It goes to the loopback fake
 * through the original `http.request` and a no-proxy agent, so neither the
 * patches nor the guard block or recurse on it.
 */
function report(host, url, source) {
  process.stderr.write(`[e2e preload] blocked ${source} request to ${url}\n`);
  if (!FAKE) return;
  try {
    const body = JSON.stringify({ host, url, source });
    const req = original.httpRequest(
      new URL('/__fake/blocked', FAKE),
      {
        method: 'POST',
        agent: directAgents['http:'],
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

/**
 * Where a request goes. `host` is the host the socket would connect to;
 * an absolute-form `path` (forward proxy) names the real target. A request
 * passes only when both are loopback.
 */
function classify(host, path) {
  if (typeof path === 'string' && ABSOLUTE_URL.test(path)) {
    let target;
    try {
      target = new URL(path);
    } catch {
      return { action: 'block', host };
    }
    const targetHost = normalizeHost(target.hostname);
    const targetPath = `${target.pathname}${target.search}`;
    if (targetHost === RESEND_HOST && FAKE) {
      return { action: 'redirect', path: targetPath };
    }
    if (!isLoopback(host)) return { action: 'block', host };
    if (!isLoopback(targetHost)) return { action: 'block', host: targetHost };
    return { action: 'pass' };
  }
  if (isLoopback(host)) return { action: 'pass' };
  if (host === RESEND_HOST && FAKE) return { action: 'redirect' };
  return { action: 'block', host };
}

/** Node's test for a URL argument (`isURL` in `internal/url`). */
const isUrlLike = (value) =>
  Boolean(
    value?.href &&
      value.protocol &&
      value.auth === undefined &&
      value.path === undefined,
  );

/**
 * Node's `request(url?, options?, cb?)` arguments as one plain options
 * object, merged the way `ClientRequest` merges them. A URL-like argument is
 * read through its `href` only. Throws on input Node would reject.
 */
function parseArgs(args, defaultProtocol) {
  let index = 0;
  let fromUrl = {};
  let href;
  const first = args[0];
  if (typeof first === 'string' || isUrlLike(first)) {
    const url = new URL(typeof first === 'string' ? first : String(first.href));
    href = url.href;
    fromUrl = urlToHttpOptions(url);
    index = 1;
  }
  let options = {};
  if (args[index] && typeof args[index] === 'object') {
    options = args[index];
    index += 1;
  }
  const callback = typeof args[index] === 'function' ? args[index] : undefined;
  const merged = Object.assign(fromUrl, options);
  // Same precedence as Node: an empty or missing hostname falls back.
  const host = normalizeHost(merged.hostname || merged.host || 'localhost');
  const protocol = merged.protocol || defaultProtocol;
  const path = merged.path || '/';
  const port = merged.port ? `:${merged.port}` : '';
  const shownHost = host.includes(':') ? `[${host}]` : host;
  return {
    merged,
    callback,
    host,
    path,
    protocol,
    url: href ?? `${protocol}//${shownHost}${port}${path}`,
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
    agent: directAgents['http:'],
    headers: fakeHeaders(parsed.merged.headers),
  };
  for (const name of KEPT_OPTIONS) {
    if (parsed.merged[name] !== undefined) options[name] = parsed.merged[name];
  }
  return original.httpRequest(options, callback);
}

/**
 * The parsed options for a loopback request, with a no-proxy agent unless
 * the caller brought its own agent or connection.
 */
function passOptions(parsed) {
  const options = { ...parsed.merged };
  if (options.agent == null && options.createConnection === undefined) {
    const agent = directAgents[parsed.protocol];
    if (agent) options.agent = agent;
  }
  return options;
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
    req = new original.ClientRequest(options, callback);
  } catch {
    req = new original.ClientRequest({ ...options, method: 'GET' }, callback);
  }
  process.nextTick(() => req.destroy(blockedError(host)));
  return req;
}

/**
 * Classifies one call and sends it on. `pass(options, callback)` makes the
 * loopback request. Parse errors are thrown: nothing unclassified passes.
 */
function route(args, defaultProtocol, pass) {
  const parsed = parseArgs(args, defaultProtocol);
  // Only a truthy socketPath makes Node use a unix socket.
  const decision = parsed.merged.socketPath
    ? { action: 'pass' }
    : classify(parsed.host, parsed.path);
  if (decision.action === 'pass') {
    return pass(passOptions(parsed), parsed.callback);
  }
  if (decision.action === 'redirect') {
    return redirect(parsed, decision.path ?? parsed.path, parsed.callback);
  }
  return block(parsed, decision.host, parsed.callback);
}

function patchedRequest(originalRequest, defaultProtocol) {
  return function request(...args) {
    return route(args, defaultProtocol, (options, callback) =>
      originalRequest.call(this, options, callback),
    );
  };
}

function patchedGet(request) {
  return function get(...args) {
    const req = request.apply(this, args);
    req.end();
    return req;
  };
}

/** `new http.ClientRequest(...)` goes through the same classification. */
function ClientRequest(...args) {
  return route(
    args,
    'http:',
    (options, callback) => new original.ClientRequest(options, callback),
  );
}
ClientRequest.prototype = original.ClientRequest.prototype;
Object.setPrototypeOf(ClientRequest, original.ClientRequest);

function patchedFetch(input, init) {
  let url;
  try {
    url = new URL(input instanceof Request ? input.url : String(input));
  } catch (error) {
    return Promise.reject(error);
  }
  const host = normalizeHost(url.hostname);
  const isRequest = input instanceof Request;
  if (isLoopback(host)) {
    return original.fetch(isRequest ? input : url.href, init);
  }
  if (host === RESEND_HOST && FAKE) {
    const target = new URL(`${url.pathname}${url.search}`, FAKE);
    if (!isRequest) return original.fetch(target, init);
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

/** `{ path?, host?, port? }` from `Socket#connect`'s argument forms. */
function connectTarget(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first !== null && typeof first === 'object') {
    return { path: first.path, host: first.host, port: first.port };
  }
  if (typeof first === 'string' && !/^\d+$/.test(first.trim())) {
    return { path: first };
  }
  return {
    port: first,
    host: typeof args[1] === 'string' ? args[1] : undefined,
  };
}

const GUARDED = Symbol('e2eLookupGuard');

/** Destroys the socket if DNS resolves a loopback name elsewhere. */
function guardLookup(socket) {
  if (socket[GUARDED]) return;
  socket[GUARDED] = true;
  socket.on('lookup', (error, address, _family, host) => {
    if (error || address === undefined) return;
    const ip = normalizeHost(address);
    if (isLoopback(ip)) return;
    report(ip, `tcp://${host}`, detectSource());
    socket.destroy(blockedError(ip));
  });
}

/** The transport guard: see the module comment. */
function connect(...args) {
  const target = connectTarget(args);
  if (target.path) return original.connect.apply(this, args);
  const host = normalizeHost(target.host || 'localhost');
  if (isLoopback(host)) {
    guardLookup(this);
    return original.connect.apply(this, args);
  }
  const shown = host.includes(':') ? `[${host}]` : host;
  report(host, `tcp://${shown}:${target.port}`, detectSource());
  // Queue writes like a connecting socket until the error lands.
  this.connecting = true;
  process.nextTick(() => this.destroy(blockedError(host)));
  return this;
}

net.Socket.prototype.connect = connect;
http.request = patchedRequest(original.httpRequest, 'http:');
https.request = patchedRequest(original.httpsRequest, 'https:');
http.get = patchedGet(http.request);
https.get = patchedGet(https.request);
http.ClientRequest = ClientRequest;
if (typeof original.fetch === 'function') globalThis.fetch = patchedFetch;
syncBuiltinESMExports();
