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
  TEAMS,
} from './_common.mjs';

export default {
  name: "send and wait: Teams' link preview gets a confirmation page and records nothing; posting it records approved: true",
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    const { workflowId, path } = await setUp(t);
    await start(t, path);
    const { Approve } = expectButtons(t, await sentEmail(t), { Approve: true });
    await expectWaiting(t, workflowId);
    await expectPage(
      t,
      await t.open(Approve, { userAgent: TEAMS }),
      confirmation('Approve'),
      'the Approve link, opened by Teams',
    );
    await expectStillWaiting(t, workflowId, 'after Teams opened the link');
    // The page's button posts back to the link. Had the preview recorded
    // a response, this would find nothing to do.
    await expectPage(
      t,
      await t.open(Approve, { userAgent: TEAMS, form: {} }),
      RECORDED,
      "the confirmation page's button",
    );
    await expectResumed(t, workflowId, { approved: true });
  },
  expect: { requests: [ONE_EMAIL] },
};
