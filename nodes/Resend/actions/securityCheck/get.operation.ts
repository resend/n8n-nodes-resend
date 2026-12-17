import type {
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest } from '../../transport';

export const description: INodeProperties[] = [
  {
    displayName: 'Security Check',
    name: 'securityCheckId',
    type: 'options',
    required: true,
    default: 'sdks.up_to_date',
    displayOptions: {
      show: {
        resource: ['securityChecks'],
        operation: ['get'],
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
    description:
      'The security check to retrieve. Use an expression to pass any other check ID.',
  },
];

export async function execute(
  this: IExecuteFunctions,
  index: number,
): Promise<INodeExecutionData[]> {
  const securityCheckId = this.getNodeParameter(
    'securityCheckId',
    index,
  ) as string;

  const response = await apiRequest.call(
    this,
    'GET',
    `/security-checks/${encodeURIComponent(securityCheckId)}`,
  );

  return [{ json: response, pairedItem: { item: index } }];
}
