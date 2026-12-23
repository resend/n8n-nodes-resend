import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { NodeApiError } from 'n8n-workflow';
import { describe, expect, it } from 'vitest';
import * as account from '../nodes/Resend/actions/account';
import * as automations from '../nodes/Resend/actions/automation';
import * as broadcasts from '../nodes/Resend/actions/broadcast';
import * as contacts from '../nodes/Resend/actions/contact';
import * as contactProperties from '../nodes/Resend/actions/contactProperty';
import * as domains from '../nodes/Resend/actions/domain';
import * as email from '../nodes/Resend/actions/email';
import * as events from '../nodes/Resend/actions/event';
import * as logs from '../nodes/Resend/actions/log';
import * as receivingEmails from '../nodes/Resend/actions/receivingEmail';
import * as securityChecks from '../nodes/Resend/actions/securityCheck';
import * as segments from '../nodes/Resend/actions/segment';
import * as suppressions from '../nodes/Resend/actions/suppression';
import * as templates from '../nodes/Resend/actions/template';
import * as topics from '../nodes/Resend/actions/topic';
import * as webhooks from '../nodes/Resend/actions/webhook';
import { createExecuteMock, type ParameterMap } from './helpers/context';

type ResourceExecute = (
  this: IExecuteFunctions,
  index: number,
  operation: string,
) => Promise<INodeExecutionData[]>;

interface RequestCase {
  resource: string;
  execute: ResourceExecute;
  operation: string;
  parameters?: ParameterMap;
  inputData?: INodeExecutionData[];
  response?: unknown;
  method: string;
  endpoint: string;
  body?: unknown;
  noBody?: boolean;
  qs?: unknown;
}

const csvBinary = (fileName = 'contacts.csv'): INodeExecutionData[] => [
  {
    json: {},
    binary: {
      data: {
        data: Buffer.from('email\nada@example.com').toString('base64'),
        mimeType: 'text/csv',
        fileName,
      },
    },
  },
];

const locator = (value: string) => ({ mode: 'id', value });
const listParameters = { returnAll: false, limit: 50 };
const listQuery = { limit: 50 };

