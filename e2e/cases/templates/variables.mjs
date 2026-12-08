import assert from 'node:assert/strict';
import { absent, fromStep, ref, rl } from '../_helpers.mjs';
import {
  FROM,
  getTemplate,
  retrieveEmail,
  sendWithTemplate,
  templateStep,
} from './_common.mjs';

const TEMPLATE = fromStep('Create template');
const template = ref('Create template');
const publish = (name) =>
  templateStep(name, 'publish', { templateIdPublish: rl(template) });

export default {
  name: 'templates: a variable without a fallback is required; sends use the published version until it is published again',
  steps: [
    templateStep('Create template', 'create', {
      templateName: 'welcome',
      templateFrom: FROM,
      templateSubject: 'Welcome, {{{NAME}}}',
      templateHtml: '<p>Welcome, {{{NAME}}}! Your plan: {{{PLAN}}}</p>',
      templateVariables: {
        variables: [
          { key: 'NAME', type: 'string' },
          { key: 'PLAN', type: 'string', fallbackValue: 'free' },
        ],
      },
    }),
    publish('Publish template'),
    sendWithTemplate('Send without NAME', template),
    sendWithTemplate('Send with NAME', template, { NAME: 'Ada' }),
    retrieveEmail('Retrieve first', ref('Send with NAME')),
    templateStep('Edit template', 'update', {
      templateId: rl(template),
      templateUpdateFields: { html: '<p>Hi {{{NAME}}}, plan {{{PLAN}}}</p>' },
    }),
    getTemplate('Get edited', template),
    sendWithTemplate('Send after edit', template, { NAME: 'Bob' }),
    retrieveEmail('Retrieve after edit', ref('Send after edit')),
    publish('Publish again'),
    getTemplate('Get republished', template),
    sendWithTemplate('Send after republish', template, { NAME: 'Cy' }),
    retrieveEmail('Retrieve after republish', ref('Send after republish')),
  ],
  expect: {
    steps: {
      'Publish template': { json: { id: TEMPLATE } },
      'Send without NAME': {
        error: { statusCode: 422, description: /NAME/ },
      },
      'Retrieve first': {
        json: {
          subject: 'Welcome, Ada',
          html: '<p>Welcome, Ada! Your plan: free</p>',
        },
      },
      'Get edited': {
        json: {
          status: 'published',
          html: '<p>Hi {{{NAME}}}, plan {{{PLAN}}}</p>',
          has_unpublished_versions: true,
        },
      },
      // The edit is not published yet, so the published version is sent.
      'Retrieve after edit': {
        json: { html: '<p>Welcome, Bob! Your plan: free</p>' },
      },
      'Get republished': { json: { has_unpublished_versions: false } },
      'Retrieve after republish': {
        json: { subject: 'Welcome, Cy', html: '<p>Hi Cy, plan free</p>' },
      },
    },
    requests: [
      {
        step: 'Create template',
        method: 'POST',
        path: '/templates',
        body: {
          variables: [
            { key: 'NAME', type: 'string', fallback_value: absent },
            { key: 'PLAN', type: 'string', fallback_value: 'free' },
          ],
        },
        count: 1,
      },
      {
        step: 'Send without NAME',
        method: 'POST',
        path: '/emails',
        body: { template: { id: TEMPLATE, variables: absent } },
        count: 1,
      },
    ],
    state(account) {
      // The send without NAME sent nothing.
      assert.deepEqual(
        account.outbox.map((email) => email.subject),
        ['Welcome, Ada', 'Welcome, Bob', 'Welcome, Cy'],
      );
    },
  },
};
