import type { INodeProperties } from 'n8n-workflow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as automations from '../nodes/Resend/actions/automation';
import { description as createDescription } from '../nodes/Resend/actions/automation/create.operation';
import { description as listRunsDescription } from '../nodes/Resend/actions/automation/listRuns.operation';
import { description as updateDescription } from '../nodes/Resend/actions/automation/update.operation';
import * as broadcasts from '../nodes/Resend/actions/broadcast';
import * as contacts from '../nodes/Resend/actions/contact';
import * as contactProperties from '../nodes/Resend/actions/contactProperty';
import * as domains from '../nodes/Resend/actions/domain';
import * as email from '../nodes/Resend/actions/email';
import * as events from '../nodes/Resend/actions/event';
import * as receivingEmails from '../nodes/Resend/actions/receivingEmail';
import * as segments from '../nodes/Resend/actions/segment';
import * as templates from '../nodes/Resend/actions/template';
import * as topics from '../nodes/Resend/actions/topic';
import { Resend } from '../nodes/Resend/Resend.node';
import { createExecuteMock } from './helpers/context';

const locator = (value: string) => ({ mode: 'id', value });

afterEach(() => {
  vi.useRealTimers();
});

describe('email send drift', () => {
  it('forwards content_id and content_type for attachments', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        from: 'a@example.com',
        to: 'b@example.com',
        subject: 'Hi',
        useTemplate: false,
        emailFormat: 'html',
        html: '<img src="cid:logo">',
        additionalOptions: {
          attachments: {
            attachments: [
              {
                attachmentType: 'url',
                filename: 'logo.png',
                fileUrl: 'https://example.com/logo.png',
                content_id: 'logo',
                content_type: 'image/png',
              },
            ],
          },
        },
      },
      response: { id: 'e_1' },
    });

    await email.execute.call(context, 0, 'send');

    expect(httpRequest.mock.calls[0][1].body.attachments).toEqual([
      {
        filename: 'logo.png',
        path: 'https://example.com/logo.png',
        content_id: 'logo',
        content_type: 'image/png',
      },
    ]);
  });

  it('lets a template provide the sender and subject', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        from: '',
        to: 'b@example.com',
        subject: '',
        useTemplate: true,
        emailTemplateId: locator('tmpl_1'),
        emailTemplateVariables: {
          variables: [{ key: locator('NAME'), value: 'Ada' }],
        },
        additionalOptions: {},
      },
      response: { id: 'e_1' },
    });

    await email.execute.call(context, 0, 'send');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      to: ['b@example.com'],
      template: { id: 'tmpl_1', variables: { NAME: 'Ada' } },
    });
  });

  it('requires a subject when not sending a template', async () => {
    const { context } = createExecuteMock({
      parameters: {
        from: 'a@example.com',
        to: 'b@example.com',
        subject: '',
        useTemplate: false,
        additionalOptions: {},
      },
    });

    await expect(email.execute.call(context, 0, 'send')).rejects.toThrow(
      'From and Subject are required unless sending with a template.',
    );
  });

  it('sends the batch validation mode as a header', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        emails: {
          emails: [
            {
              from: 'a@example.com',
              to: 'b@example.com',
              subject: 'Hi',
              html: '<p>Hi</p>',
            },
          ],
        },
        batchOptions: { validation_mode: 'permissive' },
      },
      response: { data: [] },
    });

    await email.execute.call(context, 0, 'sendBatch');

    const options = httpRequest.mock.calls[0][1];
    expect(options.headers['x-batch-validation']).toBe('permissive');
    expect(options.qs).toBeUndefined();
  });
});

