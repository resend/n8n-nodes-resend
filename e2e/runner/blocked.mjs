/**
 * Which blocked outbound requests fail the run. The preload blocks every
 * non-loopback host; this decides the verdict. A request attributed to the
 * Resend node (`source: 'node'`) always fails the run regardless of host;
 * n8n's own services are allowed unless `E2E_STRICT_HOSTS=1`.
 */

/**
 * Hosts n8n itself calls that may be blocked without failing the run, each
 * with the reason shown in the report. `E2E_STRICT_HOSTS=1` fails the run
 * on these too. The Resend node may only call api.resend.com, so no host it
 * calls belongs here.
 */
export const N8N_INTERNAL_HOSTS = [
  {
    // n8n's own services: telemetry, version notifications, templates,
    // the MCP server catalogue (api.n8n.io/api/mcp-servers), licenses.
    test: (host) => host === 'n8n.io' || host.endsWith('.n8n.io'),
    reason: 'n8n service (*.n8n.io)',
  },
  {
    // n8n cloud endpoints (internal user and banner services).
    test: (host) => host.endsWith('.n8n.cloud'),
    reason: 'n8n cloud service (*.n8n.cloud)',
  },
];

/** The allowlist reason for `host`, or `false` when it fails the run. */
export function allowedReason(host, { strict = false } = {}) {
  if (strict) return false;
  const name = String(host).toLowerCase().replace(/\.$/, '');
  return N8N_INTERNAL_HOSTS.find((h) => h.test(name))?.reason ?? false;
}

/**
 * Blocked requests grouped by host and source:
 * `{ host, url, source, count, allowed }`, `allowed` being the reason or
 * `false`.
 */
export function summarizeBlocked(blocked, { strict = false } = {}) {
  const groups = new Map();
  for (const b of blocked) {
    const key = `${b.host} ${b.source}`;
    const group = groups.get(key);
    if (group) {
      group.count++;
      continue;
    }
    groups.set(key, {
      host: b.host,
      url: b.url,
      source: b.source,
      count: 1,
      allowed: b.source === 'node' ? false : allowedReason(b.host, { strict }),
    });
  }
  return [...groups.values()];
}

/** How many blocked requests fail the run. */
export const failingBlocked = (summary) =>
  summary.filter((b) => !b.allowed).reduce((n, b) => n + b.count, 0);
