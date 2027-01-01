<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/media/header-dark.png">
    <img src=".github/media/header-light.png" alt="n8n + Resend" width="100%">
  </picture>
</h1>

<p align="center">
	<img alt="NPM Version" src="https://img.shields.io/npm/v/n8n-nodes-resend">
	<img alt="GitHub License" src="https://img.shields.io/github/license/resend/n8n-nodes-resend">
	<img alt="NPM Downloads" src="https://img.shields.io/npm/dm/n8n-nodes-resend">
	<img alt="NPM Last Update" src="https://img.shields.io/npm/last-update/n8n-nodes-resend">
	<img alt="Static Badge" src="https://img.shields.io/badge/n8n-2.7.0-EA4B71?logo=n8n">
</p>

<p align="center">
  <a href="#installation">Installation</a> |
  <a href="#credentials">Credentials</a> |
  <a href="#human-in-the-loop">Human in the Loop</a> |
  <a href="#resend-trigger">Resend Trigger</a> |
  <a href="#example-workflows">Examples</a> |
  <a href="#migrating-to-v300">Migrating to v3</a> |
  <a href="#development">Development</a>
</p>

---

The official [Resend](https://resend.com) node for [n8n](https://n8n.io). Send emails, manage contacts, segments and broadcasts, set up domains, and start workflows when something happens in Resend.

![Resend API coverage](.github/media/api-coverage.svg)

## Installation

1. In n8n, open a workflow and open the nodes panel (**+** or **Tab**).
2. Search for **Resend** and select **Install**.

## Credentials

The **Resend** node works with either of these:

- **Resend OAuth2 API** (recommended): add the credential and click **Connect my account**. That's all, because n8n registers itself with Resend. If the button doesn't work, update n8n, since this needs its newer OAuth2 support, or use an API key instead.
- **Resend API**: create an API key in the [Resend dashboard](https://resend.com/api-keys) and paste it into the credential. Then set the node's **Authentication** to **API Key**.

The **Resend Trigger** has its own setup, described in [Resend Trigger](#resend-trigger).

## Human in the Loop

**Email → Send and Wait for Response** sends an email and pauses the workflow until the recipient answers, with approval buttons or a short form for a free-text reply. Set **Limit Wait Time** to stop waiting after a while.

You'll also find it in the nodes panel under **Human in the Loop → Resend**.

## Resend Trigger

The **Resend Trigger** starts a workflow when Resend sends an event, such as an email being delivered or bounced, or a contact changing. It verifies each request's signature before starting the workflow. See Resend's [event types](https://resend.com/docs/dashboard/webhooks/event-types).

Set **Webhook Setup** to one of these:

- **Automatic** (the default): choose a **Resend API** credential. n8n creates the webhook in Resend when you activate the workflow, and deletes it when you deactivate it.
- **Manual**: add the trigger's webhook URL in the [Resend dashboard](https://resend.com/webhooks) yourself. Then copy the webhook's signing secret, which starts with `whsec_`, into a **Resend Webhook Signing Secret** credential.

To switch a trigger from Automatic to Manual, deactivate the workflow first, so n8n deletes the webhook it created. Otherwise that webhook stays in Resend and you need to delete it in the [Resend dashboard](https://resend.com/webhooks).

## Example workflows

[`examples/`](examples) has 10 ready-to-import workflows for common jobs, such as recovering failed Stripe payments, answering support email in Resend Inbox and sending a weekly newsletter after an editor approves it. Each one explains its setup in sticky notes on the canvas.

## Limitations

- An email can be up to 40 MB, attachments included.
- Scheduled emails can't have attachments.

## Migrating to v3.0.0

v3.0.0 has breaking changes. Existing Resend nodes show a notice linking here; new nodes don't.

| Change | What to do |
| --- | --- |
| **Workflow** resource renamed to **Automation** | Select **Automation**, pick the operation again, re-enter the ID in **Automation ID**. **List Run Steps** / **Get Run Step** are gone; use **Get Run**. |
| **Tracking Domain** operations removed | Use the **Tracking Subdomain** option on **Domain → Create / Update**. |
| List operations (e.g. **Contact → List**) run once per execution, not once per input item | If you need one result set per input item, put the node in a **Loop Over Items**. Lists that take an ID (e.g. **Segment → List Contacts**) still run per item. |
| **Automation → List Runs** returns up to 50 runs | Turn on **Return All** to get every run. |

## Development

Requires [Node.js 26](https://nodejs.org/) (the version in `.nvmrc`, which CI uses) and [pnpm 12.26+](https://pnpm.io/) (`corepack enable` recommended). Node.js 24 works for building, linting and the unit tests, but `pnpm test:e2e` runs n8n on a Node.js 26 binary (see [e2e/README.md](e2e/README.md#what-you-need)).

```bash
git clone https://github.com/resend/n8n-nodes-resend.git
cd n8n-nodes-resend
pnpm install
pnpm run build
pnpm run lint
pnpm test
```

- `pnpm run scan` runs n8n's community package scanner, which has to pass for n8n to verify the node. CI runs it on every pull request and before publishing, so a release can't go out while it fails.
- `pnpm test:e2e` runs the node in a real, local n8n against a fake Resend API built from Resend's OpenAPI spec. It never contacts Resend, and it runs n8n on Node.js 26, as n8n's Docker images do. See the [e2e guide](https://github.com/resend/n8n-nodes-resend/blob/main/e2e/README.md).

![Test coverage](.github/media/test-coverage.svg)

## License

[MIT](LICENSE.md)

<p align="center">
  <a href="https://github.com/resend/n8n-nodes-resend">GitHub</a> |
  <a href="https://github.com/resend/n8n-nodes-resend/issues">Issues</a> |
  <a href="https://resend.com/docs">Resend Docs</a>
</p>