const cases: RequestCase[] = [
  {
    resource: 'account',
    execute: account.execute,
    operation: 'listGrants',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/oauth/grants',
    qs: listQuery,
  },
  {
    resource: 'account',
    execute: account.execute,
    operation: 'revokeGrant',
    parameters: { oauthGrantId: 'grant 1' },
    method: 'DELETE',
    endpoint: '/oauth/grants/grant%201',
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'create',
    parameters: {
      segmentId: locator('seg_1'),
      broadcastFrom: 'news@example.com',
      broadcastSubject: 'Monthly update',
      broadcastHtml: '<p>Hi</p>',
      broadcastCreateOptions: {
        name: 'March',
        replyTo: 'reply@example.com',
        text: 'Hi',
        topicId: 'topic_1',
      },
    },
    method: 'POST',
    endpoint: '/broadcasts',
    body: {
      segment_id: 'seg_1',
      from: 'news@example.com',
      subject: 'Monthly update',
      html: '<p>Hi</p>',
      name: 'March',
      reply_to: 'reply@example.com',
      text: 'Hi',
      topic_id: 'topic_1',
    },
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'get',
    parameters: { broadcastId: locator('bc 1') },
    method: 'GET',
    endpoint: '/broadcasts/bc%201',
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'delete',
    parameters: { broadcastId: locator('bc_1') },
    method: 'DELETE',
    endpoint: '/broadcasts/bc_1',
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/broadcasts',
    qs: listQuery,
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'listClickedLinks',
    parameters: {
      ...listParameters,
      broadcastIdClickedLinks: locator('bc 1'),
    },
    response: { data: [] },
    method: 'GET',
    endpoint: '/broadcasts/bc%201/clicked-links',
    qs: listQuery,
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'listRecipients',
    parameters: {
      ...listParameters,
      broadcastIdRecipients: locator('bc 1'),
      recipientType: 'sent',
    },
    response: { data: [] },
    method: 'GET',
    endpoint: '/broadcasts/bc%201/recipients',
    qs: { limit: 50, type: 'sent' },
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'listRecipients',
    parameters: {
      ...listParameters,
      broadcastIdRecipients: locator('bc_1'),
      recipientType: 'bounced',
      recipientEmail: 'carter@example.com',
      bounceType: 'permanent',
    },
    response: { data: [] },
    method: 'GET',
    endpoint: '/broadcasts/bc_1/recipients',
    qs: {
      limit: 50,
      type: 'bounced',
      email: 'carter@example.com',
      bounce_type: 'permanent',
    },
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'send',
    parameters: {
      broadcastId: locator('bc_1'),
      broadcastSendOptions: { scheduledAt: 'in 1 hour' },
    },
    method: 'POST',
    endpoint: '/broadcasts/bc_1/send',
    body: { scheduled_at: 'in 1 hour' },
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'cancel',
    parameters: { broadcastId: locator('bc 1') },
    method: 'POST',
    endpoint: '/broadcasts/bc%201/cancel',
  },
  {
    resource: 'broadcasts',
    execute: broadcasts.execute,
    operation: 'update',
    parameters: {
      broadcastId: locator('bc_1'),
      broadcastUpdateFields: {
        from: 'news@example.com',
        html: '<p>Hi</p>',
        name: 'April',
        replyTo: 'reply@example.com',
        subject: 'Update',
        segmentId: 'seg_2',
        text: 'Hi',
        topicId: 'topic_2',
      },
    },
    method: 'PATCH',
    endpoint: '/broadcasts/bc_1',
    body: {
      from: 'news@example.com',
      html: '<p>Hi</p>',
      name: 'April',
      reply_to: 'reply@example.com',
      subject: 'Update',
      segment_id: 'seg_2',
      text: 'Hi',
      topic_id: 'topic_2',
    },
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'create',
    parameters: {
      email: 'ada@example.com',
      contactCreateFields: {
        firstName: 'Ada',
        lastName: 'Lovelace',
        unsubscribed: false,
        properties: { properties: [{ key: 'plan', value: 'pro' }] },
        segments: { segments: [{ id: 'seg_1' }] },
        topics: { topics: [{ id: 'topic_1', subscription: 'opted_in' }] },
      },
    },
    method: 'POST',
    endpoint: '/contacts',
    body: {
      email: 'ada@example.com',
      first_name: 'Ada',
      last_name: 'Lovelace',
      unsubscribed: false,
      properties: { plan: 'pro' },
      segments: [{ id: 'seg_1' }],
      topics: [{ id: 'topic_1', subscription: 'opted_in' }],
    },
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'get',
    parameters: { contactIdentifier: locator('ada@example.com') },
    method: 'GET',
    endpoint: '/contacts/ada%40example.com',
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'delete',
    parameters: { contactIdentifier: locator('c_1') },
    method: 'DELETE',
    endpoint: '/contacts/c_1',
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'update',
    parameters: {
      updateBy: 'id',
      contactId: locator('c_1'),
      contactUpdateFields: { firstName: 'Ada', unsubscribed: true },
    },
    method: 'PATCH',
    endpoint: '/contacts/c_1',
    body: { first_name: 'Ada', unsubscribed: true },
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'update',
    parameters: {
      updateBy: 'email',
      contactEmail: 'ada@example.com',
      contactUpdateFields: {},
    },
    method: 'PATCH',
    endpoint: '/contacts/ada%40example.com',
    body: {},
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'list',
    parameters: { ...listParameters, segmentIdFilter: locator('seg_1') },
    response: { data: [] },
    method: 'GET',
    endpoint: '/segments/seg_1/contacts',
    qs: listQuery,
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'addToSegment',
    parameters: {
      contactIdAddSegment: locator('c_1'),
      segmentIdAdd: locator('seg_1'),
    },
    method: 'POST',
    endpoint: '/contacts/c_1/segments/seg_1',
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'removeFromSegment',
    parameters: {
      contactIdRemoveSegment: locator('c_1'),
      segmentIdRemove: locator('seg_1'),
    },
    method: 'DELETE',
    endpoint: '/contacts/c_1/segments/seg_1',
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'listSegments',
    parameters: { contactIdListSegments: locator('c_1') },
    response: { data: [] },
    method: 'GET',
    endpoint: '/contacts/c_1/segments',
    qs: listQuery,
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'getTopics',
    parameters: { contactIdGetTopics: locator('c_1') },
    response: { data: [] },
    method: 'GET',
    endpoint: '/contacts/c_1/topics',
    qs: listQuery,
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'updateTopics',
    parameters: {
      contactIdUpdateTopics: locator('c_1'),
      topicsToUpdate: {
        topics: [{ id: 'topic_1', subscription: 'opted_out' }],
      },
    },
    method: 'PATCH',
    endpoint: '/contacts/c_1/topics',
    body: [{ id: 'topic_1', subscription: 'opted_out' }],
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'createImport',
    parameters: {
      contactImportBinaryProperty: 'data',
      contactImportFields: {
        columnMap: '{"email":"Email"}',
        onConflict: 'upsert',
        segments: { segments: [{ id: 'seg_1' }] },
        topics: { topics: [{ id: 'topic_1', subscription: 'opt_in' }] },
      },
    },
    inputData: csvBinary(),
    method: 'POST',
    endpoint: '/contacts/imports',
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'listImports',
    parameters: {
      ...listParameters,
      contactImportFilters: { status: 'completed' },
    },
    response: { data: [] },
    method: 'GET',
    endpoint: '/contacts/imports',
    qs: { limit: 50, status: 'completed' },
  },
  {
    resource: 'contacts',
    execute: contacts.execute,
    operation: 'getImport',
    parameters: { contactImportId: 'imp 1' },
    method: 'GET',
    endpoint: '/contacts/imports/imp%201',
  },
  {
    resource: 'contactProperties',
    execute: contactProperties.execute,
    operation: 'create',
    parameters: {
      contactPropertyKey: 'plan',
      contactPropertyType: 'string',
      contactPropertyFallbackValue: 'free',
    },
    method: 'POST',
    endpoint: '/contact-properties',
    body: { key: 'plan', type: 'string', fallback_value: 'free' },
  },
  {
    resource: 'contactProperties',
    execute: contactProperties.execute,
    operation: 'get',
    parameters: { contactPropertyId: locator('cp_1') },
    method: 'GET',
    endpoint: '/contact-properties/cp_1',
  },
  {
    resource: 'contactProperties',
    execute: contactProperties.execute,
    operation: 'delete',
    parameters: { contactPropertyId: locator('cp_1') },
    method: 'DELETE',
    endpoint: '/contact-properties/cp_1',
  },
  {
    resource: 'contactProperties',
    execute: contactProperties.execute,
    operation: 'update',
    parameters: {
      contactPropertyId: locator('cp_1'),
      contactPropertyUpdateFields: { fallbackValue: 'pro' },
    },
    method: 'PATCH',
    endpoint: '/contact-properties/cp_1',
    body: { fallback_value: 'pro' },
  },
  {
    resource: 'contactProperties',
    execute: contactProperties.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/contact-properties',
    qs: listQuery,
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'create',
    parameters: {
      domainName: 'example.com',
      additionalOptions: {
        region: 'eu-west-1',
        customReturnPath: 'bounces',
        openTracking: true,
        clickTracking: false,
        tls: 'enforced',
        capabilities: { capabilitiesValues: { receiving: 'enabled' } },
      },
    },
    method: 'POST',
    endpoint: '/domains',
    body: {
      name: 'example.com',
      region: 'eu-west-1',
      custom_return_path: 'bounces',
      open_tracking: true,
      click_tracking: false,
      tls: 'enforced',
      capabilities: { sending: 'enabled', receiving: 'enabled' },
    },
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'claim',
    parameters: {
      domainName: 'example.com',
      additionalOptions: {
        region: 'us-east-1',
        custom_return_path: 'bounces',
        open_tracking: false,
        click_tracking: true,
        tracking_subdomain: 'links',
      },
    },
    method: 'POST',
    endpoint: '/domains/claim',
    body: {
      name: 'example.com',
      region: 'us-east-1',
      custom_return_path: 'bounces',
      open_tracking: false,
      click_tracking: true,
      tracking_subdomain: 'links',
    },
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'get',
    parameters: { domainId: locator('dom_1') },
    method: 'GET',
    endpoint: '/domains/dom_1',
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'delete',
    parameters: { domainId: locator('dom_1') },
    method: 'DELETE',
    endpoint: '/domains/dom_1',
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'verify',
    parameters: { domainId: locator('dom_1') },
    method: 'POST',
    endpoint: '/domains/dom_1/verify',
    noBody: true,
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'verify',
    parameters: {
      domainId: locator('dom_1'),
      additionalOptions: { scope: ['forge'] },
    },
    method: 'POST',
    endpoint: '/domains/dom_1/verify',
    body: { scope: ['forge'] },
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'enableForge',
    parameters: {
      domainId: locator('dom_1'),
      additionalOptions: { custom_return_path: 'forge' },
    },
    method: 'POST',
    endpoint: '/domains/dom_1/forge',
    body: { custom_return_path: 'forge' },
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'enableForge',
    parameters: { domainId: locator('dom_1') },
    method: 'POST',
    endpoint: '/domains/dom_1/forge',
    body: {},
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'getClaim',
    parameters: { domainId: locator('dom_1') },
    method: 'GET',
    endpoint: '/domains/dom_1/claim',
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'getConnectLink',
    parameters: { domainId: locator('dom 1') },
    method: 'GET',
    endpoint: '/domains/dom%201/connect-link',
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'verifyClaim',
    parameters: { domainId: locator('dom_1') },
    method: 'POST',
    endpoint: '/domains/dom_1/claim/verify',
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'update',
    parameters: {
      domainId: locator('dom_1'),
      domainUpdateOptions: {
        clickTracking: true,
        openTracking: false,
        tls: 'opportunistic',
      },
    },
    method: 'PATCH',
    endpoint: '/domains/dom_1',
    body: { click_tracking: true, open_tracking: false, tls: 'opportunistic' },
  },
  {
    resource: 'domains',
    execute: domains.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/domains',
    qs: listQuery,
  },
  {
    resource: 'email',
    execute: email.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/emails',
    qs: listQuery,
  },
  {
    resource: 'email',
    execute: email.execute,
    operation: 'getAttachment',
    parameters: { emailId: locator('e_1'), attachmentId: 'att_1' },
    method: 'GET',
    endpoint: '/emails/e_1/attachments/att_1',
  },
  {
    resource: 'email',
    execute: email.execute,
    operation: 'share',
    parameters: { emailIdShare: locator('e 1'), expiresIn: '2 hours' },
    method: 'POST',
    endpoint: '/emails/e%201/share',
    body: { expires_in: '2 hours' },
  },
  {
    resource: 'email',
    execute: email.execute,
    operation: 'share',
    parameters: { emailIdShare: locator('e_1'), expiresIn: '' },
    method: 'POST',
    endpoint: '/emails/e_1/share',
    noBody: true,
  },
  {
    resource: 'email',
    execute: email.execute,
    operation: 'getMetrics',
    parameters: {
      metricsOptions: {
        startDate: '2026-07-01T00:00:00.000Z',
        endDate: '2026-07-08T00:00:00.000Z',
        timezone: 'America/New_York',
        granularity: 'daily',
        metrics: ['sent', 'delivered', 'open_rate'],
        dimensions: ['period', 'domain'],
        domainIds: 'dom_1, dom_2',
      },
    },
    method: 'GET',
    endpoint: '/emails/metrics',
    qs: {
      start_date: '2026-07-01T00:00:00.000Z',
      end_date: '2026-07-08T00:00:00.000Z',
      timezone: 'America/New_York',
      granularity: 'daily',
      metrics: 'sent,delivered,open_rate',
      dimensions: 'period,domain',
      domain_id: 'dom_1,dom_2',
    },
  },
  {
    resource: 'events',
    execute: events.execute,
    operation: 'create',
    parameters: {
      eventName: 'signup',
      eventSchema: '{"type":"object"}',
    },
    method: 'POST',
    endpoint: '/events',
    body: { name: 'signup', schema: { type: 'object' } },
  },
  {
    resource: 'events',
    execute: events.execute,
    operation: 'get',
    parameters: { eventIdentifier: 'signup' },
    method: 'GET',
    endpoint: '/events/signup',
  },
  {
    resource: 'events',
    execute: events.execute,
    operation: 'delete',
    parameters: { eventIdentifier: 'signup' },
    method: 'DELETE',
    endpoint: '/events/signup',
  },
  {
    resource: 'events',
    execute: events.execute,
    operation: 'update',
    parameters: { eventIdentifier: 'signup', eventSchema: 'null' },
    method: 'PATCH',
    endpoint: '/events/signup',
    body: { schema: null },
  },
  {
    resource: 'events',
    execute: events.execute,
    operation: 'send',
    parameters: {
      eventName: 'signup',
      identifyBy: 'contactId',
      contactId: 'c_1',
      eventPayload: '{"plan":"pro"}',
    },
    method: 'POST',
    endpoint: '/events/send',
    body: { event: 'signup', contact_id: 'c_1', payload: { plan: 'pro' } },
  },
  {
    resource: 'events',
    execute: events.execute,
    operation: 'send',
    parameters: {
      eventName: 'signup',
      identifyBy: 'email',
      contactEmail: 'ada@example.com',
    },
    method: 'POST',
    endpoint: '/events/send',
    body: { event: 'signup', email: 'ada@example.com' },
  },
  {
    resource: 'events',
    execute: events.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/events',
    qs: listQuery,
  },
  {
    resource: 'logs',
    execute: logs.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/logs',
    qs: listQuery,
  },
  {
    resource: 'logs',
    execute: logs.execute,
    operation: 'retrieve',
    parameters: { logId: 'log_1' },
    method: 'GET',
    endpoint: '/logs/log_1',
  },
  {
    resource: 'securityChecks',
    execute: securityChecks.execute,
    operation: 'list',
    response: { data: [] },
    method: 'GET',
    endpoint: '/security-checks',
  },
  {
    resource: 'securityChecks',
    execute: securityChecks.execute,
    operation: 'get',
    parameters: { securityCheckId: 'a/b?c' },
    method: 'GET',
    endpoint: '/security-checks/a%2Fb%3Fc',
  },
  {
    resource: 'securityChecks',
    execute: securityChecks.execute,
    operation: 'listFindings',
    parameters: { securityCheckId: 'a/b?c' },
    response: { data: [] },
    method: 'GET',
    endpoint: '/security-checks/a%2Fb%3Fc/findings',
    noBody: true,
  },
  {
    resource: 'securityChecks',
    execute: securityChecks.execute,
    operation: 'recheck',
    response: { object: 'security_check_recheck' },
    method: 'POST',
    endpoint: '/security-checks/recheck',
    noBody: true,
  },
  {
    resource: 'receivingEmails',
    execute: receivingEmails.execute,
    operation: 'get',
    parameters: { receivedEmailId: locator('re_1') },
    method: 'GET',
    endpoint: '/emails/receiving/re_1',
  },
  {
    resource: 'receivingEmails',
    execute: receivingEmails.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/emails/receiving',
    qs: listQuery,
  },
  {
    resource: 'receivingEmails',
    execute: receivingEmails.execute,
    operation: 'listAttachments',
    parameters: { receivedEmailId: locator('re_1') },
    response: { data: [] },
    method: 'GET',
    endpoint: '/emails/receiving/re_1/attachments',
    qs: listQuery,
  },
  {
    resource: 'receivingEmails',
    execute: receivingEmails.execute,
    operation: 'getAttachment',
    parameters: {
      receivedEmailId: locator('re_1'),
      receivedAttachmentId: 'att_1',
    },
    method: 'GET',
    endpoint: '/emails/receiving/re_1/attachments/att_1',
  },
  {
    resource: 'segments',
    execute: segments.execute,
    operation: 'create',
    parameters: {
      segmentName: 'Active',
      segmentFilter: '{"unsubscribed":false}',
    },
    method: 'POST',
    endpoint: '/segments',
    body: { name: 'Active', filter: { unsubscribed: false } },
  },
  {
    resource: 'segments',
    execute: segments.execute,
    operation: 'get',
    parameters: { segmentId: locator('seg_1') },
    method: 'GET',
    endpoint: '/segments/seg_1',
  },
  {
    resource: 'segments',
    execute: segments.execute,
    operation: 'delete',
    parameters: { segmentId: locator('seg_1') },
    method: 'DELETE',
    endpoint: '/segments/seg_1',
  },
  {
    resource: 'segments',
    execute: segments.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/segments',
    qs: listQuery,
  },
  {
    resource: 'segments',
    execute: segments.execute,
    operation: 'getMetrics',
    parameters: {
      segmentMetricsOptions: {
        dimensions: ['segment'],
        metrics: ['all_contacts', 'subscribers', 'unsubscribers'],
        segmentIds: 'seg_1, seg_2',
      },
    },
    response: { object: 'metrics' },
    method: 'GET',
    endpoint: '/segments/metrics',
    qs: {
      dimensions: 'segment',
      metrics: 'all_contacts,subscribers,unsubscribers',
      segment_id: 'seg_1,seg_2',
    },
  },
  {
    resource: 'segments',
    execute: segments.execute,
    operation: 'listContacts',
    parameters: { ...listParameters, segmentId: locator('seg_1') },
    response: { data: [] },
    method: 'GET',
    endpoint: '/segments/seg_1/contacts',
    qs: listQuery,
  },
  {
    resource: 'suppressions',
    execute: suppressions.execute,
    operation: 'create',
    parameters: { suppressionEmail: 'blocked@example.com' },
    method: 'POST',
    endpoint: '/suppressions',
    body: { email: 'blocked@example.com' },
  },
  {
    resource: 'suppressions',
    execute: suppressions.execute,
    operation: 'get',
    parameters: { suppressionIdentifier: locator('blocked@example.com') },
    method: 'GET',
    endpoint: '/suppressions/blocked%40example.com',
  },
  {
    resource: 'suppressions',
    execute: suppressions.execute,
    operation: 'delete',
    parameters: { suppressionIdentifier: locator('sup_1') },
    method: 'DELETE',
    endpoint: '/suppressions/sup_1',
  },
  {
    resource: 'suppressions',
    execute: suppressions.execute,
    operation: 'batchAdd',
    parameters: { suppressionEmails: 'one@example.com, two@example.com' },
    method: 'POST',
    endpoint: '/suppressions/batch/add',
    body: { emails: ['one@example.com', 'two@example.com'] },
  },
  {
    resource: 'suppressions',
    execute: suppressions.execute,
    operation: 'batchRemove',
    parameters: {
      suppressionRemoveBy: 'emails',
      suppressionEmails: 'one@example.com',
    },
    method: 'POST',
    endpoint: '/suppressions/batch/remove',
    body: { emails: ['one@example.com'] },
  },
  {
    resource: 'suppressions',
    execute: suppressions.execute,
    operation: 'batchRemove',
    parameters: { suppressionRemoveBy: 'ids', suppressionIds: 'sup_1, sup_2' },
    method: 'POST',
    endpoint: '/suppressions/batch/remove',
    body: { ids: ['sup_1', 'sup_2'] },
  },
  {
    resource: 'suppressions',
    execute: suppressions.execute,
    operation: 'list',
    parameters: { ...listParameters, suppressionOrigin: 'bounce' },
    response: { data: [] },
    method: 'GET',
    endpoint: '/suppressions',
    qs: { limit: 50, origin: 'bounce' },
  },
  {
    resource: 'templates',
    execute: templates.execute,
    operation: 'create',
    parameters: {
      templateName: 'Welcome',
      templateFrom: 'noreply@example.com',
      templateSubject: 'Welcome',
      templateHtml: '<p>Hi {{name}}</p>',
      templateVariables: {
        variables: [
          { key: 'name', type: 'string', fallbackValue: 'friend' },
          { key: 'plan', type: 'string' },
        ],
      },
    },
    method: 'POST',
    endpoint: '/templates',
    body: {
      name: 'Welcome',
      from: 'noreply@example.com',
      subject: 'Welcome',
      html: '<p>Hi {{name}}</p>',
      variables: [
        { key: 'name', type: 'string', fallback_value: 'friend' },
        { key: 'plan', type: 'string' },
      ],
    },
  },
  {
    resource: 'templates',
    execute: templates.execute,
    operation: 'get',
    parameters: { templateId: locator('tmpl_1') },
    method: 'GET',
    endpoint: '/templates/tmpl_1',
  },
  {
    resource: 'templates',
    execute: templates.execute,
    operation: 'delete',
    parameters: { templateId: locator('tmpl_1') },
    method: 'DELETE',
    endpoint: '/templates/tmpl_1',
  },
  {
    resource: 'templates',
    execute: templates.execute,
    operation: 'duplicate',
    parameters: { templateIdDuplicate: locator('tmpl_1') },
    method: 'POST',
    endpoint: '/templates/tmpl_1/duplicate',
  },
  {
    resource: 'templates',
    execute: templates.execute,
    operation: 'publish',
    parameters: { templateIdPublish: locator('tmpl_1') },
    method: 'POST',
    endpoint: '/templates/tmpl_1/publish',
  },
  {
    resource: 'templates',
    execute: templates.execute,
    operation: 'update',
    parameters: {
      templateId: locator('tmpl_1'),
      templateUpdateFields: { name: 'Welcome v2', subject: 'Hello' },
    },
    method: 'PATCH',
    endpoint: '/templates/tmpl_1',
    body: { name: 'Welcome v2', subject: 'Hello' },
  },
  {
    resource: 'templates',
    execute: templates.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/templates',
    qs: listQuery,
  },
  {
    resource: 'topics',
    execute: topics.execute,
    operation: 'create',
    parameters: {
      topicName: 'Product updates',
      topicDefaultSubscription: 'opted_in',
      topicCreateOptions: { description: 'News', visibility: 'public' },
    },
    method: 'POST',
    endpoint: '/topics',
    body: {
      name: 'Product updates',
      default_subscription: 'opted_in',
      description: 'News',
      visibility: 'public',
    },
  },
  {
    resource: 'topics',
    execute: topics.execute,
    operation: 'get',
    parameters: { topicId: locator('topic_1') },
    method: 'GET',
    endpoint: '/topics/topic_1',
  },
  {
    resource: 'topics',
    execute: topics.execute,
    operation: 'delete',
    parameters: { topicId: locator('topic_1') },
    method: 'DELETE',
    endpoint: '/topics/topic_1',
  },
  {
    resource: 'topics',
    execute: topics.execute,
    operation: 'update',
    parameters: {
      topicId: locator('topic_1'),
      topicUpdateFields: {
        name: 'News',
        description: 'All news',
        visibility: 'private',
      },
    },
    method: 'PATCH',
    endpoint: '/topics/topic_1',
    body: { name: 'News', description: 'All news', visibility: 'private' },
  },
  {
    resource: 'topics',
    execute: topics.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/topics',
    qs: listQuery,
  },
  {
    resource: 'webhooks',
    execute: webhooks.execute,
    operation: 'create',
    parameters: {
      webhookEndpoint: 'https://example.com/hook',
      webhookEvents: ['email.sent'],
    },
    method: 'POST',
    endpoint: '/webhooks',
    body: { endpoint: 'https://example.com/hook', events: ['email.sent'] },
  },
  {
    resource: 'webhooks',
    execute: webhooks.execute,
    operation: 'get',
    parameters: { webhookId: locator('wh_1') },
    method: 'GET',
    endpoint: '/webhooks/wh_1',
  },
  {
    resource: 'webhooks',
    execute: webhooks.execute,
    operation: 'delete',
    parameters: { webhookId: locator('wh_1') },
    method: 'DELETE',
    endpoint: '/webhooks/wh_1',
  },
  {
    resource: 'webhooks',
    execute: webhooks.execute,
    operation: 'update',
    parameters: {
      webhookId: locator('wh_1'),
      webhookUpdateFields: {
        endpoint: 'https://example.com/hook',
        events: ['email.bounced'],
        status: 'disabled',
      },
    },
    method: 'PATCH',
    endpoint: '/webhooks/wh_1',
    body: {
      endpoint: 'https://example.com/hook',
      events: ['email.bounced'],
      status: 'disabled',
    },
  },
  {
    resource: 'webhooks',
    execute: webhooks.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/webhooks',
    qs: listQuery,
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'create',
    parameters: {
      automationName: 'Onboarding',
      automationSteps: '[{"key":"s1"}]',
      automationConnections: '[]',
      additionalOptions: { status: 'disabled' },
    },
    method: 'POST',
    endpoint: '/automations',
    body: {
      name: 'Onboarding',
      steps: [{ key: 's1' }],
      connections: [],
      status: 'disabled',
    },
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'get',
    parameters: { automationId: 'auto_1' },
    method: 'GET',
    endpoint: '/automations/auto_1',
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'delete',
    parameters: { automationId: 'auto_1' },
    method: 'DELETE',
    endpoint: '/automations/auto_1',
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'update',
    parameters: { automationId: 'auto_1', automationStatus: 'enabled' },
    method: 'PATCH',
    endpoint: '/automations/auto_1',
    body: { status: 'enabled' },
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'list',
    parameters: listParameters,
    response: { data: [] },
    method: 'GET',
    endpoint: '/automations',
    qs: listQuery,
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'listRuns',
    parameters: { automationId: 'auto_1' },
    response: { data: [] },
    method: 'GET',
    endpoint: '/automations/auto_1/runs',
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'getRun',
    parameters: { automationId: 'auto_1', runId: 'run_1' },
    method: 'GET',
    endpoint: '/automations/auto_1/runs/run_1',
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'duplicate',
    parameters: { automationId: 'auto_1' },
    method: 'POST',
    endpoint: '/automations/auto_1/duplicate',
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'stop',
    parameters: { automationId: 'auto_1' },
    method: 'POST',
    endpoint: '/automations/auto_1/stop',
    noBody: true,
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'stop',
    parameters: { automationId: 'auto_1', drain: true },
    method: 'POST',
    endpoint: '/automations/auto_1/stop',
    body: { drain: true },
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'cancelRun',
    parameters: { automationId: 'auto_1', runId: 'run_1' },
    method: 'POST',
    endpoint: '/automations/auto_1/runs/run_1/cancel',
  },
  {
    resource: 'automations',
    execute: automations.execute,
    operation: 'retryRun',
    parameters: { automationId: 'auto_1', runId: 'run_1' },
    method: 'POST',
    endpoint: '/automations/auto_1/runs/run_1/retry',
    noBody: true,
  },
];

