import type {
  INodeType,
  INodeTypeDescription,
  IWebhookFunctions,
} from 'n8n-workflow';
import { NodeConnectionTypes } from 'n8n-workflow';
import * as account from './actions/account';
import * as automations from './actions/automation';
import * as broadcasts from './actions/broadcast';
import * as contacts from './actions/contact';
import * as contactProperties from './actions/contactProperty';
import * as domains from './actions/domain';
import * as email from './actions/email';
import * as events from './actions/event';
import * as inboxes from './actions/inbox';
import * as inboxDrafts from './actions/inboxDraft';
import * as inboxThreads from './actions/inboxThread';
import * as logs from './actions/log';
import * as receivingEmails from './actions/receivingEmail';
import { router } from './actions/router';
import * as securityChecks from './actions/securityCheck';
import * as segments from './actions/segment';
import * as suppressions from './actions/suppression';
import * as templates from './actions/template';
import * as topics from './actions/topic';
import * as webhooks from './actions/webhook';
import {
  getBroadcasts,
  getBroadcastsListSearch,
  getContactProperties,
  getContactPropertiesListSearch,
  getContacts,
  getContactsListSearch,
  getDomains,
  getDomainsListSearch,
  getEmails,
  getEmailsListSearch,
  getInboxes,
  getInboxesListSearch,
  getInboxLabels,
  getInboxLabelsListSearch,
  getReceivedEmails,
  getReceivedEmailsListSearch,
  getSegments,
  getSegmentsListSearch,
  getSuppressions,
  getSuppressionsListSearch,
  getTemplates,
  getTemplatesListSearch,
  getTemplateVariables,
  getTemplateVariablesListSearch,
  getTopics,
  getTopicsListSearch,
  getWebhooks,
  getWebhooksListSearch,
} from './methods';
import {
  SEND_AND_WAIT_WAITING_TOOLTIP,
  sendAndWaitWebhook,
  sendAndWaitWebhooksDescription,
} from './utils/sendAndWait';

