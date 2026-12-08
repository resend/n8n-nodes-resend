import dns from 'node:dns';

/**
 * Test backstop, imported with `--import` before the preload. It sits below
 * every JavaScript layer: each TCP connect to a non-loopback address and
 * each DNS lookup of a non-loopback name is recorded in `globalThis.__leaks`
 * and refused, so a broken preload can't reach a network and the test sees
 * what got through.
 */
globalThis.__leaks = [];
const isLoopback = (value) => {
  const host = String(value).toLowerCase().replace(/\.$/, '');
  return host === 'localhost' || host === '::1' || /^127\./.test(host);
};

const { TCP } = process.binding('tcp_wrap');
for (const method of ['connect', 'connect6']) {
  const connect = TCP.prototype[method];
  TCP.prototype[method] = function backstop(req, address, port, ...rest) {
    if (isLoopback(address)) {
      return connect.call(this, req, address, port, ...rest);
    }
    globalThis.__leaks.push(`tcp ${address}:${port}`);
    return -111; // ECONNREFUSED
  };
}

const lookup = dns.lookup;
dns.lookup = function backstop(...args) {
  const [host, options, callback] = args;
  const cb = typeof options === 'function' ? options : callback;
  if (isLoopback(host)) return lookup.apply(this, args);
  globalThis.__leaks.push(`dns ${host}`);
  const error = Object.assign(new Error(`backstop refused ${host}`), {
    code: 'ENOTFOUND',
  });
  process.nextTick(cb, error);
};
