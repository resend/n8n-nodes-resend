import {
  BROWSER,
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
  name: 'send and wait: approve and decline buttons with their own labels; the decline link resumes with approved: false',
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    const { workflowId, path } = await setUp(t, {
      params: {
        approvalOptions: {
          values: {
            approvalType: 'double',
            approveLabel: 'Ship it',
            disapproveLabel: 'Hold',
          },
        },
      },
    });
    await start(t, path);
    const links = expectButtons(t, await sentEmail(t), {
      Hold: false,
      'Ship it': true,
    });
    await expectWaiting(t, workflowId);
    // A link preview gets there first: its confirmation page names the
    // decline button.
    await expectPage(
      t,
      await t.open(links.Hold),
      confirmation('Hold'),
      'the Hold link without a user agent',
    );
    await expectStillWaiting(t, workflowId, 'after the preview');
    await expectPage(
      t,
      await t.open(links.Hold, { userAgent: BROWSER }),
      RECORDED,
      'the Hold link in a browser',
    );
    await expectResumed(t, workflowId, { approved: false });
  },
  expect: { requests: [ONE_EMAIL] },
};
