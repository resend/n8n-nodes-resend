import {
  BROWSER,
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

/** n8n refuses the link: 401 or 403. */
const refused = (status) => status === 401 || status === 403;

/** `url` with its query parameter `name` set to `value`, or dropped. */
function withParam(url, name, value) {
  const out = new URL(url);
  if (value === undefined) out.searchParams.delete(name);
  else out.searchParams.set(name, value);
  return out.href;
}

export default {
  name: 'send and wait: a resume link with a tampered signature gets 401 or 403 and the workflow stays waiting',
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    const { workflowId, path } = await setUp(t);
    await start(t, path);
    const { Approve } = expectButtons(t, await sentEmail(t), { Approve: true });
    await expectWaiting(t, workflowId);
    const signature = new URL(Approve).searchParams.get('signature');
    const flipped = `${signature.slice(0, -1)}${signature.endsWith('0') ? '1' : '0'}`;
    const tampered = {
      'a changed signature': withParam(Approve, 'signature', flipped),
      // The signature covers the query: it was made for approved=true.
      'approved=false under the signature for true': withParam(
        Approve,
        'approved',
        'false',
      ),
      'no signature': withParam(Approve, 'signature'),
    };
    for (const [what, link] of Object.entries(tampered)) {
      const res = await t.open(link, { userAgent: BROWSER });
      await res.text();
      t.check(res.status, refused, `the status for ${what}`);
    }
    await expectStillWaiting(t, workflowId, 'after the tampered links');
    // The link as sent still records.
    await expectPage(
      t,
      await t.open(Approve, { userAgent: BROWSER }),
      RECORDED,
      'the Approve link as sent',
    );
    await expectResumed(t, workflowId, { approved: true });
  },
  expect: { requests: [ONE_EMAIL] },
};