describe('sub-resource pagination drift', () => {
  it.each([
    [
      'email listAttachments',
      email.execute,
      'listAttachments',
      { emailId: locator('e_1') },
      '/emails/e_1/attachments',
    ],
    [
      'received email listAttachments',
      receivingEmails.execute,
      'listAttachments',
      { receivedEmailId: locator('r_1') },
      '/emails/receiving/r_1/attachments',
    ],
    [
      'contact getTopics',
      contacts.execute,
      'getTopics',
      { contactIdGetTopics: locator('c_1') },
      '/contacts/c_1/topics',
    ],
    [
      'contact listSegments',
      contacts.execute,
      'listSegments',
      { contactIdListSegments: locator('c_1') },
      '/contacts/c_1/segments',
    ],
  ])(
    '%s follows cursors and pairs with the input item',
    async (_label, execute, operation, parameters, endpoint) => {
      vi.useFakeTimers();
      const { context, httpRequest } = createExecuteMock({
        parameters: { ...parameters, returnAll: true },
        responses: [
          { data: [{ id: 'a' }], has_more: true },
          { data: [{ id: 'b' }], has_more: false },
        ],
      });

      const pending = execute.call(context, 2, operation);
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(httpRequest.mock.calls[0][1].url).toBe(
        `https://api.resend.com${endpoint}`,
      );
      expect(httpRequest.mock.calls[1][1].qs.after).toBe('a');
      expect(result).toEqual([
        { json: { id: 'a' }, pairedItem: { item: 2 } },
        { json: { id: 'b' }, pairedItem: { item: 2 } },
      ]);
    },
  );

  it.each([
    ['email listAttachments', email.execute, 'listAttachments'],
    [
      'received email listAttachments',
      receivingEmails.execute,
      'listAttachments',
    ],
    ['contact getTopics', contacts.execute, 'getTopics'],
    ['contact listSegments', contacts.execute, 'listSegments'],
    ['automation listRuns', automations.execute, 'listRuns'],
  ])(
    '%s reads Return All and Limit from the current item',
    async (_label, execute, operation) => {
      const { context, httpRequest } = createExecuteMock({
        parameters: {
          emailId: locator('e_1'),
          receivedEmailId: locator('r_1'),
          contactIdGetTopics: locator('c_1'),
          contactIdListSegments: locator('c_1'),
          automationId: 'auto_1',
          automationRunStatus: [],
        },
        response: { data: [{ id: 'a' }, { id: 'b' }], has_more: true },
      });
      const perItem: Record<string, unknown[]> = {
        returnAll: [true, true, false],
        limit: [50, 50, 1],
      };
      const getNodeParameter = context.getNodeParameter;
      context.getNodeParameter = ((
        name: string,
        itemIndex: number,
        fallback?: unknown,
      ) =>
        name in perItem
          ? perItem[name][itemIndex]
          : getNodeParameter.call(
              context,
              name,
              itemIndex,
              fallback as never,
            )) as typeof context.getNodeParameter;

      const result = await execute.call(context, 2, operation);

      expect(httpRequest).toHaveBeenCalledTimes(1);
      expect(httpRequest.mock.calls[0][1].qs.limit).toBe(1);
      expect(result).toEqual([{ json: { id: 'a' }, pairedItem: { item: 2 } }]);
    },
  );

  it.each([
    ['received emails', receivingEmails.execute, '/emails/receiving'],
    ['templates', templates.execute, '/templates'],
    ['topics', topics.execute, '/topics'],
    ['contact properties', contactProperties.execute, '/contact-properties'],
    ['events', events.execute, '/events'],
    ['automations', automations.execute, '/automations'],
    ['broadcasts', broadcasts.execute, '/broadcasts'],
    ['domains', domains.execute, '/domains'],
    ['segments', segments.execute, '/segments'],
  ])(
    'lists %s with the configured limit',
    async (_label, execute, endpoint) => {
      const { context, httpRequest } = createExecuteMock({
        parameters: { returnAll: false, limit: 5 },
        response: { data: [], has_more: false },
      });

      await execute.call(context, 0, 'list');

      const options = httpRequest.mock.calls[0][1];
      expect(options.url).toBe(`https://api.resend.com${endpoint}`);
      expect(options.qs).toEqual({ limit: 5 });
    },
  );
});

