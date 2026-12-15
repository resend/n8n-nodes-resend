# Example workflows

Ready-to-import n8n workflows built with the Resend node. Each one explains its setup in sticky notes on the canvas.

## Import a workflow

1. Download the `.json` file.
2. In n8n, open a new workflow and select **⋯** > **Import from File**.
3. Follow the **Setup** steps in the yellow note at the top left.

Every workflow needs the Resend node (`n8n-nodes-resend`) and a domain [verified in Resend](https://resend.com/docs/dashboard/domains/introduction). Values you need to change are in the **Settings** node.

## Billing and sales

| Workflow | What it does | Also uses |
| --- | --- | --- |
| [Recover failed Stripe payments](stripe-failed-payment-recovery.json) | Emails a customer when a renewal fails and schedules two reminders. Cancels them when the invoice is paid. | Stripe, Data Tables |
| [Turn Stripe trials into paying customers](stripe-trial-lifecycle.json) | Keeps a Resend contact in sync with each trial and moves it between Segments. Emails before the trial ends, on conversion, and when it lapses. | Stripe |
| [Recover abandoned Shopify checkouts](shopify-abandoned-checkout.json) | Schedules three reminders with the cart and a checkout link. Cancels the ones still pending when the order comes in. | Shopify, Data Tables |
| [Send Cal.com booking reminders](calcom-booking-reminders.json) | Schedules reminders 24 hours and 1 hour before each booking, in the attendee's time zone, and a follow-up after it. Handles reschedules and cancellations. Bookings more than 30 days out get no reminders, because Resend schedules up to 30 days ahead. | Cal.com, Data Tables |

## Support and operations

| Workflow | What it does | Also uses |
| --- | --- | --- |
| [Answer support emails in Resend Inbox](ai-support-inbox.json) | Drafts replies to Inbox emails from people, using your knowledge base. Sends a reply when the category and its links allow it, and saves the rest as drafts for review. Moves spam to the Spam folder. | OpenAI |
| [Extract emailed invoices into Google Sheets](invoices-inbox-to-sheets.json) | Reads PDF invoices sent to your invoices address and adds or updates a row per invoice. | OpenAI, Google Sheets |

## Audience and deliverability

| Workflow | What it does | Also uses |
| --- | --- | --- |
| [Collect signups with double opt-in](double-opt-in-signup.json) | A signup form that creates an unconfirmed contact and sends a confirmation link. Confirming adds the contact to your Segment, and to a Topic if you set one. | n8n Forms |
| [Send a weekly newsletter from RSS feeds](rss-newsletter-with-approval.json) | Writes a newsletter from this week's articles, creates a Broadcast draft and sends it after an editor approves by email. | RSS, OpenAI |
| [Sync bounces and unsubscribes to HubSpot](hubspot-email-status-sync.json) | Writes the date of each bounce, complaint and unsubscribe to the HubSpot contact, one property per status. Alerts your team on complaints. | HubSpot |
| [Monitor bounce and complaint rates](deliverability-monitor.json) | Checks your Resend metrics every morning and emails the team when a rate is over its limit. | |

## Testing

`tests/examples.test.ts` checks every Resend node in these files against the node's current parameters, so a change to the node that breaks an example fails `pnpm test`. It also checks node references, connections and n8n's sticky note rules.
