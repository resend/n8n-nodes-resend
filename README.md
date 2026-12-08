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
  <a href="#migrating-to-v300">Migrating to v3</a> |
  <a href="#credentials">Credentials</a> |
  <a href="#human-in-the-loop">Human in the Loop</a> |
  <a href="#trigger-events">Trigger Events</a> |
  <a href="#limitations">Limitations</a> |
  <a href="#development">Development</a>
</p>

---

The official node for [n8n](https://n8n.io) that integrates with the [Resend](https://resend.com) API. Send emails, manage contacts, handle domains, and receive webhooks.

## API Coverage

> [!WARNING]
> Audiences are deprecated in favor of Segments and won't be supported in this node. Please use Segments for contact grouping and targeting.

![Resend API coverage](.github/media/api-coverage.svg)

The table below shows which endpoints are currently implemented:

<details>
<summary><strong>All operations</strong></summary>

| API Resource           | Endpoint              | Status | Operations                                                                                                                                                |
| ---------------------- | --------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Account**            | `/oauth`, `/usage`    | ✅ Full | Get Usage, Disconnect (OAuth2 credential only), List Grants, Revoke Grant                                                                                 |
| **Email**              | `/emails`             | ✅ Full | Send, Send Batch, Send and Wait, List, Get, Update, Cancel, Share, Get Metrics, List Attachments, Get Attachment                                          |
| **Receiving Emails**   | `/emails/receiving`   | ✅ Full | List, Get, List Attachments, Get Attachment                                                                                                               |
| **Domains**            | `/domains`            | ✅ Full | Create, List, Get, Update, Delete, Verify (with Forge scope), Claim, Get Claim, Verify Claim, Enable Forge; tracking subdomain via Create/Update          |
| **Templates**          | `/templates`          | ✅ Full | Create, List, Get, Update, Delete, Publish, Duplicate                                                                                                     |
| **Contacts**           | `/contacts`           | ✅ Full | Create, List, Get, Update, Delete, Add to Segment, List Segments, Remove from Segment, Get Topics, Update Topics, Create Import, List Imports, Get Import |
| **Broadcasts**         | `/broadcasts`         | ✅ Full | Create, List, Get, Update, Delete, Send, Cancel, Duplicate, List Clicked Links, List Recipients                                                           |
| **Segments**           | `/segments`           | ✅ Full | Create, List, Get, Update, Delete, List Contacts, Get Metrics                                                                                             |
| **Suppressions**       | `/suppressions`       | ✅ Full | Create, List, Get, Delete, Batch Add, Batch Remove                                                                                                        |
| **Topics**             | `/topics`             | ✅ Full | Create, List, Get, Update, Delete                                                                                                                         |
| **Contact Properties** | `/contact-properties` | ✅ Full | Create, List, Get, Update, Delete                                                                                                                         |
| **Webhooks**           | `/webhooks`           | ✅ Full | Create, List, Get, Update, Delete, Rotate Signing Secret, List Events, Get Event, Replay Event, List Event Attempts                                       |
| **Events**             | `/events`             | ✅ Full | Create, List, Get, Update, Delete, Send                                                                                                                   |
| **Inboxes**            | `/inboxes`            | ✅ Full | Create, List, Get, Update, Delete, Get Agent Settings, Update Agent Settings, Create Label, List Labels, Update Label, Delete Label                           |
| **Inbox Threads**      | `/inboxes/{id}/threads` | ✅ Full | List, Search, Get, Update, Delete, Add Labels, Set Labels, Remove Label, List Emails, Get Email, Reply, Forward                                                 |
| **Inbox Drafts**       | `/inboxes/{id}/drafts` | ✅ Full | Create, List, Get, Update, Delete, Send                                                                                                                       |
| **Automations**        | `/automations`        | ✅ Full | Create, List, Get, Update, Delete, Duplicate, Stop, List Runs, Get Run, Cancel Run                                                                        |
| **Logs**               | `/logs`               | ✅ Full | List, Retrieve                                                                                                                                            |

</details>

## Migrating to v3.0.0

v3.0.0 has breaking changes. Existing Resend nodes show a notice linking here; new nodes don't.

| Change | What to do |
| --- | --- |
| **Workflow** resource renamed to **Automation** | Select **Automation**, pick the operation again, re-enter the ID in **Automation ID**. **List Run Steps** / **Get Run Step** are gone; use **Get Run**. |
| **Tracking Domain** operations removed | Use the **Tracking Subdomain** option on **Domain → Create / Update**. |
| List operations (e.g. **Contact → List**) run once per execution, not once per input item | If you need one result set per input item, put the node in a **Loop Over Items**. Lists that take an ID (e.g. **Segment → List Contacts**) still run per item. |
| **Automation → List Runs** returns up to 50 runs | Turn on **Return All** to get every run. |

## Installation

1. Make a new workflow or open an existing one
2. Open the nodes panel by selecting **+** or pressing **Tab**
3. Search for **Resend**
4. Select **Install** to install the node for your instance

## Credentials

This package uses three separate credentials:

### Resend OAuth2 API (recommended)

1. In n8n, go to **Credentials** > **Add credential** and search for **Resend OAuth2 API**
2. Click **Connect my account**

That's it! n8n registers itself as an OAuth client with Resend.

> [!NOTE]
> Dynamic Client Registration relies on OAuth2 support that's new in n8n core. If **Connect my account** doesn't work, make sure you're on a recent n8n version, or use the **Resend API** credential below instead.

### Resend API

1. Get your API key from [Resend Dashboard](https://resend.com/api-keys)
2. In n8n, go to **Credentials** > **Add credential**
3. Search for **Resend API** and paste your key

This credential is used by the main **Resend** node when **Authentication** is set to **API Key**.

### Resend Webhook Signing Secret

1. Create a webhook endpoint in your [Resend Dashboard](https://resend.com/webhooks)
2. Copy the signing secret (starts with `whsec_`)
3. In n8n, go to **Credentials** > **Add credential**
4. Search for **Resend Webhook Signing Secret** and paste your secret

This credential is used exclusively by the **Resend Trigger** node for webhook signature verification. Each webhook endpoint in Resend has its own unique signing secret.

## Human in the Loop

The **Send and Wait for Response** operation enables human-in-the-loop workflows. Send an email and pause the workflow until the recipient responds via approval buttons or a form.

### Features

- **Approval Workflows**: Send emails with Approve/Decline buttons for quick decisions
- **Free Text Responses**: Collect text input via a response form
- **Configurable Wait Time**: Set a timeout or wait indefinitely
- **Secure Callbacks**: Responses use signed URLs for security

### How to Use

The workflow pauses at the email step and resumes automatically once the recipient clicks a button or submits the response form.

1. In the node panel, go to **Human in the Loop** > **Resend**
2. Or select **Email** resource > **Send and Wait for Response** operation

### Configuration Options

| Option                   | Description                                              |
| ------------------------ | -------------------------------------------------------- |
| **Response Type**        | Choose between Approval (buttons) or Free Text (form)    |
| **Approval Type**        | Single button (Approve only) or Double (Approve/Decline) |
| **Button Labels**        | Customize the button text                                |
| **Button Styles**        | Primary or Secondary styling                             |
| **Message Button Label** | Label for the form link button (Free Text mode)          |
| **Response Form Title**  | Title shown on the response form                         |
| **Limit Wait Time**      | Set a timeout for the wait period                        |

## Trigger Events

The **Resend Trigger** node receives webhooks for real-time email events. Signatures are automatically verified using Svix.

> [!NOTE]
> The trigger node requires the **Resend Webhook Signing Secret** credential (separate from the Resend API credential). See the [Credentials](#credentials) section for setup instructions.

For a full list of supported event types, see the [Resend Webhooks documentation](https://resend.com/docs/dashboard/webhooks/event-types).

## Limitations

- Maximum email size: 40MB (including attachments)
- Attachments not supported with scheduled emails

## Development

Requires [Node.js 22.13+](https://nodejs.org/) and [pnpm 12](https://pnpm.io/) (`corepack enable` recommended).

```bash
git clone https://github.com/resend/n8n-nodes-resend.git
cd n8n-nodes-resend
pnpm install
pnpm run build
pnpm run lint
pnpm run scan
```

`pnpm run scan` runs n8n's community package scanner (`@n8n/scan-community-package`) on the local source. It covers the checks that run before publishing, such as n8n's community node lint rules. CI runs it on every pull request and before publishing, and a release can't be published while it fails.

`pnpm test:e2e` runs the node in a real, local n8n against a fake Resend API built from Resend's OpenAPI spec. It never contacts Resend. It needs Node.js 24; see [e2e/README.md](https://github.com/resend/n8n-nodes-resend/blob/main/e2e/README.md).

![Test coverage](.github/media/test-coverage.svg)

`pnpm coverage:map` regenerates both maps. The test map needs a local full `pnpm test:e2e` run, which CI doesn't have, so CI can refresh only the API map (`pnpm coverage:map --api-only`).

npm provenance and attested-source checks only work on a published package. The publish workflow runs them on the new version right after it reaches npm. If they fail, the workflow fails, but the version is already published, and the fix has to ship in a new release.

## License

[MIT](LICENSE.md)

<p align="center">
  <a href="https://github.com/resend/n8n-nodes-resend">GitHub</a> |
  <a href="https://github.com/resend/n8n-nodes-resend/issues">Issues</a> |
  <a href="https://resend.com/docs">Resend Docs</a>
</p>