describe.each(cases)(
  '$resource $operation',
  ({
    execute,
    operation,
    parameters,
    inputData,
    response,
    method,
    endpoint,
    body,
    noBody,
    qs,
  }) => {
    it(`calls ${method} ${endpoint}${noBody ? ' without a body' : ''}`, async () => {
      const mock = createExecuteMock({
        parameters,
        inputData,
        response: response ?? { id: 'created' },
      });

      await execute.call(mock.context, 0, operation);

      const options = mock.httpRequest.mock.calls[0][1];
      expect(options.method).toBe(method);
      expect(options.url).toBe(`https://api.resend.com${endpoint}`);
      if (body !== undefined) {
        expect(options.body).toEqual(body);
      }
      if (noBody) {
        expect(options).not.toHaveProperty('body');
      }
      if (qs !== undefined) {
        expect(options.qs).toEqual(qs);
      }
    });
  },
);

describe('operation results', () => {
  it('pairs single item responses with the current item', async () => {
    const { context } = createExecuteMock({
      parameters: { topicId: locator('topic_1') },
      response: { id: 'topic_1' },
    });

    await expect(topics.execute.call(context, 3, 'get')).resolves.toEqual([
      { json: { id: 'topic_1' }, pairedItem: { item: 3 } },
    ]);
  });

  it('unwraps nested list responses', async () => {
    const { context } = createExecuteMock({
      parameters: { automationId: 'auto_1' },
      response: { data: [{ id: 'run_1' }, { id: 'run_2' }] },
    });

    await expect(
      automations.execute.call(context, 1, 'listRuns'),
    ).resolves.toEqual([
      { json: { id: 'run_1' }, pairedItem: { item: 1 } },
      { json: { id: 'run_2' }, pairedItem: { item: 1 } },
    ]);
  });

  it('requests full pages when returning all sub-resources', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: { contactIdGetTopics: locator('c_1'), returnAll: true },
      response: { data: [] },
    });

    await contacts.execute.call(context, 0, 'getTopics');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({ limit: 100 });
  });

  it('requests email metrics without a query when no option is set', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: { metricsOptions: {} },
      response: { object: 'metrics', totals: { sent: 1 } },
    });

    await expect(email.execute.call(context, 2, 'getMetrics')).resolves.toEqual(
      [
        {
          json: { object: 'metrics', totals: { sent: 1 } },
          pairedItem: { item: 2 },
        },
      ],
    );
    expect(httpRequest.mock.calls[0][1]).not.toHaveProperty('qs');
  });

  it('sends the email metric filter as comma separated ids', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        metricsOptions: {
          emailIds: ' e_1 , e_2 ',
          dimensions: ['period', 'email'],
        },
      },
      response: { object: 'metrics' },
    });

    await email.execute.call(context, 0, 'getMetrics');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({
      email_id: 'e_1,e_2',
      dimensions: 'period,email',
    });
  });

  it('sends the broadcast metric filter as comma separated ids', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        metricsOptions: {
          broadcastIds: ' bc_1 , bc_2 ',
          dimensions: ['period', 'broadcast'],
        },
      },
      response: { object: 'metrics' },
    });

    await email.execute.call(context, 0, 'getMetrics');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({
      broadcast_id: 'bc_1,bc_2',
      dimensions: 'period,broadcast',
    });
  });
});

