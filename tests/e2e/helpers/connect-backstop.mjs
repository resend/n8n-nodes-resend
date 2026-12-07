import net from 'node:net';

/**
 * Test backstop, imported with `--import` before the preload so the preload's
 * transport guard wraps it. Every connect that gets past the guard lands here:
 * unix sockets and loopback go on, anything else is recorded in
 * `globalThis.__leaks` and refused, so a broken guard can't reach a network.
 */
globalThis.__leaks = [];
const connect = net.Socket.prototype.connect;
const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i;

net.Socket.prototype.connect = function backstop(...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  const options =
    first !== null && typeof first === 'object'
      ? first
      : { port: first, host: args[1] };
  if (options.path) return connect.apply(this, args);
  const host = String(options.host || 'localhost');
  if (LOOPBACK.test(host)) {
    // A custom `lookup` may resolve a loopback name elsewhere.
    this.on('lookup', (error, address) => {
      if (error || this.destroyed || LOOPBACK.test(String(address))) return;
      globalThis.__leaks.push(`${host}->${address}:${options.port}`);
      this.destroy(new Error('BACKSTOP_REFUSED'));
    });
    return connect.apply(this, args);
  }
  globalThis.__leaks.push(`${host}:${options.port}`);
  process.nextTick(() => this.destroy(new Error('BACKSTOP_REFUSED')));
  return this;
};
