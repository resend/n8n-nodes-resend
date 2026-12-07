import assert from 'node:assert/strict';
import { absent, any, fromStep, ref, rl } from '../_helpers.mjs';
import { FROM, send } from './_common.mjs';

const FULL = fromStep('Send full');
const TEXT = fromStep('Send text');
const IDEM = fromStep('Send idem 1');
const idempotent = {
  subject: 'idempotent',
  html: '<p>idem</p>',
  additionalOptions: { idempotencyKey: 'send-idem' },
};

export default {
  name: 'emails: send in every format, retry with an idempotency key, retrieve, list, share, metrics',
  steps: [
    send('Send full', {
      subject: 'send full',
      emailFormat: 'html',
      html: '<p>html body</p>',
      additionalOptions: {
        cc: 'delivered+cc@resend.dev',
        bcc: 'delivered+bcc@resend.dev',
        replyTo: 'delivered+reply1@resend.dev, delivered+reply2@resend.dev',
        tags: {
          tags: [
            { name: 'e2e', value: 'run' },
            { name: 'kind', value: 'send_full' },
          ],
        },
        headers: {
          headers: [{ name: 'X-Entity-Ref-ID', value: 'send-full' }],
        },
      },
    }),
    send('Send text', {
      subject: 'send text',
      emailFormat: 'text',
      text: 'plain text body',
    }),
    send('Send both', {
      subject: 'send both',
      emailFormat: 'both',
      html: '<p>both html</p>',
      text: 'both text',
    }),
    send('Send idem 1', idempotent),
    send('Send idem 2', idempotent),
    send('Send bad address', {
      to: 'not-an-email',
      subject: 'bad',
      html: '<p>x</p>',
    }),
    send('Send missing subject', { subject: '', html: '<p>x</p>' }),
    {
      name: 'Send template without id',
      resource: 'email',
      operation: 'send',
      params: {
        to: 'delivered@resend.dev',
        useTemplate: true,
        emailTemplateId: rl(''),
      },
    },
    {
      name: 'Get full',
      resource: 'email',
      operation: 'retrieve',
      params: { emailId: rl(ref('Send full')) },
    },
    {
      name: 'Get text',
      resource: 'email',
      operation: 'retrieve',
      params: { emailId: rl(ref('Send text')) },
    },
    {
      name: 'Get both',
      resource: 'email',
      operation: 'retrieve',
      params: { emailId: rl(ref('Send both')) },
    },
    {
      name: 'List emails',
      resource: 'email',
      operation: 'list',
      params: { returnAll: false, limit: 10 },
    },
    {
      name: 'Share email',
      resource: 'email',
      operation: 'share',
      params: { emailIdShare: rl(ref('Send full')), expiresIn: '10m' },
    },
    {
      name: 'Share default expiry',
      resource: 'email',
      operation: 'share',
      params: { emailIdShare: rl(ref('Send text')) },
    },
    {
      name: 'Share too long',
      resource: 'email',
      operation: 'share',
      params: { emailIdShare: rl(ref('Send full')), expiresIn: '72h' },
    },
    {
      name: 'Get metrics',
      resource: 'email',
      operation: 'getMetrics',
      params: {
        metricsOptions: {
          emailIds: `${ref('Send full')}, {{ $('Send text').first().json.id }}`,
          metrics: ['received', 'sent', 'delivered'],
        },
      },
    },
    {
      name: 'Get metrics by period',
      resource: 'email',
      operation: 'getMetrics',
      params: {
        metricsOptions: {
          dimensions: ['period'],
          granularity: 'daily',
          // The fake clock starts at 2026-01-15T10:00Z.
          startDate: '2026-01-13',
          endDate: '2026-01-15',
          metrics: ['sent'],
        },
      },
    },
    {
      name: 'Get metrics bad combo',
      resource: 'email',
      operation: 'getMetrics',
      params: { metricsOptions: { dimensions: ['email', 'broadcast'] } },
    },
  ],
  expect: {
    steps: {
      'Send full': { json: { id: any('string') } },
      'Send idem 2': { json: { id: IDEM } },
      'Send bad address': {
        error: { statusCode: 422, description: /Invalid .to. field/ },
      },
      'Send missing subject': {
        error: { message: /From and Subject are required/ },
      },
      'Send template without id': {
        error: { message: /Template Name or ID is required/ },
      },
      'Get full': {
        json: {
          object: 'email',
          id: FULL,
          from: FROM,
          to: ['delivered@resend.dev'],
          cc: ['delivered+cc@resend.dev'],
          bcc: ['delivered+bcc@resend.dev'],
          reply_to: [
            'delivered+reply1@resend.dev',
            'delivered+reply2@resend.dev',
          ],
          subject: 'send full',
          html: '<p>html body</p>',
          text: null,
          tags: [
            { name: 'e2e', value: 'run' },
            { name: 'kind', value: 'send_full' },
          ],
          last_event: 'delivered',
        },
      },
      'Get text': {
        json: { id: TEXT, text: 'plain text body', html: null },
      },
      'Get both': {
        json: {
          id: fromStep('Send both'),
          html: '<p>both html</p>',
          text: 'both text',
        },
      },
      'List emails': {
        json: [
          { id: IDEM, subject: 'idempotent', html: absent },
          { id: fromStep('Send both') },
          { id: TEXT },
          { id: FULL },
        ],
      },
      'Share email': {
        json: { object: 'email', id: FULL, url: /^https:\/\// },
      },
      'Share default expiry': { json: { id: TEXT, url: /^https:\/\// } },
      'Share too long': {
        error: { statusCode: 422, description: /must not exceed 48 hours/ },
      },
      'Get metrics': {
        json: {
          object: 'metrics',
          totals: { received: 2, sent: 2, delivered: 2 },
        },
      },
      'Get metrics by period': {
        json: {
          object: 'metrics',
          dimensions: ['period'],
          granularity: 'daily',
          totals: { sent: 4 },
          data: [
            { period: '2026-01-13', sent: 0 },
            { period: '2026-01-14', sent: 0 },
            { period: '2026-01-15', sent: 4 },
          ],
        },
      },
      'Get metrics bad combo': { error: { message: /cannot be combined/ } },
    },
    requests: [
      {
        step: 'Send full',
        method: 'POST',
        path: '/emails',
        body: {
          from: FROM,
          to: ['delivered@resend.dev'],
          subject: 'send full',
          html: '<p>html body</p>',
          text: absent,
          cc: ['delivered+cc@resend.dev'],
          bcc: ['delivered+bcc@resend.dev'],
          reply_to: [
            'delivered+reply1@resend.dev',
            'delivered+reply2@resend.dev',
          ],
          tags: [
            { name: 'e2e', value: 'run' },
            { name: 'kind', value: 'send_full' },
          ],
          headers: { 'X-Entity-Ref-ID': 'send-full' },
        },
        count: 1,
      },
      {
        step: 'Send text',
        method: 'POST',
        path: '/emails',
        body: { text: 'plain text body', html: absent },
        count: 1,
      },
      {
        step: 'Send idem 1',
        method: 'POST',
        path: '/emails',
        headers: { 'Idempotency-Key': 'send-idem' },
        count: 1,
      },
      {
        step: 'Send idem 2',
        method: 'POST',
        path: '/emails',
        headers: { 'Idempotency-Key': 'send-idem' },
        count: 1,
      },
      {
        step: 'Send missing subject',
        method: 'POST',
        path: '/emails',
        count: 0,
      },
      {
        step: 'Send template without id',
        method: 'POST',
        path: '/emails',
        count: 0,
      },
      {
        step: 'List emails',
        method: 'GET',
        path: '/emails',
        query: { limit: '10' },
        count: 1,
      },
      {
        step: 'Share email',
        method: 'POST',
        path: '/emails/{email_id}/share',
        body: { expires_in: '10m' },
        count: 1,
      },
      {
        step: 'Get metrics',
        method: 'GET',
        path: '/emails/metrics',
        query: {
          metrics: 'received,sent,delivered',
          email_id: (v) => typeof v === 'string' && v.split(',').length === 2,
        },
        count: 1,
      },
      {
        step: 'Get metrics by period',
        method: 'GET',
        path: '/emails/metrics',
        query: {
          dimensions: 'period',
          granularity: 'daily',
          start_date: '2026-01-13',
          end_date: '2026-01-15',
          metrics: 'sent',
        },
        count: 1,
      },
      {
        step: 'Get metrics bad combo',
        method: 'GET',
        path: '/emails/metrics',
        count: 0,
      },
    ],
    state(account) {
      // The retry with the same Idempotency-Key sent nothing new.
      assert.deepEqual(
        account.outbox.map((e) => e.subject),
        ['send full', 'send text', 'send both', 'idempotent'],
      );
    },
  },
};