describe('security check findings', () => {
  const parameters = { securityCheckId: 'api_keys.recently_used' };

  it.each([
    [
      'an API key',
      {
        object: 'api_key',
        id: '4f1c2b9e-0ce1-4ea6-ab68-afcd6dc2e794',
        name: 'ci-deploy',
      },
    ],
    [
      'a client version',
      {
        object: 'sdk_version',
        id: 'resend-node@5.1.0',
        name: 'Node.js SDK 5.1.0',
        latest_version: '6.48.0',
        api_key_names: ['billing-worker'],
        caller_count: 1,
      },
    ],
    [
      'a client version without the fields older results lack',
      {
        object: 'sdk_version',
        id: 'resend-node@5.1.0',
        name: 'Node.js SDK 5.1.0',
        latest_version: null,
        api_key_names: null,
        caller_count: null,
      },
    ],
  ])(
    'returns %s as an item paired with the input, without a query',
    async (_label, finding) => {
      const { context, httpRequest } = createExecuteMock({
        parameters,
        response: { object: 'list', has_more: false, data: [finding] },
      });

      await expect(
        securityChecks.execute.call(context, 2, 'listFindings'),
      ).resolves.toEqual([{ json: finding, pairedItem: { item: 2 } }]);
      expect(httpRequest).toHaveBeenCalledTimes(1);
      expect(httpRequest.mock.calls[0][1]).not.toHaveProperty('qs');
    },
  );

  it('reports the 403 of a member check', async () => {
    const message =
      "Member findings aren't available through the API. View them in the dashboard, at the check's dashboard_url.";
    const { context } = createExecuteMock({
      parameters: { securityCheckId: 'members.mfa_enabled' },
      requestError: { name: 'validation_error', message, statusCode: 403 },
    });

    const error = await securityChecks.execute
      .call(context, 0, 'listFindings')
      .then(
        () => {
          throw new Error('listFindings did not throw');
        },
        (thrown: NodeApiError) => thrown,
      );

    expect(error).toBeInstanceOf(NodeApiError);
    expect(error.message).toBe('Validation Error (403)');
    expect(error.description).toBe(message);
    expect(error.httpCode).toBe('403');
  });
});