describe('list operations', () => {
  it.each([
    ['broadcasts', broadcasts.execute, '/broadcasts'],
    ['domains', domains.execute, '/domains'],
    ['segments', segments.execute, '/segments'],
  ])(
    'returns every %s page when Return All is on',
    async (_label, execute, endpoint) => {
      vi.useFakeTimers();
      const { context, httpRequest } = createExecuteMock({
        parameters: { returnAll: true },
        responses: [
          { data: [{ id: 'a' }], has_more: true },
          { data: [{ id: 'b' }], has_more: false },
        ],
      });

      const pending = execute.call(context, 0, 'list');
      await vi.runAllTimersAsync();
      const result = await pending;

      expect(httpRequest.mock.calls[0][1].url).toBe(
        `https://api.resend.com${endpoint}`,
      );
      expect(httpRequest.mock.calls[1][1].qs.after).toBe('a');
      expect(result.map((item) => item.json.id)).toEqual(['a', 'b']);
    },
  );

  it('every List operation has Return All and Limit fields', () => {
    const { properties } = new Resend().description;
    const listResources = properties
      .filter(
        (property) =>
          property.name === 'operation' &&
          property.options?.some(
            (option) => 'value' in option && option.value === 'list',
          ),
      )
      .flatMap(
        (property) =>
          (property.displayOptions?.show?.resource ?? []) as string[],
      )
      .filter((resource) => resource !== 'securityChecks');
    const hasField = (name: string, resource: string) =>
      properties.some(
        (property) =>
          property.name === name &&
          (
            property.displayOptions?.show?.resource as string[] | undefined
          )?.includes(resource) &&
          (
            property.displayOptions?.show?.operation as string[] | undefined
          )?.includes('list'),
      );

    expect(listResources.length).toBeGreaterThan(10);
    expect(
      listResources.filter(
        (resource) =>
          !hasField('returnAll', resource) || !hasField('limit', resource),
      ),
    ).toEqual([]);
  });
});

describe('JSON fields', () => {
  it.each([
    [
      'automation create steps',
      automations.execute,
      'create',
      {
        automationName: 'Onboarding',
        automationSteps: '[{',
        automationConnections: '[]',
      },
      'Steps must be valid JSON',
    ],
    [
      'automation create connections',
      automations.execute,
      'create',
      {
        automationName: 'Onboarding',
        automationSteps: '[]',
        automationConnections: 'nope',
      },
      'Connections must be valid JSON',
    ],
    [
      'event create schema',
      events.execute,
      'create',
      { eventName: 'signup', eventSchema: '{type: object}' },
      'Schema must be valid JSON',
    ],
    [
      'event update schema',
      events.execute,
      'update',
      { eventIdentifier: 'signup', eventSchema: '{' },
      'Schema must be valid JSON',
    ],
    [
      'event send payload',
      events.execute,
      'send',
      {
        eventName: 'signup',
        identifyBy: 'contactId',
        contactId: 'c_1',
        eventPayload: "{'plan': 'pro'}",
      },
      'Payload must be valid JSON',
    ],
    [
      'segment create filter',
      segments.execute,
      'create',
      { segmentName: 'Active', segmentFilter: '{' },
      'Filter must be valid JSON',
    ],
  ])(
    'rejects invalid JSON in %s with a clear error',
    async (_label, execute, operation, parameters, message) => {
      const { context, httpRequest } = createExecuteMock({ parameters });

      await expect(execute.call(context, 0, operation)).rejects.toThrow(
        message,
      );
      expect(httpRequest).not.toHaveBeenCalled();
    },
  );
});

describe('automation list status filter', () => {
  it('can filter on draining automations', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        returnAll: false,
        limit: 5,
        automationStatusFilter: 'draining',
      },
      response: { data: [], has_more: false },
    });

    await automations.execute.call(context, 0, 'list');

    expect(httpRequest.mock.calls[0][1].qs).toMatchObject({
      status: 'draining',
    });
  });
});

describe('received email drift', () => {
  it('passes the html_format option', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        receivedEmailId: locator('r_1'),
        receivedEmailOptions: { htmlFormat: 'cid' },
      },
      response: { id: 'r_1' },
    });

    await receivingEmails.execute.call(context, 0, 'get');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({ html_format: 'cid' });
  });
});

