/**
 * Shared parts of the Send and Wait cases (server cases: `run(t)` drives
 * n8n through a ServerTest, e2e/runner/server.mjs). A workflow starts at a
 * Webhook; Send and Wait emails a link through the fake and waits; the
 * case opens the link from the email in the fake's outbox, as a browser or
 * a link scanner would, and reads the resumed execution back. Files
 * starting with `_` are not cases.
 */
import { randomUUID } from 'node:crypto';

/** A sender on `example.com`, the domain a fake account has verified. */
export const FROM = 'n8n e2e <me@example.com>';
export const TO = 'delivered@resend.dev';
export const SUBJECT = 'Approve?';
export const MESSAGE = 'Please approve';

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The workflow's node names. */
export const START = 'Start';
export const ITEMS = 'Items';
export const SEND_AND_WAIT = 'Send and Wait';
export const AFTER = 'After';

/** The Resend node's latest version. */
const NODE_VERSION = 2.1;

/**
 * The node bug every Send and Wait email runs into: it goes out with n8n's
 * own user agent. Written only here, so filing the bug changes one line;
 * emails/send-and-wait-items.mjs imports it too.
 */
export const USER_AGENT_ISSUE =
  'pending: Send and Wait sends its email without the n8n-nodes-resend User-Agent';

/**
 * The known issue each case carries: it excuses that one failure of the
 * runner's user-agent invariant, for the case's one email; any other
 * failure still fails the case.
 */
export const KNOWN_ISSUE = {
  issue: USER_AGENT_ISSUE,
  match:
    /^1 request\(s\) without the n8n-nodes-resend user agent \(first: POST \/emails sent "n8n"\)$/,
};

/** The one email Send and Wait sends, for `expect.requests`. */
export const ONE_EMAIL = {
  method: 'POST',
  path: '/emails',
  body: {
    from: FROM,
    to: TO,
    subject: SUBJECT,
    html: new RegExp(escapeRegExp(MESSAGE)),
  },
  count: 1,
};

/** A desktop browser. */
export const BROWSER =
  'Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0';
/** Microsoft Teams' link preview, a likely link scanner. */
export const TEAMS =
  'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Teams/1.6';
/** A Cubot phone's browser: a person, though its user agent says "bot". */
export const CUBOT =
  'Mozilla/5.0 (Linux; Android 11; CUBOT P50) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

/** The page n8n answers with once it recorded the response. */
export const RECORDED = /<h1>Got it, thanks<\/h1>/;
/** The page a link opened after the execution went on shows. */
export const NO_ACTION = /<h1>No action required<\/h1>/;
/**
 * The page a likely link scanner gets instead of a recorded response: a
 * form with no action, so it posts back to the link it was opened from,
 * and one button labelled `label`.
 */
export const confirmation = (label) =>
  new RegExp(
    `<h1>Confirm your response</h1>[\\s\\S]*<form method="POST">\\s*<button type="submit">${escapeRegExp(label)}</button>\\s*</form>`,
  );

const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A workflow: a Webhook (POST at `path`), then with `splitQuery` a Split
 * Out of the request's query values `n` into one item each, then Send and
 * Wait from FROM to TO with `params` on top of the subject and message,
 * then a NoOp. `credentials` is `{ resendApi }` from `t.credential()`.
 */
export function sendAndWaitWorkflow({
  path,
  credentials,
  params = {},
  splitQuery = false,
}) {
  const nodes = [
    {
      name: START,
      type: 'n8n-nodes-base.webhook',
      typeVersion: 2,
      webhookId: randomUUID(),
      parameters: {
        httpMethod: 'POST',
        path,
        responseMode: 'onReceived',
        options: {},
      },
    },
    ...(splitQuery
      ? [
          {
            name: ITEMS,
            type: 'n8n-nodes-base.splitOut',
            typeVersion: 1,
            // Each item is `{ n: value }`.
            parameters: {
              fieldToSplitOut: 'query.n',
              options: { destinationFieldName: 'n' },
            },
          },
        ]
      : []),
    {
      name: SEND_AND_WAIT,
      type: 'n8n-nodes-resend.resend',
      typeVersion: NODE_VERSION,
      webhookId: randomUUID(),
      parameters: {
        authentication: 'apiKey',
        resource: 'email',
        operation: 'sendAndWait',
        sendFrom: FROM,
        sendTo: TO,
        subject: SUBJECT,
        message: MESSAGE,
        ...params,
      },
      credentials,
    },
    {
      name: AFTER,
      type: 'n8n-nodes-base.noOp',
      typeVersion: 1,
      parameters: {},
    },
  ];
  const connections = {};
  nodes.forEach((node, i) => {
    node.id = randomUUID();
    node.position = [i * 220, 0];
    const next = nodes[i + 1];
    if (next) {
      connections[node.name] = {
        main: [[{ node: next.name, type: 'main', index: 0 }]],
      };
    }
  });
  return { nodes, connections };
}

/**
 * Registers and activates a Send and Wait workflow (see
 * `sendAndWaitWorkflow`) at a path of the case's own. Resolves with its
 * id and path.
 */
