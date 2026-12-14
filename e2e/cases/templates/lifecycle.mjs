import assert from 'node:assert/strict';
import { absent, any, CLOCK_START, fromStep, ref, rl } from '../_helpers.mjs';
import {
  FROM,
  getTemplate,
  retrieveEmail,
  sendWithTemplate,
  templateStep,
} from './_common.mjs';

const TEMPLATE = fromStep('Create template');
const template = ref('Create template');
const OTHER = fromStep('Create other template');

export default {
  name: 'templates: create, get by id or alias, update, list, publish, send with variables, duplicate, delete',
  steps: [
    templateStep('Create template', 'create', {
      templateName: 'template',
      templateFrom: FROM,
      templateSubject: 'about {{{PRODUCT}}}',
      templateHtml: '<p>{{{PRODUCT}}} costs {{{PRICE}}}</p>',
      templateVariables: {
        variables: [
          { key: 'PRODUCT', type: 'string', fallbackValue: 'widget' },
          { key: 'PRICE', type: 'number', fallbackValue: '25' },
        ],
      },
      templateCreateFields: {
        alias: 'e2e-tpl',
        replyTo: 'delivered@resend.dev',
        text: '{{{PRODUCT}}} costs {{{PRICE}}}',
      },
    }),
    getTemplate('Get template', template),
    getTemplate('Get template by alias', 'e2e-tpl'),
    templateStep('Update template', 'update', {
      templateId: rl(template),
      templateUpdateFields: {
        name: 'template renamed',
        subject: 'updated about {{{PRODUCT}}}',
        html: '<p>updated {{{PRODUCT}}} costs {{{PRICE}}}</p>',
        replyTo: 'delivered@resend.dev, bounced@resend.dev',
      },
      templateVariables: {
        variables: [
          { key: 'PRODUCT', type: 'string', fallbackValue: 'gizmo' },
          { key: 'PRICE', type: 'number', fallbackValue: '25' },
        ],
      },
    }),
    getTemplate('Get updated template', template),
    // A second template, so the list limits have something to cut.
    templateStep('Create other template', 'create', {
      templateName: 'other',
      templateHtml: '<p>other</p>',
    }),
    templateStep('List templates', 'list', { returnAll: false, limit: 20 }),
    templateStep('List templates limit 1', 'list', {
      returnAll: false,
      limit: 1,
    }),
    templateStep('List all templates', 'list', { returnAll: true }),
    sendWithTemplate('Send before publish', template),
    templateStep('Publish template', 'publish', {
      templateIdPublish: rl(template),
    }),
    getTemplate('Get published template', template),
    sendWithTemplate('Send with template', template, { PRODUCT: 'gadget' }),
    retrieveEmail('Retrieve sent email', ref('Send with template')),
    templateStep('Duplicate template', 'duplicate', {
      templateIdDuplicate: rl(template),
    }),
    getTemplate('Get duplicate template', ref('Duplicate template')),
    templateStep('Delete duplicate template', 'delete', {
      templateId: rl(ref('Duplicate template')),
    }),
    templateStep('Delete template', 'delete', { templateId: rl(template) }),
    getTemplate('Get deleted template', template),
  ],
  expect: {
    steps: {
      'Create template': { json: { id: any('string') } },
      'Get template': {
        json: {
          id: TEMPLATE,
          name: 'template',
          alias: 'e2e-tpl',
          from: FROM,
          subject: 'about {{{PRODUCT}}}',
          text: '{{{PRODUCT}}} costs {{{PRICE}}}',
          reply_to: ['delivered@resend.dev'],
          status: 'draft',
          published_at: null,
          variables: [
            // Resend answers a fallback as a string, whatever the type (spec).
            { key: 'PRODUCT', type: 'string', fallback_value: 'widget' },
            { key: 'PRICE', type: 'number', fallback_value: '25' },
          ],
        },
      },
      'Get template by alias': { json: { id: TEMPLATE } },
      'Update template': { json: { id: TEMPLATE } },
      'Get updated template': {
        json: {
          name: 'template renamed',
          subject: 'updated about {{{PRODUCT}}}',
          html: /updated/,
          reply_to: ['delivered@resend.dev', 'bounced@resend.dev'],
          variables: [
            { key: 'PRODUCT', type: 'string', fallback_value: 'gizmo' },
            { key: 'PRICE', type: 'number', fallback_value: '25' },
          ],
        },
      },
      'List templates': {
        json: [
          { id: OTHER, name: 'other' },
          { id: TEMPLATE, name: 'template renamed' },
        ],
      },
      'List templates limit 1': { json: [{ id: OTHER }] },
      'List all templates': { json: [{ id: OTHER }, { id: TEMPLATE }] },
      'Send before publish': {
        error: { statusCode: 422, description: /not published/ },
      },
      'Publish template': { json: { id: TEMPLATE } },
      'Get published template': {
        json: {
          status: 'published',
          published_at: CLOCK_START,
          has_unpublished_versions: false,
        },
      },
      'Send with template': { json: { id: any('string') } },
      'Retrieve sent email': {
        json: {
          id: fromStep('Send with template'),
          to: ['delivered@resend.dev'],
          from: FROM,
          subject: 'updated about gadget',
          html: '<p>updated gadget costs 25</p>',
        },
      },
      'Duplicate template': { json: { id: any('string') } },
      'Get duplicate template': {
        json: {
          id: fromStep('Duplicate template'),
          name: 'template renamed (copy)',
          subject: 'updated about {{{PRODUCT}}}',
          status: 'draft',
          alias: absent,
        },
      },
      'Delete duplicate template': {
        json: { id: fromStep('Duplicate template'), deleted: true },
      },
      'Delete template': { json: { id: TEMPLATE, deleted: true } },
      'Get deleted template': {
        error: { statusCode: 404, description: /Template not found/ },
      },
    },
    requests: [
      {
        step: 'Create template',
        method: 'POST',
        path: '/templates',
        body: {
          name: 'template',
          alias: 'e2e-tpl',
          reply_to: ['delivered@resend.dev'],
          variables: [
            { key: 'PRODUCT', type: 'string', fallback_value: 'widget' },
            // The node sends a number variable's fallback as a number.
            { key: 'PRICE', type: 'number', fallback_value: 25 },
          ],
        },
        count: 1,
      },
      {
        step: 'List templates limit 1',
        method: 'GET',
        path: '/templates',
        query: { limit: '1' },
        count: 1,
      },
      {
        step: 'Send with template',
        method: 'POST',
        path: '/emails',
        body: {
          to: ['delivered@resend.dev'],
          from: absent,
          subject: absent,
          template: { id: TEMPLATE, variables: { PRODUCT: 'gadget' } },
        },
        count: 1,
      },
    ],
    state(account) {
      const templates = [...account.store.collection('/templates').values()];
      assert.deepEqual(
        templates.map((t) => t.name),
        ['other'],
      );
      // Only the send after publishing went out, from the template.
      assert.equal(account.outbox.length, 1);
      assert.match(account.outbox[0].template_id, /^[0-9a-f-]{36}$/);
    },
  },
};