describe('contact drift', () => {
  it('sends typed property values on create', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        email: 'ada@example.com',
        contactCreateFields: {
          properties: {
            properties: [
              { key: 'plan', value: 'pro' },
              { key: 'seats', type: 'number', value: '5' },
              { key: 'company', type: 'null', value: '' },
            ],
          },
          segments: { segments: [{ id: 'seg_1' }] },
        },
      },
    });

    await contacts.execute.call(context, 0, 'create');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      email: 'ada@example.com',
      properties: { plan: 'pro', seats: 5, company: null },
      segments: [{ id: 'seg_1' }],
    });
  });

  it('sends boolean property values on update', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        updateBy: 'id',
        contactId: locator('c_1'),
        contactUpdateFields: {
          properties: {
            properties: [{ key: 'vip', type: 'boolean', value: 'true' }],
          },
        },
      },
    });

    await contacts.execute.call(context, 0, 'update');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      properties: { vip: true },
    });
  });

  it('rejects non numeric values for number properties', async () => {
    const { context } = createExecuteMock({
      parameters: {
        email: 'ada@example.com',
        contactCreateFields: {
          properties: {
            properties: [{ key: 'seats', type: 'number', value: 'many' }],
          },
        },
      },
    });

    await expect(contacts.execute.call(context, 0, 'create')).rejects.toThrow(
      'Property "seats" must be a number',
    );
  });

  it.each([
    ['null', null],
    ['blank', '  '],
    ['non finite', '1e309'],
    ['boolean', true],
  ])('rejects %s values for number properties', async (_label, value) => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        email: 'ada@example.com',
        contactCreateFields: {
          properties: {
            properties: [{ key: 'seats', type: 'number', value }],
          },
        },
      },
    });

    await expect(contacts.execute.call(context, 0, 'create')).rejects.toThrow(
      'Property "seats" must be a number',
    );
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('lists contacts of a segment through the segment endpoint', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        returnAll: false,
        limit: 10,
        segmentIdFilter: locator('seg_1'),
      },
      response: { data: [] },
    });

    await contacts.execute.call(context, 0, 'list');

    const options = httpRequest.mock.calls[0][1];
    expect(options.url).toBe('https://api.resend.com/segments/seg_1/contacts');
    expect(options.qs).toEqual({ limit: 10 });
  });

  it('sends contact topic updates as an array body', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactIdUpdateTopics: locator('c_1'),
        topicsToUpdate: { topics: [{ id: 't_1', subscription: 'opt_out' }] },
      },
    });

    await contacts.execute.call(context, 0, 'updateTopics');

    expect(httpRequest.mock.calls[0][1].body).toEqual([
      { id: 't_1', subscription: 'opt_out' },
    ]);
  });
});

describe('contact property drift', () => {
  it('sends numeric fallback values for number properties', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyKey: 'seats',
        contactPropertyType: 'number',
        contactPropertyFallbackValue: '3',
      },
    });

    await contactProperties.execute.call(context, 0, 'create');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      key: 'seats',
      type: 'number',
      fallback_value: 3,
    });
  });

  it.each([
    ['non finite', '1e309'],
    ['blank', '  '],
  ])('rejects %s numeric fallback values', async (_label, value) => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyKey: 'seats',
        contactPropertyType: 'number',
        contactPropertyFallbackValue: value,
      },
    });

    await expect(
      contactProperties.execute.call(context, 0, 'create'),
    ).rejects.toThrow('Fallback Value must be a number for number properties');
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('creates a boolean property with a boolean fallback', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyKey: 'vip',
        contactPropertyType: 'boolean',
        contactPropertyFallbackValue: 'TRUE',
      },
    });

    await contactProperties.execute.call(context, 0, 'create');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      key: 'vip',
      type: 'boolean',
      fallback_value: true,
    });
  });

  it('rejects a boolean fallback that is not true or false', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyKey: 'vip',
        contactPropertyType: 'boolean',
        contactPropertyFallbackValue: 'yes',
      },
    });

    await expect(
      contactProperties.execute.call(context, 0, 'create'),
    ).rejects.toThrow(
      'Fallback Value must be true or false for boolean properties',
    );
    expect(httpRequest).not.toHaveBeenCalled();
  });
});