describe('operation validation', () => {
  it('rejects an http webhook endpoint on create', async () => {
    const { context } = createExecuteMock({
      parameters: {
        webhookEndpoint: 'http://example.com/hook',
        webhookEvents: ['email.sent'],
      },
    });

    await expect(webhooks.execute.call(context, 0, 'create')).rejects.toThrow(
      'Invalid webhook endpoint scheme',
    );
  });

  it('rejects an http webhook endpoint on update', async () => {
    const { context } = createExecuteMock({
      parameters: {
        webhookId: locator('wh_1'),
        webhookUpdateFields: { endpoint: 'http://example.com/hook' },
      },
    });

    await expect(webhooks.execute.call(context, 0, 'update')).rejects.toThrow(
      'Invalid webhook endpoint scheme',
    );
  });

  it('requires at least one email for a batch add', async () => {
    const { context } = createExecuteMock({
      parameters: { suppressionEmails: ' , ' },
    });

    await expect(
      suppressions.execute.call(context, 0, 'batchAdd'),
    ).rejects.toThrow('Provide at least one email address to suppress');
  });

  it('caps a batch add at 100 emails', async () => {
    const emails = Array.from(
      { length: 101 },
      (_, i) => `user${i}@example.com`,
    ).join(',');
    const { context } = createExecuteMock({
      parameters: { suppressionEmails: emails },
    });

    await expect(
      suppressions.execute.call(context, 0, 'batchAdd'),
    ).rejects.toThrow('at most 100 email addresses per request');
  });

  it('requires at least one id for a batch remove by id', async () => {
    const { context } = createExecuteMock({
      parameters: { suppressionRemoveBy: 'ids', suppressionIds: '' },
    });

    await expect(
      suppressions.execute.call(context, 0, 'batchRemove'),
    ).rejects.toThrow('Provide at least one suppression ID to remove');
  });

  it('caps a batch remove at 100 entries', async () => {
    const ids = Array.from({ length: 101 }, (_, i) => `sup_${i}`).join(',');
    const { context } = createExecuteMock({
      parameters: { suppressionRemoveBy: 'ids', suppressionIds: ids },
    });

    await expect(
      suppressions.execute.call(context, 0, 'batchRemove'),
    ).rejects.toThrow('at most 100 entries per request');
  });

  it('rejects combining the email and broadcast metric dimensions', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        metricsOptions: { dimensions: ['email', 'broadcast'] },
      },
    });

    await expect(email.execute.call(context, 0, 'getMetrics')).rejects.toThrow(
      'The "Email" and "Broadcast" dimensions cannot be combined',
    );
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('rejects combining the email and broadcast metric id filters', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        metricsOptions: { emailIds: 'e_1', broadcastIds: 'bc_1' },
      },
    });

    await expect(email.execute.call(context, 0, 'getMetrics')).rejects.toThrow(
      'The "Email IDs" and "Broadcast IDs" filters cannot be combined',
    );
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('rejects the email metric id filter with the broadcast dimension', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        metricsOptions: { emailIds: 'e_1', dimensions: ['broadcast'] },
      },
    });

    await expect(email.execute.call(context, 0, 'getMetrics')).rejects.toThrow(
      'The "Email IDs" filter cannot be combined with the "Broadcast" dimension',
    );
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('rejects the broadcast metric id filter with the email dimension', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        metricsOptions: { broadcastIds: 'bc_1', dimensions: ['email'] },
      },
    });

    await expect(email.execute.call(context, 0, 'getMetrics')).rejects.toThrow(
      'The "Broadcast IDs" filter cannot be combined with the "Email" dimension',
    );
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('ignores blank metric id filters when checking conflicts', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        metricsOptions: {
          emailIds: 'e_1',
          broadcastIds: ' , ',
        },
      },
      response: { object: 'metrics' },
    });

    await email.execute.call(context, 0, 'getMetrics');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({ email_id: 'e_1' });
  });
});

