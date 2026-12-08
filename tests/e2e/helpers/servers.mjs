/**
 * Local HTTP servers for the e2e unit tests, standing in for a webhook
 * endpoint or for n8n, and the Resend Trigger's verdict on what they
 * received. Register `afterEach(closeServers)` in a test file that uses
 * `receiver`.
 */
import http from 'node:http';
import { ResendTrigger } from '../../../nodes/Resend/ResendTrigger.node';
import { createWebhookMock } from '../../helpers/context';

const servers = [];

/** Closes every server `receiver` started. */
export async function closeServers() {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise((resolve) => {
          server.closeAllConnections?.();
          server.close(resolve);
        }),
    ),
  );
}

/**
 * A server on 127.0.0.1 that records each request as `{ method, url,
 * headers, body }` and answers `respond(request, n)` (n counts from 1;
 * may be async) → `[status, body, headers?]`, 200 `{"ok":true}` as JSON by
 * default. Returns `{ received, port, url, base }`: `url` is its `/hook`
 * on 127.0.0.1, `base` is `http://localhost:<port>`, as n8n's URLs are.
 */
export async function receiver(respond = () => [200, '{"ok":true}']) {
  const received = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const request = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      };
      received.push(request);
      const [status, body, headers = {}] = await respond(
        request,
        received.length,
      );
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address();
  return {
    received,
    port,
    url: `http://127.0.0.1:${port}/hook`,
    base: `http://localhost:${port}`,
  };
}

/**
 * What the node's Resend Trigger does with a received `request`: its own
 * `webhook()`, set up automatically and listening for `events`, with
 * `secret` as the signing secret it stored. Returns `{ status, started }`:
 * the status it answered itself (undefined when it lets n8n answer) and
 * the workflow data it starts (undefined when it starts none).
 */
export async function triggerVerdict(request, secret, events = ['email.sent']) {
  const { context, response } = createWebhookMock({
    parameters: { webhookSetup: 'automatic', events },
    bodyData: JSON.parse(request.body),
    headers: request.headers,
    request: { method: 'POST', rawBody: request.body },
    staticData: { webhookSigningSecret: secret },
  });
  const result = await new ResendTrigger().webhook.call(context);
  return { status: response.statusCode, started: result.workflowData };
}
