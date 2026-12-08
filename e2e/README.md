# End-to-end tests

`pnpm test:e2e` runs the node the way users run it. The built package is installed as a community node in a real, local n8n, n8n runs one workflow per test case, and every request the node makes goes to a fake Resend API on 127.0.0.1. The suite never contacts Resend: it needs no Resend account and no API key, and after the first run downloads n8n once from npm into the cache it needs no network.

The unit tests in `tests/` check what the node sends. These tests check that n8n loads and runs the node, and that its requests and outputs are right against an API that answers the way Resend's does.

This guide is meant to be enough to add a case without reading the runner's code. Section 4 has the whole case format, with an example for every feature.

1. [What it is](#1-what-it-is)
2. [Running it](#2-running-it)
3. [Reading the report](#3-reading-the-report)
4. [Writing a case](#4-writing-a-case)
5. [Adding fake behavior](#5-adding-fake-behavior)
6. [Coverage and the maps](#6-coverage-and-the-maps)
7. [Chaos mode](#7-chaos-mode)
8. [Keeping the spec current](#8-keeping-the-spec-current)

## 1. What it is

### How a run works

1. The runner, `e2e/run.mjs`, builds the node into `dist/` with tsdown (`--skip-build` skips this).
2. It loads the case files in `e2e/cases/` and checks them. A file with a mistake in it, such as an unknown key, becomes a `case-error` and doesn't run.
3. It starts the fake Resend API on 127.0.0.1. The fake is built from Resend's OpenAPI spec: `e2e/spec/resend.json`, a pinned copy, plus the corrections in `e2e/spec/overlay.json`. It checks every request and every answer against that spec.
4. It starts n8n 2.50.8 on Node 24 with a new user folder, the built package installed as a community node, and the network guard `e2e/preload.mjs` loaded.
5. For each case it makes a fake Resend account, filled from the case's `setup`, and gives each step its own API key (its own OAuth2 token in an `oAuth2` case). That is how the fake knows which step sent a request.
6. It creates the credentials and each case's workflow through n8n's REST API (a call n8n doesn't answer within 30 s fails), then runs the workflows through a dispatcher webhook (`POST /webhook/e2e-run`), `--concurrency` at a time.
7. It reads each execution back from n8n's SQLite database. It checks the execution, and the requests the fake recorded for the case's account, against the case's `expect`.
8. It writes `report.md` and `report.json` to `e2e/.runs/<run id>/` and stops n8n.

### Where things are

| Path | What |
| --- | --- |
| `e2e/run.mjs` | The runner and its options. |
| `e2e/cases/<area>/*.mjs` | The cases, one per file. Files and folders whose names start with `_` or `.` are helpers, not cases. |
| `e2e/cases/_helpers.mjs` | Helpers for any case: `rl`, `ref`, `textFile`, the matchers, `MISSING_ID`, `PIXEL`, `CASE_CALL_STEP`, `E2E_OAUTH_CLIENT_ID` and `escapeRegex` (text escaped for `new RegExp`, to match it as is). |
| `e2e/cases/<area>/_common.mjs` | Helpers for one area's cases, such as `transport/_common.mjs` (`listTopics`, `createTopic`, `resendError`) and `trigger/_common.mjs` (`triggerWorkflow`, `expectCall`). |
| `e2e/runner/` | Loading and checking case files (`cases.mjs`), building workflows (`workflow.mjs`), the checks (`expect.mjs`), server cases (`server.mjs`), reports, coverage and chaos. |
| `e2e/fake/` | The fake API: the request pipeline and generic handlers (`engine.mjs`), faults, rate limit and idempotency (`hooks.mjs`), the `Setup` reference (`store.mjs`), Resend's behavior per area (`overrides/<area>.mjs`). |
| `e2e/spec/` | The pinned spec (`resend.json`), where it came from (`source.json`), the corrections (`overlay.json`), the loader (`load.mjs`). |
| `e2e/preload.mjs` | The network guard loaded into n8n. |
| `tests/e2e/` | Unit tests of the runner and the fake. `pnpm test` runs them. |
| `e2e/.runs/` | Run output. Git ignores it. |

### The guarantee: it never contacts Resend

The suite never contacts Resend. On the first run, when `E2E_N8N_DIR` has no n8n yet, the runner installs `n8n@2.50.8` once from the npm registry into the cache (section 2); after that, a run makes no request off the machine:

- **n8n can't reach the network.** The preload `e2e/preload.mjs` is loaded into n8n (through `NODE_OPTIONS`) and into its task runner, which runs Code nodes (through a `node` shim first on `PATH`). It patches `http`, `https` and `fetch`. Requests to `api.resend.com` go to the fake over plain HTTP. Requests to loopback (`localhost`, 127.0.0.0/8, `::1`) pass. A request to any other host fails with an `E2E_BLOCKED` error before a socket opens. Below that, a guard on `net.Socket.prototype.connect` stops every other connection (`net`, `tls`, `http2`, undici) the same way. Without a loopback fake URL it fails closed, and `api.resend.com` is blocked too.
- **No case runs without the guard.** Each n8n process that loads the preload tells the fake so. Once n8n is up, the runner waits at most 2 s for n8n's own process to have done that; without it, no case runs. Cases with `input` steps (they use Code nodes) also wait for the task runner, at most 15 s; after that they are case errors and don't run.
- **Every blocked request is reported, and unexpected hosts fail the run.** The preload reports each blocked request to the fake, and report.md lists them under "Blocked outbound requests". Blocked requests to n8n's own services (`n8n.io`, `*.n8n.io`, `*.n8n.cloud`) are listed as allowed unless `E2E_STRICT_HOSTS=1`. A blocked request to any other host fails the run (exit 1), and with `E2E_STRICT_HOSTS=1` n8n's own hosts fail it too. If the Resend node tries to reach any host but `api.resend.com`, its case also fails: `the node tried to reach <host> (<url>); only api.resend.com is allowed`.
- **n8n's outbound features are off.** The runner switches off telemetry, version and news checks, templates, the community package registry, license renewal and the AI features in n8n's environment. It also drops proxy variables and any Resend credentials you have in your environment (`DROPPED` in `e2e/runner/n8n.mjs`).
- **The fake delivers webhooks to loopback only.** It sends webhook events only to endpoints on `localhost`, 127.0.0.0/8 or `[::1]`. For any other endpoint it records a failed attempt without connecting (`http_status_code: 0`, response `fake: not delivered, the fake only delivers to loopback endpoints (<endpoint>)`) and retries on Resend's schedule, on the fake clock.

The only network code in the e2e work is that one-time `npm install` of n8n and `pnpm spec:update`, which downloads the spec from GitHub (section 8) and is not part of the suite.

## 2. Running it

### What you need

- The repository's dependencies: `pnpm install`.
- **Node 24 for n8n.** n8n 2.50.8 needs it. The runner itself runs on the Node that runs pnpm, and runs n8n on the binary in `E2E_NODE_BIN`, or on its own Node when that isn't set. If that binary isn't Node 24, the run stops before anything starts (exit 2): `n8n 2.50.8 needs Node 24 (found 26 at /usr/bin/node). Set E2E_NODE_BIN to a Node 24 binary. See e2e/README.md.` To get a Node 24 binary without changing your default Node:

  ```bash
  npm install --prefix "$HOME/.cache/node24" node@24
  export E2E_NODE_BIN="$HOME/.cache/node24/node_modules/node/bin/node"
  ```

- **n8n 2.50.8.** n8n lives in `E2E_N8N_DIR`, by default `~/.cache/n8n-nodes-resend-e2e/n8n-2.50.8`. When that directory has no `node_modules/n8n/bin/n8n`, the runner first installs n8n there with `npm install n8n@2.50.8`, on Node 24. That happens once and takes a few minutes. Point `E2E_N8N_DIR` at an existing install to skip it.

### Commands

```bash
pnpm test:e2e                                    # every case
pnpm test:e2e --only topics/crud                 # one case
pnpm test:e2e --only topics/,transport/errors    # the topics folder and one more case
pnpm test:e2e --skip-build --only topics/crud    # reuse dist/: nothing in nodes/ changed
pnpm test:e2e --rerun-failed                     # the cases that didn't pass last time
pnpm test:e2e --keep --only topics/crud          # keep n8n's user folder to look into
pnpm test:e2e --json --only topics/crud          # the report as JSON on stdout
pnpm test:e2e --chaos                            # chaos mode (section 7)
```

### Options

| Option | What it does |
| --- | --- |
| `--only <a,b,…>` | Runs only the cases whose path under `e2e/cases/` contains one of the comma-separated strings. Paths use `/`, as in `topics/crud.mjs`. `topics` also matches `contacts/segments-topics.mjs`; `topics/` matches the folder only. The coverage is then partial. When nothing matches, the run stops (exit 2). |
| `--rerun-failed` | Runs the cases whose status was neither `passed` nor `known-issue` in the newest earlier run that wasn't a chaos run, in place of `--only`. With none, it logs `nothing to rerun` and exits 0. Not with `--chaos`. |
| `--skip-build` | Uses `dist/` as it is. Only when nothing in `nodes/` or `credentials/` changed since the last build. |
| `--keep` | Keeps n8n's user folder, `e2e/.runs/<run id>/n8n/`, with its SQLite database of executions. Without it the folder is deleted at the end. |
| `--json` | Prints `report.json` to stdout; the log goes to stderr. |
| `--concurrency <n>` | How many cases run at a time, from 1. Default: the number of CPUs (`os.availableParallelism()`). |
| `--chaos` | Chaos mode (section 7). |
| `--seed <n>` | Chaos mode's seed, a whole number from 0. Default: a random one below 1,000,000, which the log prints. Needs `--chaos`. |
| `--rounds <n>` | Chaos mode's number of rounds, a whole number from 1. Default: 3. Needs `--chaos`. |

Any other argument stops the run (exit 2).

### Environment variables

| Variable | What it does |
| --- | --- |
| `E2E_NODE_BIN` | The Node 24 binary n8n runs on. Default: the Node running the runner. |
| `E2E_N8N_DIR` | The directory n8n is installed in (it holds `node_modules/n8n`). Default: `~/.cache/n8n-nodes-resend-e2e/n8n-<version>`. The runner installs n8n there when it's missing. |
| `E2E_N8N_VERSION` | The n8n version. Default: `2.50.8`, which the cases are written for. The patch that makes n8n look for waiting executions every 500 ms instead of every 60 s (`e2e/wait-tracker-patch.mjs`) applies to 2.50.8 only, so on another version a server case that calls `t.waitPollMs()` is a case error. |
| `E2E_STRICT_HOSTS=1` | Blocked requests to n8n's own services fail the run too. |
| `E2E_N8N_LOG_LEVEL` | n8n's log level in `n8n-server.log`. Default: `warn`. |
| `E2E_INT=1` | `pnpm test` also runs `tests/e2e/runner.int.test.mjs`, which runs the real runner (about 15 s per run, and it needs Node 24 as above). |
| `E2E_PRELOAD_NODE` | The Node binary the preload and WaitTracker unit tests start their child processes with. Set it to n8n's Node 24. Default: the Node running the tests. |

The runner sets `E2E_FAKE_URL` for n8n, and the integration test sets `E2E_TEST_KILL_N8N_AFTER_MS`. Don't set either yourself.

### Exit codes

| Code | When |
| --- | --- |
| 0 | Every case is `passed` or `known-issue` (in chaos mode: every case run passed), no blocked request failed the run, `fakeViolations` is empty, there were no unhandled rejections, and the run wasn't stopped. |
| 1 | Anything else that reaches the report: a failed case, a case error, a known issue that passes now, a case that didn't run, a blocked request that failed the run, a fake response violation, an unhandled rejection in a case's async code (report.md lists these under "Unhandled rejections" while the run still finishes), or a run stopped part way (report.md then says `Run stopped: <why>` under its summary line). |
| 2 | The run couldn't start: a bad option, no case matching `--only`, `--chaos` matching only server cases, n8n's Node isn't 24, the n8n install or the build failed, `--skip-build` found no `dist/`, the fake refused to start over an unknown override key, or `--rerun-failed` found no earlier run. |

### How long it takes

With n8n installed, a full run (91 cases today) takes about 45 s on a 16-core machine: a few seconds to build, about 11 s for n8n to start, and the cases run in parallel. One case with `--skip-build` takes about 13 s, nearly all of it n8n starting. The first run adds n8n's install, which takes a few minutes. Chaos runs take longer (section 7).

## 3. Reading the report

### The run folder

Each run writes `e2e/.runs/<run id>/`. The run id is the start time in UTC and 4 random hex digits, such as `20261208101207afbb`.

| File | What |
| --- | --- |
| `report.md` | The report to read: the summary, each failure with the request it concerns and a diff, known issues, blocked requests, fake violations, unhandled rejections, coverage, and every case's status and time. |
| `report.json` | Everything in `report.md` and more, as JSON. |
| `n8n-server.log` | n8n's own log. Look here when n8n doesn't start, or a node fails in a way the report doesn't explain. |
| `bin/node` | The shim that runs Node 24 with the preload. |
| `n8n/` | n8n's user folder, with the SQLite database of executions. Only with `--keep`. |

While it runs, the runner logs one line per case: `PASS topics/crud.mjs (1.4 s)`, or the status in capitals, such as `FAILED` or `KNOWN-ISSUE`. When the run doesn't pass (a failing case, a blocked request failed the run, a fake response violation, an unhandled rejection or the run stopped), any case isn't `passed` (a known issue counts), or a chaos run has findings, it then prints report.md without its case list; otherwise it prints the coverage block. It ends with the summary line and the report's path:

```
[e2e] 79 passed, 0 failed, 12 known issue (n8n 2.50.8, 47.1 s)
[e2e] report: /home/you/n8n-nodes-resend/e2e/.runs/20261208101207afbb/report.md
```

### Case statuses

| Status | Meaning | Exit |
| --- | --- | --- |
| `passed` | Every check passed. | 0 |
| `known-issue` | Every failure is one its `knownIssue` excuses. | 0 |
| `failed` | At least one failure isn't excused. | 1 |
| `fixed-known-issue` | The case has a `knownIssue`, but nothing failed. report.md says "Passes now; remove `knownIssue`". | 1 |
| `case-error` | The case is broken or couldn't be judged: a mistake in the case file, a setup the fake rejected, a check that threw, a bug in the fake, a timeout. No `knownIssue` excuses it. | 1 |
| `not-run` | The run stopped before the case ran. report.md gives the reason. | 1 |

### Failure kinds

Each failure has a kind, shown in parentheses at the end of its heading in report.md:

| Kind | What failed |
| --- | --- |
| `step-error` | A step failed and the case didn't expect it, didn't fail when the case expected it to, failed with another error, or didn't run. |
| `step-output` | A step's `items` or `json` expectation. |
| `request` | A request expectation: no request matched it, or not `count` times. |
| `execution` | The `expect.execution` expectation. |
| `state` | `expect.state` threw an assertion error. |
| `spec` | A request broke the spec, or `specViolation: true` was set and none did. |
| `invariant` | A request without the `n8n-nodes-resend` user agent. |
| `blocked` | The node tried to reach a host other than `api.resend.com`. |
| `server` | A server case's check, or one of its waits, failed. |
| `case-error` | See the statuses. |

### An example failure

This case expects the wrong name from Get and the wrong body from Create:

```js
import { fromStep, ref, rl } from '../_helpers.mjs';

export default {
  name: 'scratch: topics, a case that fails on purpose',
  steps: [
    {
      name: 'Create topic',
      resource: 'topics',
      operation: 'create',
      params: { topicName: 'News', topicDefaultSubscription: 'opt_in' },
    },
    {
      name: 'Get topic',
      resource: 'topics',
      operation: 'get',
      params: { topicId: rl(ref('Create topic')) },
    },
  ],
  expect: {
    steps: {
      'Get topic': { json: { id: fromStep('Create topic'), name: 'Updates' } },
    },
    requests: [
      {
        step: 'Create topic',
        method: 'POST',
        path: '/topics',
        body: { name: 'News', default_subscription: 'opt_out' },
      },
    ],
  },
};
```

report.md shows each failure with the request it concerns and a diff. `-` is what the case expected and `+` what happened:

````
### FAILED: zz-scratch/fails.mjs — scratch: topics, a case that fails on purpose

#### zz-scratch/fails.mjs — step "Get topic" (step-output)

the output differs at $.name

- Request: `GET /topics/3c33bed3-2000-4248-8f1e-ba2dfef0e02e` (GET /topics/{id})
- Response: 200 `{"name":"News","default_subscription":"opt_in","id":"3c33bed3-2000-4248-8f1e-ba2dfef0e02e","object":"topic","created_at":"2026-01-15T10:00:00.000Z"}`

```diff
- $.name: expected "Updates"
+ $.name: actual   "News"
```

#### zz-scratch/fails.mjs — step "Create topic" (request)

no POST /topics (step "Create topic") request matched; closest shown

- Request: `POST /topics` (POST /topics)
- Body: `{"name":"News","default_subscription":"opt_in"}`
- Response: 201 `{"id":"3c33bed3-2000-4248-8f1e-ba2dfef0e02e","object":"topic"}`

```diff
- $.body.default_subscription: expected "opt_out"
+ $.body.default_subscription: actual   "opt_in"
```
````

When no request of that step, method and path was made at all, the message is `no POST /topics (step "Create topic") request was made`. For an expectation with `count`, it is `expected 1 POST /topics (step "Create topic") request(s), got 0`. An expectation without a method shows `ANY` in its place.

### report.json

The top level has `runId`, `n8n` (the version), `startedAt`, `durationMs`, `readExecutionVia` (`'sqlite'`), `summary`, `cases`, `blockedHosts`, `preload` (`main`, `taskRunner`, `waitTracker`, and `processes` with each n8n process's check-in), `fakeViolations`, `coverage` and, after `--only` or `--rerun-failed`, `partial: true`. A stopped run has `error`, a run with an unhandled promise rejection has `unhandledRejections`, and a chaos run has `chaos`. In a default run, `summary` has `passed`, `failed`, `knownIssue`, `fixedKnownIssue`, `caseError`, `notRun`, `blocked` and `fakeViolations`; in a chaos run it has `passed`, `failed`, `caseError`, `notRun`, `blocked`, `answers`, `changed`, `findings`, `covered`, `exempted`, `skipped` and `fakeViolations`.

Each entry of `cases` has `file`, `name`, `status`, `ms`, `failures`, `requests` (every request the case's account got) and `ran` (the operations its steps or registered workflows ran). A workflow case has `executionId`; a server case has `ranTriggers` instead of `executionId`. A `not-run` case has `reason` when the run stopped before it. A case that didn't pass also has `steps`: each node's first 3 output items and `itemCount`. A case with a known issue has `knownIssue` and `knownIssueMatch`, and each excused failure in `failures` has `known: true` (shown in report.md as `, known issue`). The failure above reads:

```json
{
  "kind": "step-output",
  "step": "Get topic",
  "message": "the output differs at $.name",
  "diff": [{ "path": "$.name", "expected": "Updates", "actual": "News" }],
  "request": {
    "seq": 8,
    "logId": "19783106-cbae-4a97-9c3c-935a3405767c",
    "accountId": "9907d98a-4f87-41c9-9952-d3f575ac83c4",
    "step": "Get topic",
    "key": "re_…e960",
    "method": "GET",
    "path": "/topics/3c33bed3-2000-4248-8f1e-ba2dfef0e02e",
    "query": {},
    "headers": { "user-agent": "n8n-nodes-resend", "authorization": "Bearer re_…e960", "…": "…" },
    "status": 200,
    "response": { "name": "News", "default_subscription": "opt_in", "…": "…" },
    "operationKey": "GET /topics/{id}",
    "violations": [],
    "at": "2026-01-15T10:00:00.000Z"
  }
}
```

A request record's `operationKey` is the spec operation it matched, `violations` lists what broke the spec, and `at` is the fake clock's time. Keys show only their last 4 characters.

## 4. Writing a case

### Workflow case or server case

Most cases are **workflow cases**: a list of steps, each one Resend node in a workflow that n8n runs once, and expectations about what each step output and what it sent. Use a **server case** (`kind: 'server'`) when the case needs n8n as a server: the Resend Trigger (activating a workflow, receiving signed webhooks), or Send and Wait (an execution that waits until someone opens a link). A server case drives n8n itself in `run(t)` (see [Server cases](#server-cases)).

### A first case

Put the case in `e2e/cases/<area>/<what-it-checks>.mjs`, and export it as the default. `e2e/cases/topics/crud.mjs` is the reference case; this is a smaller one:

```js
import { any, fromStep, ref, rl } from '../_helpers.mjs';

export default {
  name: 'topics: Get returns the topic Create made',
  steps: [
    {
      name: 'Create topic',
      resource: 'topics',
      operation: 'create',
      params: { topicName: 'News', topicDefaultSubscription: 'opt_in' },
    },
    {
      name: 'Get topic',
      resource: 'topics',
      operation: 'get',
      params: { topicId: rl(ref('Create topic')) },
    },
  ],
  expect: {
    steps: {
      'Create topic': { items: 1, json: { id: any('string') } },
      'Get topic': {
        json: {
          id: fromStep('Create topic'),
          name: 'News',
          default_subscription: 'opt_in',
        },
      },
    },
    requests: [
      {
        step: 'Create topic',
        method: 'POST',
        path: '/topics',
        body: { name: 'News', default_subscription: 'opt_in' },
        count: 1,
      },
      {
        step: 'Get topic',
        method: 'GET',
        path: '/topics/{id}',
        status: 200,
        count: 1,
      },
    ],
  },
};
```

Run it with `pnpm test:e2e --only topics/<file>`. Then run `pnpm test`: it loads every real case file and fails on any mistake in one.

The runner turns it into this workflow: a trigger named `Case start`, then one Resend node per step, in order, each named after its step. Each node:

- signs in with its own credential, holding the step's own API key (or OAuth2 token);
- runs once, however many items the node before it output (n8n's Execute Once), unless the step has `input` — except when the node before it output no items at all, in which case n8n stops the branch and later steps don't run (set `alwaysOutputData: true` on a step whose list may be empty so later steps still run);
- has n8n's On Error set to Continue (`continueOnFail`, default true), so an expected error doesn't stop the steps after it.

A case whose execution hasn't finished within 120 s is a case error (`no finished execution of …`).

### Case keys

| Key | Value | What |
| --- | --- | --- |
| `name` | string, required | What the case checks, starting with its area: `'topics: create, get, update, list, delete'`. At most 123 characters: n8n saves the workflow as `e2e: <name>`, 128 at most. |
| `kind` | `'workflow'` (default) or `'server'` | See above. |
| `steps` | array, required in a workflow case | The steps, in order. A server case has none. |
| `expect` | object | `steps`, `requests`, `execution`, `state` and `specViolation`. |
| `setup` | object | What the fake account holds before the case runs. |
| `quota`, `rateLimit`, `faults`, `pageSize` | see [Engine keys](#engine-keys-quota-ratelimit-faults-pagesize) | How the fake behaves. They go at the top level or in `setup`, not both. |
| `credential` | `'apiKey'` (default) or `'oAuth2'` | How the steps sign in. A server case makes its own credentials. |
| `nodeVersion` | `1`, `2` or `2.1` | The Resend node's version for every step (validated against the node's versions, even without a Resend step). Default: the latest, 2.1. Not allowed in a server case. |
| `knownIssue` | `{ issue, match }` (both required) | A node bug the case shows. See [Known issues](#known-issues). |
| `run` | `async (t) => {}` | A server case's body. |

Any other key is a mistake, and the case becomes a `case-error` naming it. The same goes for unknown keys in a step, in `knownIssue`, in `setup`, in `expect`, in `expect.execution`, in `expect.steps[step]` and in an `expect.requests` entry.

### Setup: what the account holds

Each case gets a new account. Without `setup` it holds one verified domain, `example.com`, and nothing else, so `n8n e2e <me@example.com>` can send. Its clock starts at `2026-01-15T10:00:00.000Z`, a Thursday, and moves only when a clock step moves it. `setup` fills the account before the case runs. Every key, each with one entry:

```js
setup: {
  contactProperties: [{ key: 'seats', type: 'number' }],
  segments: [{ name: 'Readers' }],
  topics: [{ name: 'News', default_subscription: 'opt_out' }],
  contacts: [
    {
      email: 'ada@example.com',
      first_name: 'Ada',
      properties: { seats: 3 },
      segments: ['Readers'],
    },
  ],
  suppressions: [{ email: 'bounced@example.com', origin: 'bounce' }],
  domains: [
    { name: 'example.com' },
    { name: 'new.example.org', status: 'not_started', dnsOk: false },
  ],
  received: [
    { from: 'x@sender.test', to: 'support@example.com', subject: 'Help' },
  ],
  broadcasts: [
    {
      name: 'Spring sale',
      segment: 'Readers',
      from: 'n8n e2e <me@example.com>',
      subject: 'Spring sale',
      html: '<p>sale</p>',
      status: 'sent',
      recipients: [{ type: 'delivered', email: 'ada@example.com' }],
    },
  ],
  events: [
    { name: 'user.created', schema: { plan: 'string', seats: 'number' } },
  ],
  automations: [
    {
      name: 'Welcome',
      status: 'enabled',
      steps: [
        {
          key: 'start',
          type: 'trigger',
          config: { event_name: 'user.created' },
        },
      ],
    },
  ],
  webhooks: [
    { endpoint: 'https://hooks.example.com/resend', events: ['email.sent'] },
  ],
  threads: [
    {
      inbox: 'support@example.com',
      subject: 'Invoice 1041',
      emails: [
        { from: 'Ada <ada@example.org>', text: 'Where is my invoice?' },
      ],
    },
  ],
  oauthGrants: [{ client: { name: 'Resend CLI' }, scopes: ['emails:send'] }],
},
```

The `Setup` typedef at the top of `e2e/fake/store.mjs` lists every field of every key and its default. The rules you need most:

- `id` is optional everywhere: the fake makes up a UUID. Give one, as a constant, when a step or expectation needs to name the object.
- `created_at` is the clock's start unless given.
- `domains` replaces the default `example.com`: list it too if the case sends from it. `status` defaults to `verified`, and `dnsOk` (default true) decides how a verification ends.
- `contacts` name their `segments` by id or name, and their `properties` must be defined in `contactProperties` with the right type. `broadcasts` name their `segment` and `topic` by id or name.
- `threads` make their inbox (an address on a domain the account has) when it doesn't exist.
- `webhooks` get the events the account emits, delivered only to loopback endpoints (see section 1). The one above, on `hooks.example.com`, only records failed attempts.
- `automations` start runs only from events the case sends. Each run step takes 1 s of the fake clock, so advance it (`{ clock: { advance: '1m' } }`) to see a run finish.
- There is no key for templates: create them in steps.

### Engine keys: quota, rateLimit, faults, pageSize

These four change how the fake answers rather than what it holds. Put them at the top level of the case, or in `setup`, not both.

```js
quota: { daily: 5 },        // the 6th send of the (fake) day gets 429 daily_quota_exceeded
rateLimit: { perSecond: 1 }, // a 2nd request in the same real second gets 429 rate_limit_exceeded
pageSize: 1,                 // every list page holds 1 item, whatever `limit` asks for
```

- `quota.daily` is a whole number from 0. A day is a UTC day on the fake clock.
- `rateLimit.perSecond` is a whole number from 1. The window is a fixed real-time second per account, and a 429 carries `retry-after`. Without it the fake reports a limit of 1000 per second and never enforces it.
- `pageSize` caps the page on every list operation that takes `limit`. A page cut short says `has_more`, so the node must follow the cursor. The request's own `limit` stays as it was sent, so `query: { limit: '100' }` still matches.

**Faults** make the fake misbehave for matching requests:

```js
faults: [
  { match: 'POST /topics', status: 422 },
  { match: 'GET /topics', status: 401, times: 2 },
  { match: /^GET \/topics\/[^/]+$/, nth: 2, status: 404 },
  { match: 'GET /usage', delayMs: 3000, headers: { 'x-e2e': 'late' } },
],
```

| Field | What |
| --- | --- |
| `match` | A spec operation key, `'METHOD /template'` exactly as the spec has it (`'GET /topics/{id}'`), or a RegExp tested on `'METHOD /concrete/path'` (`'GET /topics/3c33…'`). A string that isn't an operation in the spec is a case error. |
| `status` | The status to answer with. With `status` or `body`, the fault answers instead of the fake (status 500 when only `body` is given). |
| `body` | The body to answer with. Without one, a status below 400 answers with an empty body, and a 4xx or 5xx answers Resend's error for that status: 400 `validation_error`, 401 `missing_api_key`, 403 `validation_error`, 404 `not_found`, 409 `invalid_idempotent_request`, 422 `validation_error`, 429 `rate_limit_exceeded`, each with the message `Injected fault (<match> <status>)` (or `Injected fault (<match> <status> delay <n>ms)` when `delayMs` is set); 500 `application_error` with `An unexpected error occurred.`; 503 `service_unavailable` with `API is temporarily unavailable`. Any other 5xx uses the 500 name and message, and any other 4xx uses the 400 name and message (keeping the fault's status code). |
| `headers` | Headers to add to the answer, such as `{ 'retry-after': '1' }`. |
| `delayMs` | Holds the answer back this long. Without `status` and `body`, the request then goes through to the fake as usual. |
| `nth`, `times` | The fault applies from the `nth` matching request (default 1), `times` times (default 1, `Infinity` for every one after). Both are whole numbers from 1; only `times` can be `Infinity`. Each fault counts its own matching requests. When two faults apply, the first one listed wins. |

A fault comes after authentication and request checks, so a request that breaks the spec gets the fake's 422, not the fault. After a 401, n8n sends the request once more with the credential refreshed, so a fault that should answer a step's request with 401 needs `times: 2` (`REQUESTS_PER_401` in `transport/_common.mjs`). The node shows Resend's error name and status as the error message (`Missing Api Key (401)`, `Validation Error (422)`, `Application Error (500)`) and Resend's message as the description:

```js
import { MISSING_FIELD } from './_common.mjs'; // transport/_common.mjs

faults: [{ match: 'POST /topics', status: 422, body: MISSING_FIELD }],
// …
'Create topic': {
  error: {
    statusCode: 422,
    message: 'Missing Required Field (422)',
    description: MISSING_FIELD.message, // 'The request body is missing one or more required fields.'
  },
},
```

`account.faultCounts.get(fault)` in `expect.state` is the number of requests that matched `fault`, the same object the case listed.

### Steps

A step is an object with these keys. A clock step is different: it takes only `name` and `clock`.

| Key | Value | What |
| --- | --- | --- |
| `name` | string, required | The node's name. Unique in the case, and not `Case start`. |
| `resource`, `operation` | strings, required | The node's Resource and Operation values, such as `'topics'` and `'create'`. They must exist at the step's node version. |
| `params` | object | The node's parameters, as n8n saves them in a workflow. n8n fills in the defaults for the rest. |
| `version` | `1`, `2` or `2.1` | This step's node version, over the case's `nodeVersion`. |
| `input` | array of objects | Items for the step to run on. See [Input items](#input-items-and-binary-data). |
| `continueOnFail` | boolean, default `true` | `false` sets n8n's On Error back to Stop Workflow: an error ends the execution. |
| `alwaysOutputData` | boolean | An empty output becomes one empty item, so the steps after it still run. |
| `retryOnFail` | boolean | n8n's Retry On Fail. |
| `maxTries` | 2 to 5 | Tries in all (n8n's default: 3). Needs `retryOnFail: true`. |
| `waitBetweenTries` | 1 to 5000 (ms) | The wait between tries (n8n's default: 1000). Needs `retryOnFail: true`. |
| `keyPermission` | `'full_access'` (default) or `'sending_access'` | The permission of the step's API key. A sending key may only send email (single and batch sends, and inbox replies, forwards and drafts); anything else gets 401 `restricted_api_key`. Not in an `oAuth2` case. |
| `clock` | `{ advance }` or `{ set }` | Makes this a clock step. |

#### Resource, operation and params

The Resource values are `account`, `automations`, `broadcasts`, `contacts`, `contactProperties`, `domains`, `email`, `events`, `inboxes`, `inboxDrafts`, `inboxThreads`, `logs`, `receivingEmails`, `segments`, `suppressions`, `templates`, `topics` and `webhooks`. To list every operation of the built node (139 at version 2.1) as `resource operation label`:

```bash
node -e "import('./e2e/runner/node-description.mjs').then(({ loadNodeDescription, latestVersion, listNodeOperations }) => { const d = loadNodeDescription(); for (const o of listNodeOperations(d, latestVersion(d))) console.log(o.resource, o.operation, o.label) })"
```

It reads `dist/`, so build first (`pnpm test:e2e` does, or `node_modules/.bin/tsdown`). Each operation's parameters are in `nodes/Resend/actions/<resource, singular>/<operation>.operation.ts`: each property's `name` is a key of `params`, and its `displayOptions` say when it applies. `node scripts/node-endpoints.mjs` lists every endpoint the node calls with the file that calls it. Param values look like this, from real cases:

```js
// Topics → Create
params: {
  topicName: 'Product updates', // a field
  topicDefaultSubscription: 'opt_in', // an options field: the value, not the label
  topicCreateOptions: { description: 'Monthly product news' }, // a collection
},

// Topics → Get
params: { topicId: rl(ref('Create topic')) }, // a resource locator

// Email → Send
params: {
  from: 'n8n e2e <me@example.com>',
  to: 'delivered@resend.dev',
  subject: '=usage {{ $json.n }}', // an expression: it starts with =
  html: '<p>x</p>',
  additionalOptions: {
    // a fixed collection: { <group name>: [entries] }
    attachments: {
      attachments: [
        {
          attachmentType: 'url',
          fileUrl: 'https://www.example.com/',
          filename: 'example.html',
          content_type: 'text/html',
        },
      ],
    },
  },
},
```

The helpers in `e2e/cases/_helpers.mjs`:

- `rl(value)` is a resource locator in ID mode, `{ __rl: true, mode: 'id', value }`, the way the node's ID fields take one.
- `ref(step, path = 'id')` is the expression `={{ $("<step>").first().json.<path> }}`: a value from an earlier step's first output item. The step name goes in as a JSON string, with `}}` escaped, so any name works; `path` goes in as it is. For another item, write the expression yourself: `rl("={{ $('List topics').all()[1].json.id }}")`.
- `MISSING_ID` is a UUID no fake account has, for not-found cases.

#### Input items and binary data

Without `input`, a step runs once. With `input`, the runner puts a Code node named `<step> input` before the step, which outputs those items, and the step runs on each of them, as a node does on its input items:

```js
{
  name: 'Send two',
  resource: 'email',
  operation: 'send',
  input: [{ n: 1 }, { n: 2 }],
  params: {
    from: 'n8n e2e <me@example.com>',
    to: 'delivered@resend.dev',
    subject: '=usage {{ $json.n }}',
    html: '<p>x</p>',
  },
},
```

An item's `$binary` key becomes the item's binary data, keyed by binary field. `textFile(text, { fileName = 'file.txt', mimeType = 'text/plain', field = 'data' })` builds one from text; `PIXEL` is a 1×1 PNG in base64:

```js
input: [
  {
    rows: 2,
    $binary: textFile(CSV, { fileName: 'e2e.csv', mimeType: 'text/csv' }),
  },
],
params: { contactImportBinaryProperty: 'data' /* , … */ },
```

```js
input: [
  {
    $binary: {
      ...textFile('e2e attachment body', { fileName: 'from-binary.txt' }),
      img: { data: PIXEL, mimeType: 'image/png', fileName: 'pixel.png' },
    },
  },
],
```

A case with `input` steps runs only once n8n's task runner has loaded the network guard (section 1).

#### Clock steps

The fake clock moves only when a clock step moves it. n8n's own `$now` is real time; only the fake's times move.

```js
steps: [
  { name: 'Wait 2 minutes', clock: { advance: 120000 } },
  { name: 'Next morning', clock: { set: '2026-01-16T09:00:00.000Z' } },
  { name: 'Usage', resource: 'account', operation: 'getUsage' },
],
expect: {
  steps: {
    'Wait 2 minutes': { json: { now: '2026-01-15T10:02:00.000Z' } },
    'Next morning': { json: { now: '2026-01-16T09:00:00.000Z' } },
    Usage: {
      json: { emails: { daily: { resets_at: '2026-01-17T00:00:00.000Z' } } },
    },
  },
},
```

`advance` takes milliseconds or a string: `'250ms'`, `'3s'`, `'2m'`, `'1h'` (no days: use `'24h'`). `set` takes an ISO time. The clock stays within the times a JS Date holds, up to `+275760-09-13T00:00:00.000Z`. A clock step the fake would refuse (a bad duration or time, or a move past that) is a case error when the cases load, before anything runs. The step outputs `{ now }`. Once the clock has moved, the fake plays what the time passed: scheduled emails and broadcasts go out, imports and domain checks end, automation runs step on, and webhook events go out. A clock step is an HTTP Request node, not a request to the Resend API: it isn't in `expect.requests` and it doesn't count toward coverage.

#### Step keys in use

`continueOnFail: false`: the step's error ends the execution, so the steps after it don't run (no `did not run` failure for them, because the error was expected):

```js
faults: [{ match: 'POST /topics', status: 422, body: MISSING_FIELD }],
steps: [
  createTopic('Create topic', 'News', { continueOnFail: false }),
  listTopics('List topics'),
],
expect: {
  steps: {
    'Create topic': {
      error: { statusCode: 422, message: 'Missing Required Field (422)' },
    },
  },
  execution: {
    status: 'error',
    error: { httpCode: 422, node: 'Create topic', message: 'Missing Required Field (422)' },
  },
  requests: [{ step: 'List topics', path: '/topics', count: 0 }],
},
```

`createTopic(name, topicName, stepKeys)` and `listTopics(name, stepKeys)` come from `transport/_common.mjs`; their last argument (`createTopic`'s 3rd, `listTopics`'s 2nd) adds step keys.

`alwaysOutputData: true`: a list that comes back empty outputs one empty item instead of none, so the next steps still run. Match that item with `emptyItem`:

```js
{
  name: 'List segments',
  resource: 'segments',
  operation: 'list',
  params: { returnAll: true },
  alwaysOutputData: true,
},
// …
'List segments': { items: 1, json: [emptyItem] },
```

`retryOnFail`, `maxTries`, `waitBetweenTries`: n8n runs the node again after a failure, also when it continues on fail. With `rateLimit: { perSecond: 1 }`, a second list in the same second gets a 429 and succeeds on the retry:

```js
rateLimit: { perSecond: 1 },
setup: { topics: [{ name: 'News' }] },
steps: [
  listTopics('List topics'),
  listTopics('List again', { retryOnFail: true, maxTries: 2, waitBetweenTries: 1500 }),
],
expect: {
  steps: { 'List again': { items: 1, json: [{ name: 'News' }] } },
  requests: [
    { step: 'List again', method: 'GET', path: '/topics', status: 429, count: 1 },
    { step: 'List again', method: 'GET', path: '/topics', status: 200, count: 1 },
  ],
},
```

`keyPermission: 'sending_access'`: the step's key may only send:

```js
steps: [
  listTopics('List topics', { keyPermission: 'sending_access' }),
],
expect: {
  steps: {
    'List topics': {
      error: {
        statusCode: 401,
        message: 'Restricted Api Key (401)',
        description: 'This API key is restricted to only send emails.',
      },
    },
  },
},
```

`version`: one step on another node version than the case's (`nodeVersion: 2` here):

```js
nodeVersion: 2,
steps: [
  // …
  {
    name: 'Send',
    resource: 'email',
    operation: 'send',
    version: 2.1,
    params: {
      from: 'n8n e2e <me@example.com>',
      to: 'delivered@resend.dev',
      subject: 'Hi',
      html: '<p>Hi</p>',
    },
  },
],
```

### Expectations

`expect` has five keys, all optional: `steps`, `requests`, `execution`, `state` and `specViolation`. On top of them, every case checks a few things on its own (see [What every case checks](#what-every-case-checks)).

#### Matchers

Expected values match by these rules in `expect.steps[x].json` and `error`, in `expect.requests[i].status`, `query`, `body` and `headers`, in `expect.execution`, and in a server case's `t.check`. The other keys of `expect` don't take matchers: `items` and `count` are exact numbers (`!==`), `step` is an exact step name (`===`), `method` is a string, and `path` is a string or RegExp.

| Expected | Matches |
| --- | --- |
| a plain object | an object that has those keys with matching values; other keys are ignored |
| an array | an array of the same length whose items match one by one |
| a RegExp | a string it matches |
| a function | a value for which it returns `true` (it may be async, except in `t.check`) |
| `absent` | a key that is missing |
| `any(type)` | a value of that type: `'string'`, `'number'`, `'boolean'`, `'object'`, `'array'` or `'null'` |
| `fromStep(step, path = 'id', { item = 0 })` | the value at `path` (`'id'`, `'data[0].id'`) of item `item` of that step's output, deep-equal; in a request's `query`, compared as text |
| `exactly(value)` | a value deep-equal to `value`, with no extra keys. It can't hold other matchers. |
| `emptyItem` | `{}`, the item `alwaysOutputData` outputs for nothing |
| anything else | the same value (`===`) |

All of them come from `e2e/cases/_helpers.mjs`:

```js
import { absent, any, emptyItem, exactly, fromStep, rl } from '../_helpers.mjs';

'List topics': {
  items: 2,
  json: [{ name: 'Second' }, { name: 'First', id: any('string') }],
},
'Get item 1': {
  json: { id: fromStep('List topics', 'id', { item: 1 }), name: 'First' },
},
'Get deleted topic': { items: 1, json: { id: absent }, error: { statusCode: 404 } },
'Usage after': { error: { message: /needs to be reconnected/ } },
'List recipients': { json: [emptyItem] },
```

A function is any check you need, such as `readable` in `transport/_common.mjs`, which passes for error text a person can read:

```js
'List topics': {
  items: 1,
  error: { statusCode: 500, message: readable, description: readable },
},
```

#### Step expectations

`expect.steps` is keyed by step name; these three keys are the complete allowed set for each entry:

| Key | What |
| --- | --- |
| `items` | The exact number of output items (compared with `!==`). |
| `json` | An array checks every output item in order, and the number of items. An object checks the first item only. |
| `error` | The step's error, matched against `{ message, description, statusCode, itemIndex }`: n8n's message (for an API error, Resend's error name and the status, as in `Missing Required Field (422)`), its description (Resend's message), the HTTP status as a number, and `itemIndex` — for a step that continues on fail, the first error item's 0-based position in the step's output; for a hard error (`continueOnFail: false`), n8n's `context.itemIndex` (when present). |

Whenever a step fails, its expectation must have `error`, or the case fails with `unexpected error: …`. A step that continues on fail outputs, in place of its result, an item with `error` (the message), `statusCode` (the status, as text) and, when there is one, `description`, which `json` can check too. Errors the node raises before sending, such as bad JSON in a field, have a message and no status:

```js
'Create contacts': {
  items: 3,
  json: [
    { id: any('string'), error: absent },
    { id: absent, error: any('string'), statusCode: '422' },
    { id: any('string'), error: absent },
  ],
  error: { itemIndex: 1, statusCode: 422 },
},
'Create with bad steps': { error: { message: 'Steps must be valid JSON' } },
```

#### Request expectations

`expect.requests` is a list. Each entry describes requests the fake got from the case's account; these eight keys are the complete allowed set:

| Key | What |
| --- | --- |
| `step` | The exact step name (`===`) that sent it. Without it, any step's. |
| `method` | A string (`'GET'`, `'POST'`, …). Without it, any method. |
| `path` | Required. A concrete path (`'/topics/3c33…'`), the spec's path template (`'/topics/{id}'`), or a RegExp tested on the concrete path. |
| `status` | The status the fake answered. |
| `query` | The query parameters, all as text: `{ limit: '2' }`. |
| `body` | The JSON body sent. |
| `headers` | The headers sent, by lowercase name. `authorization` reads `Bearer re_…<last 4>`. |
| `count` | The exact number of requests that match the whole entry (compared with `!==`). |

Without `count`, at least one request must match the entry. Some entries from real cases:

```js
requests: [
  // At least one, with a body that has these keys.
  {
    step: 'Create topic',
    method: 'POST',
    path: '/topics',
    body: { name: 'Product updates', default_subscription: 'opt_in', description: 'Monthly product news' },
  },
  // Exactly one, by the spec's path template, answered 404.
  { step: 'Get deleted topic', method: 'GET', path: '/topics/{id}', status: 404, count: 1 },
  // Query parameters, with matchers: the first page, then one after item 0.
  { step: 'List all', method: 'GET', path: '/topics', query: { limit: '100', after: absent }, count: 1 },
  { step: 'List all', method: 'GET', path: '/topics', query: { limit: '100', after: fromStep('List all', 'id', { item: 0 }) }, count: 1 },
  // A header.
  { step: 'Usage', method: 'GET', path: '/usage', status: 200, count: 1, headers: { authorization: 'Bearer re_…rot1' } },
  // The whole body, nothing more.
  {
    step: 'Send',
    method: 'POST',
    path: '/emails',
    body: exactly({ from: 'n8n e2e <me@example.com>', to: ['delivered@resend.dev'], subject: 'Hi', html: '<p>Hi</p>' }),
  },
  // No request at all: no method, any path.
  { step: 'Disconnect', path: /./, count: 0 },
],
```

#### expect.execution

Checks the case workflow's own execution, matched against `{ status, error }`. `status` is n8n's (`'success'`, `'error'`); `error` is the error that ended it, `{ message, description, httpCode, itemIndex, node }`, `node` being the step it came from. Without an error the key is missing, so `error: absent` checks there was none:

```js
execution: { status: 'success', error: absent },
```

```js
execution: {
  status: 'error',
  error: {
    httpCode: 422,
    node: 'Create topic',
    message: 'Missing Required Field (422)',
    description: MISSING_FIELD.message,
  },
},
```

A failure reads `the execution differs at $.execution.error.httpCode`, and so on.

#### expect.state

A function that gets the fake account once the case has run, to check what the API now holds. Assert with `node:assert/strict`: a failed assertion is a `state` failure, and any other error a case error. It may be async. The account has been settled first: everything the clock passed has happened.

```js
import assert from 'node:assert/strict';

state(account) {
  const emails = [...account.store.collection('/contacts').values()].map(
    (c) => c.email,
  );
  assert.deepEqual(emails, ['first@example.com', 'third@example.com']);
},
```

What the account has:

- `account.store.collection(path)`: a Map of the objects at an API path, by id: `'/contacts'`, `'/topics'`, `'/segments'`, `'/domains'`, `'/broadcasts'`, `'/webhooks'`, `` `/webhooks/${id}/events` `` (each event with its delivery `attempts`), and so on.
- `account.outbox`: every email sent, with Resend's fields (`from`, `to` as an array, `subject`, `html`, `attachments`, `last_event`, …).
- `account.events`: every event the account emitted, `{ type, created_at, data }`. It isn't in time order: sort by `created_at` when the order matters.
- `account.clock`: `now()` in ms and `iso()`.
- `account.faultCounts`: matching requests per fault object (see faults).
- `account.counters` and `account.config` (the engine keys as given).

For example, after a step sent an email, the `email.sent` event for the webhook on `hooks.example.com` (from the setup above) has one failed attempt:

```js
state(account) {
  const [webhook] = account.store.collection('/webhooks').values();
  const events = [
    ...account.store.collection(`/webhooks/${webhook.id}/events`).values(),
  ];
  assert.deepEqual(events.map((event) => event.type), ['email.sent']);
  assert.equal(events[0].attempts[0].http_status_code, 0);
},
```

#### expect.specViolation

A request that breaks the spec gets the fake's 422 `validation_error` and fails the case as a `spec` failure. To show the node sends such a request, set `specViolation: true`: the case then fails unless at least one request broke the spec. (`automationStep(name, operation, params)` is in `automations/_common.mjs`.)

```js
steps: [
  // An expression gets past the node's options: enabled, disabled, draining.
  automationStep('List paused', 'list', {
    returnAll: false,
    limit: 20,
    automationStatusFilter: '={{ "paused" }}',
  }),
],
expect: {
  steps: {
    'List paused': { error: { statusCode: 422, message: 'Validation Error (422)' } },
  },
  specViolation: true,
},
```

#### What every case checks

Without being asked, every workflow case fails when:

- a step didn't run, unless an expected error with `continueOnFail: false` stopped the workflow before it;
- a step failed and its expectation has no `error`, or an input node failed (an input node can't have an expectation, so any error in one always fails the case);
- the execution failed, and no expected step error explains it;
- a request broke the spec (unless `specViolation: true`);
- a request lacks the `n8n-nodes-resend` user agent (n8n's own token refreshes, `POST /oauth/token`, are exempt);
- the node tried to reach a host other than `api.resend.com`;
- the fake hit an internal error while serving the account (a case error).

A server case gets the same checks, except the ones about steps and the execution.

### Known issues

A case that shows a node bug fails until the bug is fixed. Until then, `knownIssue` names the bug and excuses only the failure it causes:

```js
knownIssue: {
  issue:
    "pending: Broadcast Create drops an empty Text Content, so a new broadcast can't opt out of the generated plain text (Update sends it since #218)",
  // Only the missing `text: ''` is excused; any other failure still
  // fails the case.
  match:
    /^no POST \/broadcasts \(step "Create without plain text"\) request matched/,
},
```

- `issue` says what is wrong: `pending: <one line>` until the bug has an issue, then its URL.
- `match` is a RegExp tested on each failure's message (the line under each failure's heading in report.md). Make it match only this bug's failure; anchor it with `^` and `$` where you can.
- A failure `match` doesn't match fails the case as usual. A case error is never excused.
- When nothing fails any more, the case is `fixed-known-issue`, which fails the run: remove `knownIssue`.

Both `issue` and `match` are required. A plain string, such as `knownIssue: 'pending: …'`, or an object without a RegExp `match`, is a case error: without `match` it would excuse every failure of the case, so a second bug in it, or a broken check, would go unnoticed.

### OAuth2 cases

`credential: 'oAuth2'` signs the steps in with the `resendOAuth2Api` credential instead of an API key. Each step gets its own access token from the case's one OAuth connection; the fake answers `POST /oauth/token` and `POST /oauth/revoke`. When a request gets a 401, n8n refreshes the token and sends the request again with the new one, which the fake makes by adding `_rot1`:

```js
import { E2E_OAUTH_CLIENT_ID as CLIENT } from '../_helpers.mjs';

export default {
  name: 'account: a 401 makes n8n refresh its OAuth2 token and retry with the new one',
  credential: 'oAuth2',
  setup: { faults: [{ match: 'GET /usage', status: 401 }] },
  steps: [{ name: 'Usage', resource: 'account', operation: 'getUsage' }],
  expect: {
    steps: {
      Usage: { json: { object: 'usage' } },
    },
    // One refused request, one refresh, one retry.
    requests: [
      { step: 'Usage', method: 'GET', path: '/usage', status: 401, count: 1 },
      {
        step: 'Usage',
        method: 'POST',
        path: '/oauth/token',
        status: 200,
        count: 1,
        body: {
          grant_type: 'refresh_token',
          client_id: CLIENT,
          refresh_token: /^rt_re_e2e_/,
        },
      },
      {
        step: 'Usage',
        method: 'GET',
        path: '/usage',
        status: 200,
        count: 1,
        headers: { authorization: 'Bearer re_…rot1' },
      },
    ],
  },
};
```

Account → Disconnect revokes the whole connection: every token stops working, the next step's 401 makes n8n try a refresh, which gets 400 `invalid_grant`, and the step fails with a message matching `/needs to be reconnected/` (`account/disconnect-oauth.mjs`). `keyPermission` doesn't apply to OAuth2 cases.

### Server cases

A server case has `kind: 'server'` and `async run(t)` instead of `steps`. `t` is a ServerTest (`e2e/runner/server.mjs`). The runner gives the case its own fake account, filled from `setup`, and checks `expect.requests`, `expect.state` and the checks every case gets once `run(t)` returns.

| Member | What |
| --- | --- |
| `t.workflow(wf)` | Registers an n8n workflow (its JSON: `nodes`, `connections`, optional `id`, `name`, `settings`, `pinData` and `staticData`), inactive, and returns its id at once, while n8n saves it in the background. It refuses nodes that run code in n8n's task runner (Code, AI Transform, Code Tool, code sorting), because server cases don't wait for the runner's network guard. |
| `await t.credential(type = 'resendApi', data)` | Creates an n8n credential and returns `{ id, name }`, as a node's `credentials` entry takes it. By default a `resendApi` credential holding the account's API key for the node. |
| `await t.activate()` / `await t.deactivate()` | Publishes, or unpublishes, every registered workflow and waits until n8n has (at most 10 s each). An active Resend Trigger registers its webhook with the fake. |
| `await t.postSigned(path, { type, data, secret, tamper })` | POSTs a Svix-signed `{ type, created_at, data }` to `/webhook/<path>` (or to `path` when it starts with `/`), as Resend would deliver it. `secret` defaults to the signing secret of the account's webhook pointing there. `tamper: 'signature'`, `'body'` or `'timestamp'` (past Svix's 5-minute tolerance) sends a bad one. Returns n8n's `Response`. |
| `await t.waitForExecution(id, { timeoutMs = 10000 })` | The workflow's next finished execution, after the one it returned last: `{ id, status, steps, error? }`, where `steps` maps each node name to `{ items, error? }`. Both `error` objects are n8n's decoded error `{ message, description?, httpCode?, itemIndex?, name?, wraps? }` (top-level `execution.error` also has `node?` for the failing node): notice it uses `httpCode`, with no `statusCode`, unlike `expect.steps[x].error`. It fails the case when none comes in time. |
| `await t.executions(id)` | Every execution of the workflow so far: `[{ id, status, finished }]`, `finished` being `1` or `0`. |
| `t.waitPollMs()` | How often n8n looks for waiting executions to resume: 500 ms in e2e (n8n's own is 60 s). A case error when the patch didn't apply. |
| `t.sentEmails()` | Copies of the account's sent emails, settled to its clock. |
| `await t.open(url, { userAgent, method, form })` | Opens a loopback URL as a person's browser would, such as a link in a sent email: GET, or POST with `form` fields; it doesn't follow redirects and sends no user agent unless given. Any other URL throws without connecting. Returns the `Response`. |
| `await t.call(method, path, body)` | Calls the fake API as the case, not the node: `{ status, body, headers }`. In `expect.requests`, these requests have `step: CASE_CALL_STEP`; an entry without `step` doesn't see them. |
| `t.check(actual, expected, what)` | Matches as `expect` does and fails the case with `<what> differs at <path>` and a diff. Its matchers must be synchronous. |
| `t.settle()` / `await t.whenDelivered()` | Plays what the account's clock passed / waits until its webhook deliveries are done. |
| `t.fake`, `t.account` | The fake and the case's account. |
| `t.n8nUrl` | n8n's URL as its webhooks see it, `http://localhost:<port>`. |
| `t.id` | A name unique in the run (`e2e-c<n>`), for webhook paths. |
| `t.expect(actual, expected)` | The matcher itself: the list of differences, empty when it matches. |

`run(t)` must finish within 30 s, or the case is a case error: `run() did not finish within 30 s`. The runner then stops the case: every `t.*` call that waits or calls out (all but `t.check`, `t.expect` and `t.waitPollMs`) fails, those under way too, and the calls to n8n under way are aborted, so a case that runs on ends at its next call. The runner waits up to 5 s more for `run(t)` to end (or adds `, and was still running 5 s after the runner stopped it`), and each workflow n8n hadn't registered by the stop is a case error too. Once `run(t)` ends, the runner waits up to 10 s for workflow registrations still under way; one still going after that is a case error. A failed `t.check`, a failed `node:assert` assertion or a ServerTest wait that runs out fails the case with kind `server`; any other error thrown is a case error. A server case can't have `credential`, `steps`, `nodeVersion`, `expect.steps`, `expect.execution` or `fromStep`: check what n8n did inside `run(t)`.

When checking a step or execution error returned by `t.waitForExecution`, check `httpCode` (not `statusCode`, which is only in workflow cases' `expect.steps[x].error` view and would be `undefined` here):

```js
const execution = await t.waitForExecution(workflowId);
t.check(
  execution.error,
  { httpCode: 422, node: 'Send email', message: 'Validation Error (422)' },
  'the execution error',
);
```

This one uses every part of the API. `triggerWorkflow` (a Resend Trigger with a NoOp after it), `expectExecutions` (fails unless the workflow has that many executions, still 1 s later), `FROM` and `TRIGGER` come from `trigger/_common.mjs`:

```js
import { any, CASE_CALL_STEP } from '../_helpers.mjs';
import {
  expectExecutions,
  FROM,
  TRIGGER,
  triggerWorkflow,
} from '../trigger/_common.mjs';

export default {
  name: 'trigger: a signed event runs an active Trigger workflow',
  kind: 'server',
  async run(t) {
    const path = `${t.id}-example`;
    const workflowId = t.workflow(
      triggerWorkflow({
        parameters: { webhookSetup: 'automatic', path, events: ['email.sent'] },
        credentials: { resendApi: await t.credential() },
      }),
    );
    await t.activate();
    const res = await t.postSigned(path, {
      type: 'email.sent',
      data: { email_id: 'e2e' },
    });
    t.check(res.status, 200, "n8n's answer");
    const execution = await t.waitForExecution(workflowId);
    t.check(
      execution,
      {
        status: 'success',
        steps: { [TRIGGER]: { items: [{ type: 'email.sent' }] } },
      },
      'the execution',
    );
    await expectExecutions(t, workflowId, 1);
    t.check(
      await t.executions(workflowId),
      [{ id: any('number'), status: 'success', finished: 1 }],
      'the executions',
    );
    const list = await t.call('GET', '/webhooks');
    t.check(
      list,
      {
        status: 200,
        body: { data: [{ endpoint: `${t.n8nUrl}/webhook/${path}` }] },
      },
      'the webhooks',
    );
    const sent = await t.call('POST', '/emails', {
      from: FROM,
      to: ['delivered@resend.dev'],
      subject: 'Hi',
      html: '<p>Hi</p>',
    });
    t.check(sent.status, 200, 'the send');
    t.check(
      t.sentEmails().map((email) => email.subject),
      ['Hi'],
      'the outbox',
    );
    const health = await t.open(`${t.n8nUrl}/healthz`);
    t.check(health.status, 200, "n8n's health check");
    await t.deactivate();
  },
  expect: {
    requests: [
      // The node's requests: the Trigger registering and removing its webhook.
      { method: 'POST', path: '/webhooks', count: 1 },
      { method: 'DELETE', path: '/webhooks/{webhook_id}', count: 1 },
      // The case's own calls.
      { step: CASE_CALL_STEP, method: 'GET', path: '/webhooks', count: 1 },
      { step: CASE_CALL_STEP, method: 'POST', path: '/emails', count: 1 },
    ],
  },
};
```

The Trigger cases in `trigger/` and the Send and Wait cases in `send-and-wait/` show the rest: saved workflows from older node versions (`staticData`), signing secrets, rotation, and opening the links in a Send and Wait email with `t.sentEmails()` and `t.open()`.

### Before you commit a case

- It passes alone (`--only`), and the full suite still passes.
- `pnpm test` passes (it loads every case file).
- Every step that fails has an expected `error`, and the expectations check the values that matter: ids with `fromStep`, request bodies, statuses.
- A node bug has a `knownIssue` with a `match` that matches only its failure.
- If you changed the fake, `pnpm test` covers it (section 5).

## 5. Adding fake behavior

### How the fake answers

Each request goes through this pipeline (`e2e/fake/engine.mjs`):

1. **Authentication.** The bearer token names the account and the step. A missing one gets 401 `missing_api_key` and an unknown one 400 `validation_error`; a sending key gets 401 `restricted_api_key` outside sending.
2. **Route.** The method and path pick the spec operation, such as `GET /topics/{id}`; an unknown route gets a 404.
3. **Request check.** The path, query and body are checked against the spec. A violation gets 422 `validation_error` and fails the case as a `spec` failure.
4. **Hooks** (`hooks.mjs`): faults, then the rate limit, then idempotency (`Idempotency-Key`, replays carrying `idempotent-replayed: true`).
5. **The handler.** The operation's override, when its area has one; otherwise a generic handler picked by the route's shape (list, create, get, update, delete, link, unlink, action), which stores objects in the account's store and builds answers from the spec's schemas.
6. **Response check.** The answer is checked against the spec. A violation is a bug in the fake: it goes to `fakeViolations` in report.json and to "Fake response violations (bugs in the fake)" in report.md, and fails the run (exit 1) in both default and chaos runs.
7. **Record.** The request, the answer and their violations are recorded for the case's checks.

A generic handler only knows the spec's shapes. Where Resend does more (checks a field, computes a value, has a side effect, emits an event, answers an error its docs describe), the area's override does it.

### Overrides

Each area has a module, `e2e/fake/overrides/<area>.mjs`, combined in `e2e/fake/overrides/index.mjs` (`AREAS`). A module exports:

- `overrides`: handlers keyed by spec operation, `'METHOD /template'` exactly as the spec has it. A key the spec doesn't have stops the fake from starting (exit 2 for `pnpm test:e2e`, and unit tests that call `createFake` fail). To list the keys (147 operations):

  ```bash
  node -e "import('./e2e/spec/load.mjs').then(({ loadSpec }) => console.log(loadSpec().operations.map((o) => o.key).join('\n')))"
  ```

- `seed(account, setup, { newId, spec })` and `setupKeys`, when the area takes `setup` keys. Two areas can't claim one operation or one setup key.

A handler is `(ctx) => ({ status, headers, body })`, or a promise of one. `ctx` has:

| Field | What |
| --- | --- |
| `account`, `store`, `clock` | The account, its store (`store.collection(path)`, a Map by id) and its clock. |
| `params`, `query`, `body`, `headers` | The request: path parameters by spec name, the query (`limit` capped by `pageSize`), the parsed body, the headers. |
| `route`, `record` | The matched route and the request's record. |
| `fill(schema, seed)` | Builds a value for a spec schema. |
| `generic({ params })` | The generic handler's answer, for an override that only adds to it. |
| `emit(type, data, { at })` | Adds an event to `account.events` and delivers it to the account's webhooks; `at` backdates it. |
| `fakeError(status, name, message)` | An error answer with Resend's body, `{ statusCode, name, message }`. |
| `fake` | The fake itself. |

Helpers: `reply(status, body)` and `listReply(query, items, view)` (`overrides/contacts-store.mjs`) build answers; `notFound(message)`, `validationError(message)` and `oauthError(status, error, description)` (`e2e/fake/errors.mjs`) build errors as Resend's errors page has them. Before reading or changing contacts, topics, segments, broadcasts or automation runs, call `settleContacts(account, ctx)` (`overrides/settle.mjs`), so imports, broadcasts and runs the clock passed have happened. `settleEmails(account, ctx)` (`overrides/outbox.mjs`) and `settleDomains(account, ctx)` (`overrides/domains-store.mjs`) do the same for scheduled emails and domain checks, and `settleAccount(account, ctx)` does everything.

A real override, from `e2e/fake/overrides/oauth.mjs`:

```js
/**
 * Revokes a grant, which stays listed with `revoked_at` set; one that
 * doesn't exist or was revoked already is a 404 (the docs).
 */
'DELETE /oauth/grants/{oauth_grant_id}'(ctx) {
  const grant = ctx.store.collection(GRANTS).get(ctx.params.oauth_grant_id);
  if (!grant || grant.revoked_at !== null) {
    // unverified: the message.
    return notFound('OAuth grant not found');
  }
  grant.revoked_at = ctx.clock.iso();
  grant.revoked_reason = 'revoked_from_api';
  return reply(200, {
    object: 'oauth_grant',
    id: grant.id,
    revoked_at: grant.revoked_at,
    revoked_reason: grant.revoked_reason,
  });
},
```

### Marking what isn't verified

Base the fake's behavior on Resend's API reference and its errors page. Where the docs don't say and you had to choose, mark the choice with a `// unverified: <what was assumed>` comment, as above. Those comments are the list of things to check against the real API one day.

### Testing a change to the fake

Test overrides in `tests/e2e/fake-<area>.test.mjs`, through `fake.handle`, without n8n:

```js
import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec } = loadSpec();

describe('DELETE /oauth/grants/{oauth_grant_id}', () => {
  it('revokes a grant, which a second revoke cannot find', async () => {
    const fake = createFake({ spec });
    const account = fake.createAccount({
      oauthGrants: [{ id: 'grant-1', client: { name: 'Resend CLI' } }],
    });
    fake.registerKey('re_test_0001', { account });
    const call = (method, url) =>
      fake.handle({
        method,
        url,
        headers: { authorization: 'Bearer re_test_0001' },
      });

    const res = await call('DELETE', '/oauth/grants/grant-1');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      revoked_at: '2026-01-15T10:00:00.000Z',
      revoked_reason: 'revoked_from_api',
    });
    expect((await call('DELETE', '/oauth/grants/grant-1')).status).toBe(404);
    expect(fake.violations).toEqual([]);
  });
});
```

`fake.handle` takes a body as a `Buffer`, with a `content-type` header. `tests/e2e/fake-all-operations.test.mjs` calls every operation in the spec through the fake and fails on any answer that breaks the spec, so run `pnpm test` after any change to the fake.

### When the spec is wrong: overlay entries

When the pinned spec rejects a request Resend accepts, or allows something Resend doesn't, don't loosen the fake's checks: correct the spec with an entry in `e2e/spec/overlay.json`. Every entry needs a `reason` with the evidence, such as a quote from Resend's docs, and a `link` when there is one:

```json
{
  "op": "replace",
  "path": "/paths/~1automations/get/parameters/0/schema/enum",
  "value": ["enabled", "disabled", "draining"],
  "reason": "Resend lists Automations by status enabled, disabled or draining (its list docs: \"A draining Automation was stopped with Stop new runs in the dashboard: it starts no new runs, and its runs in progress continue until they finish\"). The pinned spec leaves draining out of the status filter.",
  "link": "https://resend.com/docs/api-reference/automations/list-automations"
}
```

- `op` is `add` (for a path that doesn't exist yet), `replace`, `remove` or `merge` (deep-merges objects, replaces arrays).
- `path` is a JSON pointer into the spec: `/` inside a key is `~1`, `~` is `~0`.
- The fake applies the overlay when it starts, so an entry changes both what requests may send and what answers must hold.
- `tests/e2e/overlay.test.mjs` checks that every entry applies to the pinned spec.

## 6. Coverage and the maps

Every run but a chaos run works out what the cases covered, at the end of report.md under "Coverage" (also printed when a run passes) and in report.json as `coverage`. A full run gives, today:

```
Coverage: 138/139 operations passing, 1 known, 0 uncovered, 0 failing
Known issue only: email/sendAndWait
Spec endpoints hit: 139/147
Spec endpoints not hit: GET /api-keys, POST /api-keys, PATCH /api-keys/{api_key_id}, DELETE /api-keys/{api_key_id}, GET /audiences, POST /audiences, GET /audiences/{id}, DELETE /audiences/{id}
```

- `coverage.operations` has every node operation at the latest node version: `{ resource, operation, label, status, cases }`. `status` picks the highest rank among cases that ran the operation: `passing` (a `passed` or `fixed-known-issue` case ran it), then `known` (a `known-issue` case ran it; `known` outranks `failing`), then `failing` (only `failed` or `case-error` cases ran it), and `uncovered` when no case did. A clock step doesn't count, and a server case counts the operations of the workflows it registered.
- `coverage.endpoints` has every spec operation: `{ key, tag, status, cases }`, `status` being `hit` when the node's requests in a passed or known-issue case reached it. A server case's own `t.call` requests don't count.
- After `--only` or `--rerun-failed`, the run says `Coverage (partial run)` and report.json has `partial: true`.

A new case for an operation that is `uncovered`, or covered only by a known issue, is the most useful kind.

`pnpm coverage:map` draws the two maps the root README shows:

- `.github/media/api-coverage.svg`: which spec endpoints the node calls, from the node's source (`node scripts/node-endpoints.mjs` lists them, with the file that calls each).
- `.github/media/test-coverage.svg`: which node operations the suite passes, from the newest full default run in `e2e/.runs/` (not `--only`, `--rerun-failed`, `--chaos`, a stopped run or one with an unhandled rejection). Without such a run it writes the API map only.

Its options: `--api-only` (the API map only), `--out <dir>` (where to write) and `--runs <dir>` (where to look for runs). The same data always gives the same SVG bytes, so a map changes in git only when coverage changed. To refresh the test map after changing cases, run the full suite, then `pnpm coverage:map`.

## 7. Chaos mode

`pnpm test:e2e --chaos [--seed <n>] [--rounds <n>]` looks for places where the node crashes or loses data on answers Resend may give but the cases don't. The fake bends its successful answers within what the spec allows: each change is checked against the response schema and undone if it breaks it, and `id` and `object` are never changed.

Each round runs every workflow case once in one mode. Round `r` of seed `s` uses seed `s + r` and the mode `MODES[(s + r) % 7]`:

| # | Mode | What the fake does |
| --- | --- | --- |
| 0 | `dropOptional` | leaves out optional fields |
| 1 | `nulls` | sets fields to `null` where the schema allows it |
| 2 | `extraFields` | adds unknown fields to every object |
| 3 | `emptyLists` | empties lists |
| 4 | `tinyPages` | answers each list route's first 3 pages with 1 item each |
| 5 | `longStrings` | makes strings long and adds Unicode |
| 6 | `slow` | holds answers back up to 1.2 s |

So `--seed 1` (3 rounds: `nulls`, `extraFields`, `emptyLists`) and `--seed 4 --rounds 4` (`tinyPages`, `longStrings`, `slow`, `dropOptional`) cover all seven. They take about 90 s and 140 s.

A chaos run ignores the cases' expectations, which assume the usual answers, and server cases, which it skips. It judges each step instead:

- **`crash`**: the step failed without an HTTP status, so not with an API error. Exempt, and listed under "Not judged": an n8n expression error, an error the node raised from its parameters before sending anything, and the error the case itself expects at that step.
- **`dropped`**: the step succeeded, but a top-level key of the answer it got (of each item, for a list) is in none of its output items. An operation that reshapes its output on purpose is listed in `CHAOS_OUTPUT_TRANSFORMS` in `e2e/runner/chaos.mjs`, with the reason; its `dropped` findings are only reported, under "Reshaped output". Today that is `contactProperties/update` only.

The run exits 0 only when every case run passed: no finding outside `CHAOS_OUTPUT_TRANSFORMS`, no case error, no blocked request that failed the run, no fake response violations, no unhandled rejections, and the run wasn't stopped. Each finding in report.md shows the step and operation, the round, seed and mode, the request, the bent answer, what chaos changed, the step's output, and the command that reruns just that case and round:

```bash
pnpm test:e2e --chaos --seed <seed of the round> --rounds 1 --only <case file>
```

A finding is a node bug unless the node reshapes that output on purpose; then add the operation to `CHAOS_OUTPUT_TRANSFORMS` with a comment that says why.

## 8. Keeping the spec current

`e2e/spec/resend.json` is a pinned copy of `resend.json` from [resend/resend-openapi](https://github.com/resend/resend-openapi), and `e2e/spec/source.json` says which commit and version it is. `pnpm spec:update` refreshes it:

1. It downloads the newest `resend.json` from GitHub (besides n8n's one-time install from npm, this is the only network code in the e2e work, and it isn't part of the test suite).
2. It applies `overlay.json` to the new spec. If any entry fails (its target is gone, or upstream now defines a different value where an `add` would go), it lists them and exits 1 without changing anything.
3. It writes `resend.json` and `source.json`, and prints a report: the operations added, removed and changed (comparing both specs with the overlay applied), and the overlay entries that are now redundant because upstream made the same fix.
4. It redraws the API coverage map (`pnpm coverage:map --api-only`).

Then:

- If it stopped on failed entries, read the new spec where each one points, rewrite the entry or drop it (its `reason` says what it corrected), and run `pnpm spec:update` again.
- Remove the redundant entries it listed.
- Run `pnpm test`: the fake's self-check calls every operation of the new spec, and `tests/e2e/spec-pin.test.mjs` checks `source.json` against the spec.
- Run `pnpm test:e2e`: any fake answer that the new spec rejects fails the run (exit 1) and shows under "Fake response violations (bugs in the fake)" alongside any case failures.
- For an added operation, add fake behavior if the generic handler isn't enough (section 5). Until the node calls it in a passing case, the coverage lists it under "Spec endpoints not hit".
- Commit `resend.json`, `source.json`, `overlay.json` and the API map together.