describe('account disconnect', () => {
  const credentials = {
    resendOAuth2Api: {
      clientId: 'client_1',
      oauthTokenData: { refresh_token: 'refresh_1' },
    },
  };

  it('revokes the refresh token', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: { authentication: 'oAuth2' },
      credentials,
    });

    const result = await account.execute.call(context, 0, 'disconnect');

    expect(httpRequest).toHaveBeenCalledWith('resendOAuth2Api', {
      method: 'POST',
      url: 'https://api.resend.com/oauth/revoke',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'n8n-nodes-resend',
      },
      body: {
        client_id: 'client_1',
        token: 'refresh_1',
        token_type_hint: 'refresh_token',
      },
      json: true,
    });
    expect(result).toEqual([
      { json: { disconnected: true }, pairedItem: { item: 0 } },
    ]);
  });

  it('is only available for OAuth2 credentials', async () => {
    const { context } = createExecuteMock({
      parameters: { authentication: 'apiKey' },
      credentials,
    });

    await expect(
      account.execute.call(context, 0, 'disconnect'),
    ).rejects.toThrow(
      "Disconnect is only available when the credential's Authentication is set to OAuth2.",
    );
  });

  it('reports a missing connection', async () => {
    const { context } = createExecuteMock({
      parameters: { authentication: 'oAuth2' },
      credentials: { resendOAuth2Api: { clientId: 'client_1' } },
    });

    await expect(
      account.execute.call(context, 0, 'disconnect'),
    ).rejects.toThrow(
      'No active Resend OAuth connection was found to disconnect.',
    );
  });
});

