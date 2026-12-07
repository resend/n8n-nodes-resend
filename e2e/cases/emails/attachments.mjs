import assert from 'node:assert/strict';
import { any, fromStep, ref, rl, textFile } from '../_helpers.mjs';
import { MISSING_ID, send } from './_common.mjs';

const NOTE = 'e2e attachment body';
/** A 1×1 PNG. */
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const emailId = rl(ref('Send with attachments'));

export default {
  name: 'emails: attachments from binary data and a URL arrive with their names and sizes',
  steps: [
    send(
      'Send with attachments',
      {
        subject: 'attachments',
        html: '<p><img src="cid:e2eimg"></p>',
        additionalOptions: {
          attachments: {
            attachments: [
              {
                attachmentType: 'binaryData',
                binaryPropertyName: 'data',
                filename: 'e2e-note.txt',
              },
              {
                attachmentType: 'binaryData',
                binaryPropertyName: 'img',
                filename: 'pixel.png',
                content_id: 'e2eimg',
                content_type: 'image/png',
              },
              {
                attachmentType: 'url',
                fileUrl: 'https://www.example.com/',
                filename: 'example.html',
                content_type: 'text/html',
              },
            ],
          },
        },
      },
      {
        input: [
          {
            $binary: {
              ...textFile(NOTE, { fileName: 'from-binary.txt' }),
              img: {
                data: PIXEL,
                mimeType: 'image/png',
                fileName: 'pixel.png',
              },
            },
          },
        ],
      },
    ),
    {
      name: 'List attachments',
      resource: 'email',
      operation: 'listAttachments',
      params: { emailId, returnAll: false, limit: 10 },
    },
    {
      name: 'List attachments limit 1',
      resource: 'email',
      operation: 'listAttachments',
      params: { emailId, returnAll: false, limit: 1 },
    },
    {
      name: 'Get attachment',
      resource: 'email',
      operation: 'getAttachment',
      params: {
        emailId,
        attachmentId:
          "={{ $('List attachments').all().find((i) => i.json.filename === 'e2e-note.txt')?.json.id }}",
      },
    },
    {
      name: 'Get attachment missing',
      resource: 'email',
      operation: 'getAttachment',
      params: { emailId, attachmentId: MISSING_ID },
    },
    send('Send missing binary', {
      subject: 'missing binary',
      html: '<p>x</p>',
      additionalOptions: {
        attachments: {
          attachments: [
            {
              attachmentType: 'binaryData',
              binaryPropertyName: 'nope',
              filename: 'x.txt',
            },
          ],
        },
      },
    }),
  ],
  expect: {
    steps: {
      'Send with attachments': { items: 1, json: { id: any('string') } },
      'List attachments': {
        json: [
          {
            id: any('string'),
            filename: 'e2e-note.txt',
            size: Buffer.byteLength(NOTE),
            content_disposition: 'attachment',
          },
          {
            filename: 'pixel.png',
            size: Buffer.from(PIXEL, 'base64').length,
            content_type: 'image/png',
            content_id: 'e2eimg',
            content_disposition: 'inline',
          },
          { filename: 'example.html', content_type: 'text/html' },
        ],
      },
      'List attachments limit 1': { items: 1 },
      'Get attachment': {
        json: {
          id: fromStep('List attachments'),
          filename: 'e2e-note.txt',
          download_url: /^https:\/\//,
        },
      },
      'Get attachment missing': {
        error: { statusCode: 404, description: /Attachment not found/ },
      },
      'Send missing binary': {
        error: { message: /Binary property .{1,3}nope.{1,3} not found/ },
      },
    },
    requests: [
      {
        step: 'Send with attachments',
        method: 'POST',
        path: '/emails',
        body: {
          attachments: [
            {
              filename: 'e2e-note.txt',
              content: Buffer.from(NOTE).toString('base64'),
            },
            {
              filename: 'pixel.png',
              content: PIXEL,
              content_id: 'e2eimg',
              content_type: 'image/png',
            },
            {
              filename: 'example.html',
              path: 'https://www.example.com/',
              content_type: 'text/html',
            },
          ],
        },
        count: 1,
      },
      {
        step: 'List attachments limit 1',
        method: 'GET',
        path: '/emails/{email_id}/attachments',
        query: { limit: '1' },
        count: 1,
      },
      {
        step: 'Send missing binary',
        method: 'POST',
        path: '/emails',
        count: 0,
      },
    ],
    state(account) {
      assert.deepEqual(
        account.outbox[0].attachments.map(({ filename, size }) => ({
          filename,
          size,
        })),
        [
          { filename: 'e2e-note.txt', size: Buffer.byteLength(NOTE) },
          { filename: 'pixel.png', size: Buffer.from(PIXEL, 'base64').length },
          // The fake never fetches a URL attachment, so it has no size.
          { filename: 'example.html', size: 0 },
        ],
      );
    },
  },
};