export class Resend implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Resend',
    name: 'resend',
    icon: {
      light: 'file:resend-icon-black.svg',
      dark: 'file:resend-icon-white.svg',
    },
    group: ['output'],
    version: [1, 2, 2.1],
    usableAsTool: true,
    description:
      'Send emails, manage contacts, create broadcasts, handle templates, domains, segments, topics, and webhooks using the Resend email platform',
    subtitle:
      '={{(() => { const resourceLabels = { account: "account", automations: "automation", broadcasts: "broadcast", contacts: "contact", contactProperties: "contact property", domains: "domain", email: "email", logs: "log", securityChecks: "security check", receivingEmails: "received email", inboxes: "inbox", inboxThreads: "inbox thread", inboxDrafts: "inbox draft", events: "event", segments: "segment", suppressions: "suppression", templates: "template", topics: "topic", webhooks: "webhook" }; const operationLabels = { retrieve: "get", sendBatch: "send batch", listAttachments: "list attachments", getAttachment: "get attachment", addToSegment: "add to segment", listSegments: "list segments", removeFromSegment: "remove from segment", getTopics: "get topics", updateTopics: "update topics", listRuns: "list runs", getRun: "get run", cancelRun: "cancel run", retryRun: "retry run", batchAdd: "batch add", batchRemove: "batch remove", listClickedLinks: "list clicked links", listRecipients: "list recipients", getMetrics: "get metrics", listGrants: "list grants", revokeGrant: "revoke grant", createImport: "create import", listImports: "list imports", getImport: "get import", getUsage: "get usage", rotateSigningSecret: "rotate signing secret", listEvents: "list events", getEvent: "get event", replayEvent: "replay event", listEventAttempts: "list event attempts", listFindings: "list findings", getAgent: "get agent settings", updateAgent: "update agent settings", createLabel: "create label", listLabels: "list labels", updateLabel: "update label", deleteLabel: "delete label", listEmails: "list emails", getEmail: "get email", addLabels: "add labels", setLabels: "set labels", removeLabel: "remove label" }; const resource = $parameter["resource"]; const operation = $parameter["operation"]; const resourceLabel = resourceLabels[resource] ?? resource; const operationLabel = operationLabels[operation] ?? operation; return operationLabel + ": " + resourceLabel; })() }}',
    defaults: {
      name: 'Resend',
    },
    credentials: [
      {
        name: 'resendOAuth2Api',
        required: true,
        displayOptions: {
          show: {
            authentication: ['oAuth2'],
          },
        },
      },
      {
        name: 'resendApi',
        required: true,
        displayOptions: {
          show: {
            authentication: ['apiKey'],
          },
        },
      },
    ],
    waitingNodeTooltip: SEND_AND_WAIT_WAITING_TOOLTIP,
    webhooks: sendAndWaitWebhooksDescription,
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    properties: [
      {
        displayName:
          'Resend 3.0 has breaking changes: Workflow is now Automation, Tracking Domain operations were removed, and list operations run once per execution. <a href="https://github.com/resend/n8n-nodes-resend#migrating-to-v300" target="_blank">See what to update</a>.',
        name: 'versionOneNotice',
        type: 'notice',
        default: '',
        displayOptions: {
          show: {
            '@version': [1],
          },
        },
      },
      {
        displayName: 'Authentication',
        name: 'authentication',
        type: 'options',
        options: [
          {
            name: 'API Key',
            value: 'apiKey',
            description: 'Manually paste a Resend API key',
          },
          {
            name: 'OAuth2 (Recommended)',
            value: 'oAuth2',
            description:
              'Sign in with your Resend account — n8n registers itself as an OAuth client automatically, no API key needed',
          },
        ],
        default: 'oAuth2',
      },
      {
        displayName: 'Resource',
        name: 'resource',
        type: 'options',
        noDataExpression: true,
        options: [
          {
            name: 'Account',
            value: 'account',
            description:
              'Get account usage and plan limits, or manage the connected OAuth2 account and its OAuth grants',
          },
          {
            name: 'Automation',
            value: 'automations',
            description:
              'Create, update, delete, duplicate, stop, or list automated email sequences and monitor runs (private alpha)',
          },
          {
            name: 'Broadcast',
            value: 'broadcasts',
            description:
              'Create, send, update, or delete email broadcasts to reach multiple contacts at once',
          },
          {
            name: 'Contact',
            value: 'contacts',
            description:
              'Add, update, delete, or list contacts (email subscribers) and manage their segment and topic memberships',
          },
          {
            name: 'Contact Property',
            value: 'contactProperties',
            description:
              'Create, update, delete, or list custom contact properties (metadata fields) for storing additional contact information',
          },
          {
            name: 'Domain',
            value: 'domains',
            description:
              'Add, verify, update, or delete sending domains for email authentication and deliverability',
          },
          {
            name: 'Email',
            value: 'email',
            description:
              'Send single or batch emails, retrieve sent emails, cancel scheduled emails, or manage email attachments',
          },
          {
            name: 'Event',
            value: 'events',
            description:
              'Create, send, retrieve, update, or delete events for triggering automations (private alpha)',
          },
          {
            name: 'Inbox',
            value: 'inboxes',
            description:
              'Create, update, delete, or list inboxes, manage their labels, and configure the inbox AI agent',
          },
          {
            name: 'Inbox Draft',
            value: 'inboxDrafts',
            description: 'Create, edit, and send unsent inbox drafts',
          },
          {
            name: 'Inbox Thread',
            value: 'inboxThreads',
            description:
              'Read, organize, reply to, and forward inbox conversation threads',
          },
          {
            name: 'Log',
            value: 'logs',
            description:
              'List and retrieve API request logs including request bodies, response bodies, and status codes',
          },
          {
            name: 'Receiving Email',
            value: 'receivingEmails',
            description:
              'List and retrieve received emails and their attachments from inbound email processing',
          },
          {
            name: 'Security Check',
            value: 'securityChecks',
            description:
              "List, get, and recheck the team's security checks, and list their findings",
          },
          {
            name: 'Segment',
            value: 'segments',
            description:
              'Create, update, delete, or list contact segments for grouping contacts based on criteria',
          },
          {
            name: 'Suppression',
            value: 'suppressions',
            description:
              'Add, remove, or list suppressed email addresses that Resend skips at send time to avoid hard bounces and spam complaints',
          },
          {
            name: 'Template',
            value: 'templates',
            description:
              'Create, update, publish, duplicate, or delete reusable email templates with dynamic variables',
          },
          {
            name: 'Topic',
            value: 'topics',
            description:
              'Create, update, delete, or list subscription topics for managing email preferences',
          },
          {
            name: 'Webhook',
            value: 'webhooks',
            description:
              'Create, update, delete, or list webhooks for receiving real-time notifications about email events',
          },
        ],
        default: 'email',
      },

      ...account.descriptions,
      ...automations.descriptions,
      ...email.descriptions,
      ...templates.descriptions,
      ...domains.descriptions,
      ...broadcasts.descriptions,
      ...segments.descriptions,
      ...suppressions.descriptions,
      ...topics.descriptions,
      ...contacts.descriptions,
      ...contactProperties.descriptions,
      ...webhooks.descriptions,
      ...receivingEmails.descriptions,
      ...events.descriptions,
      ...inboxes.descriptions,
      ...inboxThreads.descriptions,
      ...inboxDrafts.descriptions,
      ...logs.descriptions,
      ...securityChecks.descriptions,
    ],
  };

  methods = {
    loadOptions: {
      getBroadcasts,
      getContactProperties,
      getContacts,
      getDomains,
      getEmails,
      getInboxes,
      getInboxLabels,
      getReceivedEmails,
      getSegments,
      getSuppressions,
      getTemplateVariables,
      getTemplates,
      getTopics,
      getWebhooks,
    },
    listSearch: {
      getBroadcasts: getBroadcastsListSearch,
      getContactProperties: getContactPropertiesListSearch,
      getContacts: getContactsListSearch,
      getDomains: getDomainsListSearch,
      getEmails: getEmailsListSearch,
      getInboxes: getInboxesListSearch,
      getInboxLabels: getInboxLabelsListSearch,
      getReceivedEmails: getReceivedEmailsListSearch,
      getSegments: getSegmentsListSearch,
      getSuppressions: getSuppressionsListSearch,
      getTemplates: getTemplatesListSearch,
      getTemplateVariables: getTemplateVariablesListSearch,
      getTopics: getTopicsListSearch,
      getWebhooks: getWebhooksListSearch,
    },
  };

  webhook = async function (this: IWebhookFunctions) {
    return sendAndWaitWebhook.call(this);
  };

  execute = router;
}
