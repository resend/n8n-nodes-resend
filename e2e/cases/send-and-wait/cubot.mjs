import {
  CUBOT,
  expectButtons,
  expectPage,
  expectResumed,
  expectWaiting,
  KNOWN_ISSUE,
  ONE_EMAIL,
  RECORDED,
  sentEmail,
  setUp,
  start,
} from './_common.mjs';

export default {
  name: 'send and wait: a Cubot phone\'s browser, whose user agent says "bot", records approved: true on its first GET',
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    const { workflowId, path } = await setUp(t);
    await start(t, path);
    const { Approve } = expectButtons(t, await sentEmail(t), { Approve: true });
    await expectWaiting(t, workflowId);
    await expectPage(
      t,
      await t.open(Approve, { userAgent: CUBOT }),
      RECORDED,
      'the Approve link on a Cubot phone',
    );
    await expectResumed(t, workflowId, { approved: true });
  },
  expect: { requests: [ONE_EMAIL] },
};
