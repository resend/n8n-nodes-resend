import assert from 'node:assert/strict';
import { any, fromStep, ref, rl } from '../_helpers.mjs';
import { FROM } from './_common.mjs';

const plain = (subject, to = 'delivered@resend.dev') => ({
  from: FROM,
  to,
  subject,
  html: '<p>batch</p>',
});

const batch = (name, emails, batchOptions = {}) => ({
  name,
  resource: 'email',
  operation: 'sendBatch',
  params: { emails: { emails }, batchOptions },
});

const get = (name, path) => ({
  name,
  resource: 'email',
  operation: 'retrieve',
  params: { emailId: rl(`={{ $('Send batch').first().json.${path} }}`) },
});

export default {
  name: 'emails: batch with a template, idempotency, strict and permissive validation, scheduling',
  steps: [
    {
      name: 'Create template',
      resource: 'templates',
      operation: 'create',
      params: {
        templateName: 'batch template',
        templateFrom: FROM,
        templateSubject: 'template subject',
        templateHtml: '<p>Hello {{{NAME}}} from e2e</p>',
        templateVariables: {
          variables: [{ key: 'NAME', type: 'string', fallbackValue: 'friend' }],
        },
      },
    },
    {
      name: 'Publish template',
      resource: 'templates',
      operation: 'publish',
      params: { templateIdPublish: rl(ref('Create template')) },
    },
    batch(
      'Send batch',
      [
        {
          from: FROM,
          to: 'delivered@resend.dev',
          subject: 'batch plain',
          useTemplate: false,
          emailFormat: 'both',
          html: '<p>batch html</p>',
          text: 'batch text',
          additionalOptions: {
            cc: 'delivered+cc@resend.dev',
            bcc: 'delivered+bcc@resend.dev',
            replyTo: 'delivered+reply@resend.dev',
            tags: { tags: [{ name: 'e2e', value: 'run' }] },
            headers: {
              headers: [{ name: 'X-Entity-Ref-ID', value: 'batch' }],
            },
          },
        },
        {
          to: 'delivered@resend.dev',
          useTemplate: true,
          templateId: ref('Create template'),
          templateVariables: { variables: [{ key: 'NAME', value: 'Batchy' }] },
        },
      ],
      { validation_mode: 'strict' },
    ),
    get('Get batch plain', 'data[0].id'),
    get('Get batch template', 'data[1].id'),
    batch('Send batch idem 1', [plain('batch idem')], {
      idempotency_key: 'batch-idem',
    }),
    batch('Send batch idem 2', [plain('batch idem')], {
      idempotency_key: 'batch-idem',
    }),
    batch(
      'Send batch permissive',
      [plain('permissive ok'), plain('permissive bad', 'not-an-email')],
      { validation_mode: 'permissive' },
    ),
    batch(
      'Send batch strict invalid',
      [plain('strict ok'), plain('strict bad', 'not-an-email')],
      { validation_mode: 'strict' },
    ),
    batch('Send batch missing from', [
      { to: 'delivered@resend.dev', subject: 'no from', html: '<p>x</p>' },
    ]),
    // Resend schedules each batch email on its own (its scheduling docs).
    batch('Send batch scheduled', [
      {
        ...plain('batch scheduled'),
        additionalOptions: { scheduledAt: '2026-01-15T12:00:00.000Z' },
      },
    ]),
    {
      name: 'Get batch scheduled',
      resource: 'email',
      operation: 'retrieve',
      params: {
        emailId: rl("={{ $('Send batch scheduled').first().json.data[0].id }}"),
      },
    },
  ],
  expect: {
    steps: {
      'Create template': { json: { id: any('string') } },
      'Send batch': {
        json: { data: [{ id: any('string') }, { id: any('string') }] },
      },
      'Get batch plain': {
        json: {
          id: fromStep('Send batch', 'data[0].id'),
          subject: 'batch plain',
          html: '<p>batch html</p>',
          text: 'batch text',
          cc: ['delivered+cc@resend.dev'],
          bcc: ['delivered+bcc@resend.dev'],
          reply_to: ['delivered+reply@resend.dev'],
          tags: [{ name: 'e2e', value: 'run' }],
        },
      },
      'Get batch template': {
        json: {
          id: fromStep('Send batch', 'data[1].id'),
          from: FROM,
          subject: 'template subject',
          html: '<p>Hello Batchy from e2e</p>',
        },
      },
      'Send batch idem 2': {
        json: { data: [{ id: fromStep('Send batch idem 1', 'data[0].id') }] },
      },
      'Send batch permissive': {
        json: {
          data: [{ id: any('string') }],
          errors: [{ index: 1, message: /Invalid .to. field/ }],
        },
      },
      'Send batch strict invalid': {
        error: { statusCode: 422, description: /Invalid .to. field/ },
      },
      'Send batch missing from': {
        error: { message: /From and Subject are required/ },
      },
      'Get batch scheduled': {
        json: {
          last_event: 'scheduled',
          scheduled_at: '2026-01-15T12:00:00.000Z',
        },
      },
    },
    requests: [
      {
        step: 'Send batch',
        method: 'POST',
        path: '/emails/batch',
        headers: { 'x-batch-validation': 'strict' },
        body: [
          {
            from: FROM,
            to: ['delivered@resend.dev'],
            subject: 'batch plain',
            html: '<p>batch html</p>',
            text: 'batch text',
            cc: ['delivered+cc@resend.dev'],
            bcc: ['delivered+bcc@resend.dev'],
            reply_to: ['delivered+reply@resend.dev'],
            tags: [{ name: 'e2e', value: 'run' }],
            headers: { 'X-Entity-Ref-ID': 'batch' },
          },
          {
            to: ['delivered@resend.dev'],
            template: {
              id: fromStep('Create template'),
              variables: { NAME: 'Batchy' },
            },
          },
        ],
        count: 1,
      },
      {
        step: 'Send batch idem 2',
        method: 'POST',
        path: '/emails/batch',
        headers: { 'Idempotency-Key': 'batch-idem' },
        count: 1,
      },
      {
        step: 'Send batch missing from',
        method: 'POST',
        path: '/emails/batch',
        count: 0,
      },
    ],
    state(account) {
      // The idempotent retry and the strict batch added nothing.
      assert.deepEqual(
        account.outbox.map((e) => e.subject),
        [
          'batch plain',
          'template subject',
          'batch idem',
          'permissive ok',
          'batch scheduled',
        ],
      );
    },
  },
};
