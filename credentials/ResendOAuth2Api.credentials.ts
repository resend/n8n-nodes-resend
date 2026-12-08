import type {
  ICredentialTestRequest,
  ICredentialType,
  INodeProperties,
} from 'n8n-workflow';

export class ResendOAuth2Api implements ICredentialType {
  name = 'resendOAuth2Api';

  extends = ['oAuth2Api'];

  displayName = 'Resend OAuth2 API';

  documentationUrl =
    'https://resend.com/docs/guides/building-a-resend-oauth-client';

  icon = {
    light: 'file:resend-icon-black.svg',
    dark: 'file:resend-icon-white.svg',
  } as const;

  properties: INodeProperties[] = [
    {
      displayName:
        'This one-click connection requires a recent version of n8n. If the <b>Connect</b> button does not work, update n8n, or use the <b>Resend API</b> credential (API key) instead.',
      name: 'versionNotice',
      type: 'notice',
      default: '',
    },
    {
      displayName:
        "Getting a 400 error when connecting? Check the <b>OAuth Redirect URL</b> shown above, it must be a public <code>https://</code> URL. If it shows an internal address like <code>http://n8n.local:5678</code>, your n8n instance's public URL is misconfigured. Set the <code>WEBHOOK_URL</code> environment variable to your instance's real HTTPS address (e.g. <code>https://your-n8n-domain.com/</code>) and restart n8n.",
      name: 'redirectUrlNotice',
      type: 'notice',
      default: '',
    },
    {
      displayName: 'Server URL',
      name: 'serverUrl',
      type: 'hidden',
      default: 'https://api.resend.com',
    },
    {
      displayName: 'Use Dynamic Client Registration',
      name: 'useDynamicClientRegistration',
      type: 'hidden',
      default: true,
    },
  ];

  /**
   * n8n sends this request with the connection's access token and, on a
   * 401, refreshes the token and sends it again (as n8n 2.50.8 does).
   * Without a `test`, n8n only checks that the credential holds a token.
   *
   * Listing domains needs the `full_access` scope. Every connection made
   * with this credential has it: n8n asks Resend for every scope Resend's
   * metadata lists (`full_access emails:send`). A token with `emails:send`
   * alone could pass no test short of sending an email.
   */
  test: ICredentialTestRequest = {
    request: {
      baseURL: 'https://api.resend.com',
      url: '/domains',
      method: 'GET',
      headers: { 'User-Agent': 'n8n-nodes-resend' },
    },
  };
}
