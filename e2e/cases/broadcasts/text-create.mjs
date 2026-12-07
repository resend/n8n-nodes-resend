import { createBroadcast } from './_common.mjs';

const SEGMENT = '5e900000-0000-4000-8000-000000000001';

export default {
  name: 'broadcasts: a create with empty Text Content sends text "" to opt out of the generated plain text',
  knownIssue: {
    issue:
      "pending: Broadcast Create drops an empty Text Content, so a new broadcast can't opt out of the generated plain text (Update sends it since #218)",
    // Only the missing `text: ''` is excused; any other failure still
    // fails the case.
    match:
      /^no POST \/broadcasts \(step "Create without plain text"\) request matched/,
  },
  setup: { segments: [{ id: SEGMENT, name: 'Readers' }] },
  steps: [
    createBroadcast('Create without plain text', SEGMENT, {
      broadcastCreateOptions: { name: 'no plain text', text: '' },
    }),
  ],
  expect: {
    requests: [
      {
        step: 'Create without plain text',
        method: 'POST',
        path: '/broadcasts',
        body: { name: 'no plain text', text: '' },
      },
    ],
  },
};
