# End-to-end tests

These tests run the node the way users run it. A real, local n8n loads the built package, the workflows in `e2e/workflows/` run against the real Resend API, and the Trigger and Send and Wait are driven over real webhooks.

They complement the unit tests in `tests/`. Unit tests check what the node sends. These check that n8n and Resend accept it and that the results are right.

```bash
pnpm test:e2e                          # everything
pnpm test:e2e --only contacts,topics   # workflows whose file name contains one of these
pnpm test:e2e --only trigger           # only the Trigger cases
pnpm test:e2e --only send-and-wait     # only the Send and Wait cases
pnpm test:e2e --no-trigger             # skip the cases that need a running n8n server
pnpm test:e2e --skip-build --keep      # reuse dist/, keep the n8n data folder for debugging
```

Each run writes `e2e/.runs/<run id>/`, which is git-ignored. It holds a log per workflow, `report.json` and, when the Trigger or Send and Wait cases run, the n8n server log (`n8n-server.log`). The command exits with 1 if any case fails.

## Setup

1. **A Resend account for testing.** The tests create, change and delete their own contacts, segments, topics, templates, broadcasts, webhooks, a throwaway domain and more. Everything they create has an `n8n-e2e-<run id>` prefix, and they only change or delete what they created themselves. Even so, use a test account, not production.

2. **Credentials.** Put them in `~/.config/n8n-nodes-resend-e2e/env` (mode 600) or pass them as environment variables:

   ```
   RESEND_API_KEY=re_...                 # full access
   RESEND_E2E_FROM=n8n-tests@example.com # sender on a domain verified in that account
   ```

   Emails only go to Resend's test addresses (`delivered@resend.dev` and friends).

3. **Node.js 24.** n8n 2.x needs it, and its native modules don't build on newer versions. If your default `node` is another version, set `E2E_NODE_BIN=/path/to/node24/bin/node`.

4. **n8n.** On the first run the runner installs `n8n@2.50.8` into `~/.cache/n8n-nodes-resend-e2e/`. That takes a few minutes. To use an existing install, set `E2E_N8N_DIR`; to test another version, set `E2E_N8N_VERSION`.

Only one run happens at a time per machine. A lock in `~/.config/n8n-nodes-resend-e2e/` serializes runs, so parallel runs don't hit the account's rate limit.

## What runs

- **`e2e/workflows/*.json`**: one or more workflows per resource. Each starts with a Manual Trigger, runs the operations against resources it creates, cleans them up, and ends with an `Assert` Code node that throws `assert: …` when a result is wrong. The runner imports them into a fresh n8n and runs each with `n8n execute`. You can also import them into your own n8n to look at them: create a Resend API credential and replace the `__E2E_…__` placeholders.
- **Trigger** (in `run.mjs`): saved v1 and v1.1 Resend Trigger workflows, including setups from older versions of the node, are activated in a running n8n and called with Svix-signed webhooks. The run checks the HTTP status of each call.
- **Send and Wait** (in `run.mjs`): workflows send a real approval or free-text email. The runner fetches that email from Resend, follows the link in it, and checks that the workflow resumed with the right data. It also checks that several input items send exactly one email.

Placeholders the runner replaces in workflow files:

| Placeholder | Value |
| --- | --- |
| `__E2E_PREFIX__` | `n8n-e2e-<run id>`, put in every name the workflow creates |
| `__E2E_FROM__` | `RESEND_E2E_FROM` |
| `__E2E_DOMAIN__` | the domain of `RESEND_E2E_FROM` |
| `__E2E_TEST_DOMAIN__` | `<prefix>.<domain>`, for domain create/delete tests |
| `__E2E_RUN__` | the run id |

Resend nodes in these workflows use the credential id `e2eResendApi0001` and `"authentication": "apiKey"`. The runner creates that credential from `RESEND_API_KEY`.

## Writing a new workflow

Copy `workflows/topics.json`:
- Give it a unique 16-character `id`.
- Put `__E2E_PREFIX__` in every name.
- Reference created ids with resource locators in `id` mode (`={{ $('Create x').first().json.id }}`).
- Run the delete steps before the `Assert` node.
- Never update or delete anything the workflow didn't create.

After every run, the runner also deletes anything still carrying that run's prefix (and cancels its scheduled emails), so a workflow that fails before its delete steps doesn't leave resources behind. It lists what it removed, or couldn't remove, at the end of the run.

## Known limits

- **Email quota.** The email, broadcast, template, event and Send and Wait workflows send real emails to `@resend.dev` addresses. They count toward the account's daily sending quota (100 a day on the free plan). A full run sends a few dozen, so two full runs a day can hit it, and later email steps then fail with a quota error.
- **Domain limit.** `domains-lifecycle` creates a throwaway domain. If the account is at its plan's domain limit, the workflow checks for that error and passes as skipped. Free a domain slot to run its create, get, update, verification request and delete checks. A successful verification is never covered: the throwaway domain has no DNS records, so it stays unverified.
- **Received emails.** `receiving-emails` only runs read-only checks on received emails that already exist. On an account with none, it covers only the error paths.
- **Not covered:** Account → Disconnect and Revoke Grant, because they revoke real OAuth access.
