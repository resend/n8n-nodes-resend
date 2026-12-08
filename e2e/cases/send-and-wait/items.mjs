import {
  BROWSER,
  expectButtons,
  expectPage,
  expectResumed,
  expectWaiting,
  ITEMS,
  KNOWN_ISSUE,
  ONE_EMAIL,
  RECORDED,
  sentEmail,
  setUp,
  start,
} from './_common.mjs';

export default {
  name: 'send and wait: 3 input items send 1 email, and one approval resumes the workflow with 1 item',
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    const { workflowId, path } = await setUp(t, { splitQuery: true });
    // Split Out makes the three query values three items.
    await start(t, path, '?n=1&n=2&n=3');
    const { Approve } = expectButtons(t, await sentEmail(t), { Approve: true });
    await expectWaiting(t, workflowId);
    await expectPage(
      t,
      await t.open(Approve, { userAgent: BROWSER }),
      RECORDED,
      'the Approve link',
    );
    const execution = await expectResumed(t, workflowId, { approved: true });
    t.check(
      execution.steps[ITEMS]?.items,
      [{ n: '1' }, { n: '2' }, { n: '3' }],
      'the items Send and Wait got',
    );
  },
  // One email for the three items, checked once the workflow is done.
  expect: { requests: [ONE_EMAIL] },
};