describe('contact property update', () => {
  it('sends a number fallback for number properties', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyId: locator('cp_1'),
        contactPropertyUpdateFields: { fallbackValue: '42' },
      },
      responses: [{ id: 'cp_1', type: 'number' }, { id: 'cp_1' }],
    });

    await contactProperties.execute.call(context, 0, 'update');

    expect(httpRequest.mock.calls[0][1].method).toBe('GET');
    expect(httpRequest.mock.calls[0][1].url).toBe(
      'https://api.resend.com/contact-properties/cp_1',
    );
    expect(httpRequest.mock.calls[1][1].method).toBe('PATCH');
    expect(httpRequest.mock.calls[1][1].body).toEqual({ fallback_value: 42 });
  });

  it('keeps a numeric-looking fallback as text for string properties', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyId: locator('cp_1'),
        contactPropertyUpdateFields: { fallbackValue: '007' },
      },
      responses: [{ id: 'cp_1', type: 'string' }, { id: 'cp_1' }],
    });

    await contactProperties.execute.call(context, 0, 'update');

    expect(httpRequest.mock.calls[1][1].body).toEqual({
      fallback_value: '007',
    });
  });

  it('skips the type lookup for a text fallback', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyId: locator('cp_1'),
        contactPropertyUpdateFields: { fallbackValue: 'free' },
      },
    });

    await contactProperties.execute.call(context, 0, 'update');

    expect(httpRequest).toHaveBeenCalledTimes(1);
    expect(httpRequest.mock.calls[0][1].method).toBe('PATCH');
    expect(httpRequest.mock.calls[0][1].body).toEqual({
      fallback_value: 'free',
    });
  });

  it.each([
    ['true', true],
    [' False ', false],
  ])(
    'sends a boolean fallback %j for boolean properties',
    async (value, sent) => {
      const { context, httpRequest } = createExecuteMock({
        parameters: {
          contactPropertyId: locator('cp_1'),
          contactPropertyUpdateFields: { fallbackValue: value },
        },
        responses: [{ id: 'cp_1', type: 'boolean' }, { id: 'cp_1' }],
      });

      await contactProperties.execute.call(context, 0, 'update');

      expect(httpRequest.mock.calls[0][1].method).toBe('GET');
      expect(httpRequest.mock.calls[1][1].body).toEqual({
        fallback_value: sent,
      });
    },
  );

  it('keeps "true" as text for string properties', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyId: locator('cp_1'),
        contactPropertyUpdateFields: { fallbackValue: 'true' },
      },
      responses: [{ id: 'cp_1', type: 'string' }, { id: 'cp_1' }],
    });

    await contactProperties.execute.call(context, 0, 'update');

    expect(httpRequest.mock.calls[1][1].body).toEqual({
      fallback_value: 'true',
    });
  });

  it('removes the fallback with null, ignoring Fallback Value', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        contactPropertyId: locator('cp_1'),
        contactPropertyUpdateFields: {
          fallbackValue: '42',
          removeFallbackValue: true,
        },
      },
    });

    await contactProperties.execute.call(context, 0, 'update');

    expect(httpRequest).toHaveBeenCalledTimes(1);
    expect(httpRequest.mock.calls[0][1].method).toBe('PATCH');
    expect(httpRequest.mock.calls[0][1].body).toEqual({ fallback_value: null });
  });
});

describe('template drift', () => {
  it('creates a template with snake case fields', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        templateName: 'Welcome',
        templateHtml: '<p>{{{COUNT}}}</p>',
        templateVariables: {
          variables: [{ key: 'COUNT', type: 'number', fallbackValue: '2' }],
        },
        templateCreateFields: {
          alias: 'welcome',
          replyTo: 'a@example.com, b@example.com',
          text: 'Count',
        },
      },
    });

    await templates.execute.call(context, 0, 'create');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      name: 'Welcome',
      html: '<p>{{{COUNT}}}</p>',
      alias: 'welcome',
      reply_to: ['a@example.com', 'b@example.com'],
      text: 'Count',
      variables: [{ key: 'COUNT', type: 'number', fallback_value: 2 }],
    });
  });

  it('sends an empty text to opt out of generated plain text', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        templateName: 'Welcome',
        templateHtml: '<p>Hi</p>',
        templateCreateFields: { text: '' },
      },
    });

    await templates.execute.call(context, 0, 'create');

    expect(httpRequest.mock.calls[0][1].body).toMatchObject({ text: '' });
  });

  it('maps reply to on update', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        templateId: locator('tmpl_1'),
        templateUpdateFields: { replyTo: 'a@example.com' },
      },
    });

    await templates.execute.call(context, 0, 'update');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      reply_to: ['a@example.com'],
    });
  });
});

describe('topic drift', () => {
  it('sends default_subscription on create', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        topicName: 'News',
        topicDefaultSubscription: 'opt_in',
        topicCreateOptions: {},
      },
    });

    await topics.execute.call(context, 0, 'create');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      name: 'News',
      default_subscription: 'opt_in',
    });
  });
});

