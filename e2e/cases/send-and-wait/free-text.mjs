import {
  BROWSER,
  expectButtons,
  expectPage,
  expectResumed,
  expectWaiting,
  formTarget,
  KNOWN_ISSUE,
  ONE_EMAIL,
  RECORDED,
  sentEmail,
  setUp,
  start,
} from './_common.mjs';

/** The free text form: a required `response` and a Submit button. */
const FORM =
  /<form method="POST">\s*<textarea name="response"[^>]*required><\/textarea>\s*<button type="submit">Submit<\/button>\s*<\/form>/;

export default {
  name: 'send and wait: free text, the Respond link opens a form that posts back to its own signed URL and resumes with the text',
  kind: 'server',
  knownIssue: KNOWN_ISSUE,
  async run(t) {
    const { workflowId, path } = await setUp(t, {
      params: { responseType: 'freeText' },
    });
    await start(t, path);
    const { Respond } = expectButtons(t, await sentEmail(t), { Respond: true });
    await expectWaiting(t, workflowId);
    const page = await t.open(Respond, { userAgent: BROWSER });
    const html = await page.text();
    t.check(
      { status: page.status, html },
      { status: 200, html: FORM },
      'the form',
    );
    // The form has no action, so a browser posts it to the URL it came
    // from: the signed link, query string and all.
    const target = formTarget(html, Respond);
    t.check(target, Respond, 'where the form posts');
    await expectPage(
      t,
      await t.open(target, {
        userAgent: BROWSER,
        form: { response: 'looks good' },
      }),
      RECORDED,
      'submitting the form',
    );
    await expectResumed(t, workflowId, { text: 'looks good' });
  },
  expect: { requests: [ONE_EMAIL] },
};
