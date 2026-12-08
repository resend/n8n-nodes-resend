import {
  BROWSER,
  expectButtons,
  expectPage,
  expectResumed,
  expectWaiting,
  KNOWN_ISSUE,
  NO_ACTION,
  ONE_EMAIL,
  RECORDED,
  sentEmail,
  setUp,
  start,
} from './_common.mjs';

export default {
  name: 'send and wait: a browser opening the Approve link resumes the workflow with approved: true',
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    const { workflowId, path } = await setUp(t);
    await start(t, path);
    const { Approve } = expectButtons(t, await sentEmail(t), { Approve: true });
    await expectWaiting(t, workflowId);
    await expectPage(
      t,
      await t.open(Approve, { userAgent: BROWSER }),
      RECORDED,
      'the Approve link',
    );
    await expectResumed(t, workflowId, { approved: true });
    // The response is in: a second click has nothing to do.
    await expectPage(
      t,
      await t.open(Approve, { userAgent: BROWSER }),
      NO_ACTION,
      'the Approve link, opened again',
    );
  },
  expect: { requests: [ONE_EMAIL] },
};