describe('event drift', () => {
  it('sends contact_id when sending an event for a contact', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        eventName: 'signup',
        identifyBy: 'contactId',
        contactId: 'c_1',
      },
    });

    await events.execute.call(context, 0, 'send');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      event: 'signup',
      contact_id: 'c_1',
    });
  });
});

describe('automation drift', () => {
  it('filters automations by status', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        returnAll: false,
        limit: 50,
        automationStatusFilter: 'enabled',
      },
      response: { data: [] },
    });

    await automations.execute.call(context, 0, 'list');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({
      limit: 50,
      status: 'enabled',
    });
  });

  it('filters runs by status and paginates', async () => {
    vi.useFakeTimers();
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        automationId: 'auto_1',
        returnAll: true,
        automationRunStatus: ['failed', 'running'],
      },
      responses: [
        { data: [{ id: 'run_1' }], has_more: true },
        { data: [{ id: 'run_2' }], has_more: false },
      ],
    });

    const pending = automations.execute.call(context, 0, 'listRuns');
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(httpRequest).toHaveBeenCalledTimes(2);
    const options = httpRequest.mock.calls[0][1];
    expect(options.url).toBe('https://api.resend.com/automations/auto_1/runs');
    expect(options.qs).toMatchObject({ limit: 100, status: 'failed,running' });
    expect(httpRequest.mock.calls[1][1].qs).toMatchObject({
      status: 'failed,running',
      after: 'run_1',
    });
    expect(result.map((item) => item.json.id)).toEqual(['run_1', 'run_2']);
  });

  it.each([
    ['create', createDescription.find((p) => p.name === 'automationSteps')],
    [
      'update',
      (
        (updateDescription.find((p) => p.name === 'automationUpdateFields')
          ?.options ?? []) as INodeProperties[]
      ).find((p) => p.name === 'steps'),
    ],
  ])('documents skip_repeats steps on %s', (_operation, steps) => {
    expect(steps?.description).toContain('skip_repeats');
    expect(steps?.description).toContain('{"skip": "always"}');
    expect(steps?.description).toContain(
      '{"skip": "for", "duration": "7 days"}',
    );
  });

  it.each([{ skip: 'always' }, { skip: 'for', duration: '30 days' }])(
    'sends a skip_repeats step with config %j on create and update',
    async (config) => {
      const steps = [
        {
          key: 'trigger',
          type: 'trigger',
          config: { event_name: 'user.created' },
        },
        { key: 'once', type: 'skip_repeats', config },
        {
          key: 'welcome',
          type: 'send_email',
          config: { template: { id: 'tmpl_123' } },
        },
      ];
      const connections = [
        { from: 'trigger', to: 'once' },
        { from: 'once', to: 'welcome' },
      ];
      const created = createExecuteMock({
        parameters: {
          automationName: 'Welcome',
          automationSteps: JSON.stringify(steps),
          automationConnections: JSON.stringify(connections),
          additionalOptions: {},
        },
      });
      await automations.execute.call(created.context, 0, 'create');
      expect(created.httpRequest.mock.calls[0][1].body).toEqual({
        name: 'Welcome',
        steps,
        connections,
      });

      const updated = createExecuteMock({
        parameters: {
          automationId: 'auto_1',
          automationStatus: '',
          automationUpdateFields: {
            steps: JSON.stringify(steps),
            connections: JSON.stringify(connections),
          },
        },
      });
      await automations.execute.call(updated.context, 0, 'update');
      expect(updated.httpRequest.mock.calls[0][1].body).toEqual({
        steps,
        connections,
      });
    },
  );

  it.each([
    ['create', createDescription.find((p) => p.name === 'automationSteps')],
    [
      'update',
      (
        (updateDescription.find((p) => p.name === 'automationUpdateFields')
          ?.options ?? []) as INodeProperties[]
      ).find((p) => p.name === 'steps'),
    ],
  ])('documents topic_update steps on %s', (_operation, steps) => {
    expect(steps?.description).toContain('topic_update');
    expect(steps?.description).toContain(
      '{"topic_id": "&lt;topic ID&gt;", "subscription": "opt_in"}',
    );
    expect(steps?.description).toContain(
      '{"topic_id": "&lt;topic ID&gt;", "subscription": "opt_out"}',
    );
    expect(steps?.description).toContain(
      'Opting in does not clear a global unsubscribe, and opting out of every topic does not set one.',
    );
  });

  it.each(['opt_in', 'opt_out'] as const)(
    'sends a topic_update step with subscription %s on create and update',
    async (subscription) => {
      const steps = [
        {
          key: 'trigger',
          type: 'trigger',
          config: { event_name: 'user.created' },
        },
        {
          key: 'topic',
          type: 'topic_update',
          config: { topic_id: 'topic_1', subscription },
        },
      ];
      const connections = [{ from: 'trigger', to: 'topic' }];
      const created = createExecuteMock({
        parameters: {
          automationName: 'Topics',
          automationSteps: JSON.stringify(steps),
          automationConnections: JSON.stringify(connections),
          additionalOptions: {},
        },
      });
      await automations.execute.call(created.context, 0, 'create');
      expect(created.httpRequest.mock.calls[0][1].body).toEqual({
        name: 'Topics',
        steps,
        connections,
      });

      const updated = createExecuteMock({
        parameters: {
          automationId: 'auto_1',
          automationStatus: '',
          automationUpdateFields: {
            steps: JSON.stringify(steps),
            connections: JSON.stringify(connections),
          },
        },
      });
      await automations.execute.call(updated.context, 0, 'update');
      expect(updated.httpRequest.mock.calls[0][1].body).toEqual({
        steps,
        connections,
      });
    },
  );

  it('offers every run status the API filters by', () => {
    const status = listRunsDescription.find(
      (p) => p.name === 'automationRunStatus',
    );
    const options = (status?.options ?? []) as Array<{ value: string }>;
    const values = options.map((o) => o.value);
    expect(values).toEqual([
      'cancelled',
      'completed',
      'failed',
      'quota_exceeded',
      'running',
      'skipped',
    ]);
  });

  it('sends the quota_exceeded and skipped statuses as a filter', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        automationId: 'auto_1',
        returnAll: false,
        limit: 10,
        automationRunStatus: ['quota_exceeded', 'skipped'],
      },
      responses: [{ data: [], has_more: false }],
    });

    await automations.execute.call(context, 0, 'listRuns');

    expect(httpRequest.mock.calls[0][1].qs).toMatchObject({
      status: 'quota_exceeded,skipped',
    });
  });

  it('limits runs to the configured limit', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        automationId: 'auto_1',
        returnAll: false,
        limit: 20,
        automationRunStatus: [],
      },
      response: { data: [] },
    });

    await automations.execute.call(context, 0, 'listRuns');

    expect(httpRequest.mock.calls[0][1].qs).toEqual({ limit: 20 });
  });

  it('defaults the update status to unchanged', () => {
    const status = automations.descriptions.find(
      (property) => property.name === 'automationStatus',
    );
    expect(status?.default).toBe('');
  });

  it('rejects invalid JSON in steps or connections', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        automationId: 'auto_1',
        automationStatus: '',
        automationUpdateFields: { steps: '[{', connections: '[]' },
      },
    });

    await expect(
      automations.execute.call(context, 2, 'update'),
    ).rejects.toMatchObject({
      message: 'Steps must be valid JSON',
      context: { itemIndex: 2 },
    });
    expect(httpRequest).not.toHaveBeenCalled();
  });

  it('updates the name and graph without changing the status', async () => {
    const { context, httpRequest } = createExecuteMock({
      parameters: {
        automationId: 'auto_1',
        automationStatus: '',
        automationUpdateFields: {
          name: 'Renamed',
          steps: '[{"key":"trigger"}]',
          connections: '[]',
        },
      },
    });

    await automations.execute.call(context, 0, 'update');

    expect(httpRequest.mock.calls[0][1].body).toEqual({
      name: 'Renamed',
      steps: [{ key: 'trigger' }],
      connections: [],
    });
  });

  it('requires steps and connections together', async () => {
    const { context } = createExecuteMock({
      parameters: {
        automationId: 'auto_1',
        automationStatus: '',
        automationUpdateFields: { steps: '[]' },
      },
    });

    await expect(
      automations.execute.call(context, 0, 'update'),
    ).rejects.toThrow('Steps and Connections must be provided together');
  });
});