describe('contact imports', () => {
  const importParameters = {
    contactImportBinaryProperty: 'data',
    contactImportFields: {
      columnMap: '{"email":"Email"}',
      fileName: 'people.csv',
      onConflict: 'upsert',
      segments: { segments: [{ id: 'seg_1' }] },
      topics: { topics: [{ id: 'topic_1', subscription: 'opt_in' }] },
    },
  };

  it('uploads the CSV file and its options as multipart form data', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: importParameters,
      inputData: csvBinary(),
      response: { object: 'contact_import', id: 'imp_1' },
    });

    await expect(
      contacts.execute.call(context, 0, 'createImport'),
    ).resolves.toEqual([
      {
        json: { object: 'contact_import', id: 'imp_1' },
        pairedItem: { item: 0 },
      },
    ]);

    const options = httpRequest.mock.calls[0][1];
    expect(options.headers).not.toHaveProperty('Content-Type');

    const form = options.body as FormData;
    expect(form).toBeInstanceOf(FormData);
    expect(form.get('column_map')).toBe('{"email":"Email"}');
    expect(form.get('on_conflict')).toBe('upsert');
    expect(form.get('segments')).toBe('[{"id":"seg_1"}]');
    expect(form.get('topics')).toBe(
      '[{"id":"topic_1","subscription":"opt_in"}]',
    );

    const file = form.get('file') as File;
    expect(file.name).toBe('people.csv');
    expect(file.type).toBe('text/csv');
    await expect(file.text()).resolves.toBe('email\nada@example.com');
  });

  it('falls back to the binary file name and sends only the file', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactImportBinaryProperty: 'data',
        contactImportFields: {},
      },
      inputData: csvBinary('audience.csv'),
    });

    await contacts.execute.call(context, 0, 'createImport');

    const form = httpRequest.mock.calls[0][1].body as FormData;
    expect([...form.keys()]).toEqual(['file']);
    expect((form.get('file') as File).name).toBe('audience.csv');
  });

  const rejectsImport = async (
    contactImportFields: Record<string, unknown>,
    message: string,
  ) => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactImportBinaryProperty: 'data',
        contactImportFields,
      },
      inputData: csvBinary(),
    });

    await expect(
      contacts.execute.call(context, 0, 'createImport'),
    ).rejects.toThrow(message);
    expect(httpRequest).not.toHaveBeenCalled();
  };

  it('rejects a column map that is not valid JSON', async () => {
    await rejectsImport(
      { columnMap: 'not json' },
      'Column Map must be valid JSON',
    );
  });

  it.each([
    ['an array', '[{"email":"Email"}]'],
    ['null', 'null'],
    ['a string', '"Email"'],
    ['a number', '42'],
    ['a boolean', 'true'],
  ])('rejects a column map that parses to %s', async (_label, columnMap) => {
    await rejectsImport(
      { columnMap },
      'Column Map must be a JSON object mapping contact fields to CSV column names',
    );
  });

  it('rejects a non-object column map passed as a resolved value', async () => {
    await rejectsImport(
      { columnMap: ['Email'] },
      'Column Map must be a JSON object mapping contact fields to CSV column names',
    );
  });

  it('accepts a column map supplied as an already-parsed object', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactImportBinaryProperty: 'data',
        contactImportFields: { columnMap: { email: 'Email' } },
      },
      inputData: csvBinary(),
    });

    await contacts.execute.call(context, 0, 'createImport');

    const form = httpRequest.mock.calls[0][1].body as FormData;
    expect(form.get('column_map')).toBe('{"email":"Email"}');
  });

  it.each([
    ['Segments', 'segments'],
    ['Topics', 'topics'],
  ])('rejects %s that is not an array', async (fieldName, key) => {
    await rejectsImport(
      { [key]: { [key]: 'seg_1' } },
      `${fieldName} must be an array of objects`,
    );
  });

  it.each([
    ['a missing ID', {}],
    ['a blank ID', { id: '   ' }],
    ['a non-string ID', { id: 42 }],
    ['a non-object entry', 'seg_1'],
  ])('rejects a segment with %s', async (_label, entry) => {
    await rejectsImport(
      { segments: { segments: [entry] } },
      'Every entry in Segments must be an object with a non-empty "id"',
    );
  });

  it('rejects a topic with a missing ID', async () => {
    await rejectsImport(
      { topics: { topics: [{ subscription: 'opt_in' }] } },
      'Every entry in Topics must be an object with a non-empty "id"',
    );
  });

  it.each([
    ['is missing', {}],
    ['is not one of the allowed values', { subscription: 'subscribed' }],
    ['is not a string', { subscription: true }],
  ])('rejects a topic whose subscription %s', async (_label, extra) => {
    await rejectsImport(
      { topics: { topics: [{ id: 'topic_1', ...extra }] } },
      'Topic "topic_1" must have a subscription of either "opt_in" or "opt_out"',
    );
  });

  it('rejects a missing binary property', async () => {
    const { context } = createExecuteMock({
      parameters: {
        contactImportBinaryProperty: 'csv',
        contactImportFields: {},
      },
      inputData: csvBinary(),
    });

    await expect(
      contacts.execute.call(context, 0, 'createImport'),
    ).rejects.toThrow('Binary property "csv" not found in item 0');
  });

  it('omits the status filter when no filter is set', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: { returnAll: false, limit: 50 },
      response: { data: [] },
    });

    await contacts.execute.call(context, 0, 'listImports');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({ limit: 50 });
  });
});

