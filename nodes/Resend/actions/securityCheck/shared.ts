import type { INodeProperties } from 'n8n-workflow';

export function createSecurityCheckIdField(
  operation: string,
  description: string,
): INodeProperties {
  return {
    displayName: 'Security Check',
    name: 'securityCheckId',
    type: 'options',
    required: true,
    default: 'sdks.up_to_date',
    displayOptions: {
      show: {
        resource: ['securityChecks'],
        operation: [operation],
      },
    },
    options: [
      { name: 'API Key Permissions', value: 'api_keys.least_privilege' },
      { name: 'API Key Usage', value: 'api_keys.recently_used' },
      { name: 'Member Sign-Ins', value: 'members.recently_signed_in' },
      { name: 'Member Two-Factor', value: 'members.mfa_enabled' },
      { name: 'OAuth App Usage', value: 'oauth_grants.recently_used' },
      { name: 'Resend Client Versions', value: 'sdks.up_to_date' },
      { name: 'Team Owners', value: 'team.owner_ratio' },
      { name: 'Team Two-Factor Requirement', value: 'team.mfa_required' },
    ],
    description,
  };
}