export async function setUp(t, { params, splitQuery } = {}) {
  const path = `${t.id}-send-and-wait`;
  const credentials = { resendApi: await t.credential() };
  const workflowId = t.workflow(
    sendAndWaitWorkflow({ path, credentials, params, splitQuery }),
  );
  await t.activate();
  return { workflowId, path };
}

/** Starts the workflow: POSTs to its Webhook, with `query` if given. */
export async function start(t, path, query = '') {
  const res = await t.open(`${t.n8nUrl}/webhook/${path}${query}`, {
    method: 'POST',
  });
  t.check(
    { status: res.status, body: await res.text() },
    { status: 200, body: '{"message":"Workflow was started"}' },
    "n8n's answer to the Webhook",
  );
}

/**
 * The email Send and Wait sent, once the fake has it: the outbox is read
 * every 25 ms, for 5 s at most.
 */
export async function sentEmail(t) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const emails = t.sentEmails();
    if (emails.length > 0 || Date.now() >= deadline) {
      t.check(emails.length, 1, 'the number of emails sent');
      return emails[0];
    }
    await pause(25);
  }
}

const ENTITIES = {
  '&amp;': '&',
  '&quot;': '"',
  '&#039;': "'",
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>',
  '&#x3D;': '=',
  '&#61;': '=',
};
const decode = (text) =>
  text.replace(/&(?:amp|quot|lt|gt|#0?39|#x3D|#61);/g, (e) => ENTITIES[e]);

/**
 * The links in `html` that lead back to n8n's waiting webhook, by their
 * label: `{ Approve: url, ... }`.
 */
function resumeLinks(t, html) {
  const links = {};
  for (const [, href, label] of html.matchAll(
    /<a\s[^>]*?href="([^"]*)"[^>]*>([^<]*)<\/a>/g,
  )) {
    const url = decode(href);
    if (url.startsWith(`${t.n8nUrl}/webhook-waiting/`)) {
      links[decode(label.trim())] = url;
    }
  }
  return links;
}

/**
 * Checks the email's buttons that lead back to n8n: exactly the labels
 * `expected` names, each a signed link to the waiting execution with the
 * `approved` value given. Returns the links by label.
 */
export function expectButtons(t, email, expected) {
  const links = resumeLinks(t, email.html ?? '');
  t.check(
    Object.keys(links).sort(),
    Object.keys(expected).sort(),
    "the email's buttons",
  );
  const base = escapeRegExp(`${t.n8nUrl}/webhook-waiting/`);
  t.check(
    links,
    Object.fromEntries(
      Object.entries(expected).map(([label, approved]) => [
        label,
        new RegExp(
          `^${base}\\d+/[0-9a-f-]{36}\\?approved=${approved}&signature=[0-9a-f]{64}$`,
        ),
      ]),
    ),
    "the email's links",
  );
  return links;
}

/** Checks that `res` is the HTML page `page` (a RegExp), with `status`. */
export async function expectPage(t, res, page, what, status = 200) {
  t.check(
    {
      status: res.status,
      type: res.headers.get('content-type'),
      body: await res.text(),
    },
    { status, type: /^text\/html/, body: page },
    what,
  );
}

/** The statuses of the workflow's executions so far. */
export const statuses = async (t, workflowId) =>
  (await t.executions(workflowId)).map((execution) => execution.status);

/**
 * Waits until the workflow's one execution is `waiting` (Send and Wait
 * put it to wait after its email): polls every 50 ms, for 5 s at most.
 * Only for a wait without a time limit, which lasts until a response; a
 * limit would end it, and a slow machine could look too late.
 */
export async function expectWaiting(t, workflowId) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const now = await statuses(t, workflowId);
    if (now.length === 1 && now[0] === 'waiting') return;
    if (Date.now() >= deadline) {
      t.check(now, ['waiting'], 'the executions, 5 s after the start');
      return;
    }
    await pause(50);
  }
}

/**
 * Checks that the workflow's one execution still waits: the request just
 * made recorded nothing. A response that records afterwards, instead of
 * finding nothing to do, confirms it.
 */
export async function expectStillWaiting(t, workflowId, what) {
  t.check(await statuses(t, workflowId), ['waiting'], `the executions ${what}`);
}

/**
 * Waits for the workflow's execution to finish, resumed, and checks that
 * Send and Wait and the node after it output one item, `{ data }`, `data`
 * being the response plus its `respondedAt`. It must be the one execution
 * there is. Resolves with it.
 */
export async function expectResumed(t, workflowId, data) {
  const execution = await t.waitForExecution(workflowId);
  const items = [{ data: { ...data, respondedAt: ISO_TIME } }];
  t.check(
    execution,
    {
      status: 'success',
      steps: { [SEND_AND_WAIT]: { items }, [AFTER]: { items } },
    },
    'the resumed execution',
  );
  t.check(
    await t.executions(workflowId),
    [{ id: execution.id, status: 'success' }],
    'the executions',
  );
  return execution;
}

/** Where a browser posts the form in `html`, served from `pageUrl`. */
export function formTarget(html, pageUrl) {
  const action = /<form\b[^>]*\saction="([^"]*)"/i.exec(html)?.[1];
  return action === undefined ? pageUrl : new URL(decode(action), pageUrl).href;
}