describe('received email list filters', () => {
  it('sends to as one comma-separated value with the date range', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        returnAll: false,
        limit: 25,
        receivingEmailListFilters: {
          to: ' support@acme.com, billing@acme.com ',
          startDate: ' 2026-11-01 ',
          endDate: '2026-11-15T12:00:00Z',
        },
      },
      response: { data: [] },
    });

    await receivingEmails.execute.call(context, 0, 'list');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({
      limit: 25,
      to: 'support@acme.com,billing@acme.com',
      start_date: '2026-11-01',
      end_date: '2026-11-15T12:00:00Z',
    });
  });

  it('omits filters that are not set', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        returnAll: false,
        limit: 50,
        receivingEmailListFilters: { to: '', startDate: ' ' },
      },
      response: { data: [] },
    });

    await receivingEmails.execute.call(context, 0, 'list');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({ limit: 50 });
  });

  it('rejects more than 20 recipients', async () => {
    const { context } = createExecuteMock({
      parameters: {
        returnAll: false,
        limit: 50,
        receivingEmailListFilters: {
          to: Array.from({ length: 21 }, (_, i) => `u${i}@acme.com`).join(','),
        },
      },
    });

    await expect(
      receivingEmails.execute.call(context, 0, 'list'),
    ).rejects.toThrow('To accepts at most 20 values (got 21)');
  });
});

describe('event send idempotency key', () => {
  const sendParameters = {
    eventName: 'signup',
    identifyBy: 'email',
    contactEmail: 'ada@example.com',
  };

  it('sends the idempotency key as a header', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        ...sendParameters,
        additionalOptions: { idempotencyKey: 'order/123' },
      },
    });

    await events.execute.call(context, 0, 'send');

    expect(httpRequest.mock.calls[0][1].headers).toMatchObject({
      'Idempotency-Key': 'order/123',
    });
    expect(httpRequest.mock.calls[0][1].body).toEqual({
      event: 'signup',
      email: 'ada@example.com',
    });
  });

  it('sends a numeric idempotency key as a string header', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        ...sendParameters,
        additionalOptions: { idempotencyKey: 12345 },
      },
    });

    await events.execute.call(context, 0, 'send');

    expect(httpRequest.mock.calls[0][1].headers).toMatchObject({
      'Idempotency-Key': '12345',
    });
  });

  it('omits the header when no key is set', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: sendParameters,
    });

    await events.execute.call(context, 0, 'send');

    expect(httpRequest.mock.calls[0][1].headers).not.toHaveProperty(
      'Idempotency-Key',
    );
  });

  it('omits the header when the key is empty', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        ...sendParameters,
        additionalOptions: { idempotencyKey: '' },
      },
    });

    await events.execute.call(context, 0, 'send');

    expect(httpRequest.mock.calls[0][1].headers).not.toHaveProperty(
      'Idempotency-Key',
    );
  });
});
