import {
  confirmation,
  expectButtons,
  expectPage,
  expectResumed,
  expectStillWaiting,
  expectWaiting,
  KNOWN_ISSUE,
  ONE_EMAIL,
  RECORDED,
  sentEmail,
  setUp,
  start,
} from './_common.mjs';

export default {
  name: 'send and wait: a GET without a user agent gets a confirmation page and records nothing; a POST records approved: true',
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    const { workflowId, path } = await setUp(t);
    await start(t, path);
    const { Approve } = expectButtons(t, await sentEmail(t), { Approve: true });
    await expectWaiting(t, workflowId);
    // Browsers always send a user agent; a client without one is likely a
    // link scanner or a chat preview.
    await expectPage(
      t,
      await t.open(Approve),
      confirmation('Approve'),
      'the Approve link without a user agent',
    );
    await expectStillWaiting(t, workflowId, 'after the GET');
    await expectPage(
      t,
      await t.open(Approve, { method: 'POST' }),
      RECORDED,
      'a POST to the Approve link without a user agent',
    );
    await expectResumed(t, workflowId, { approved: true });
  },
  expect: { requests: [ONE_EMAIL] },
};
