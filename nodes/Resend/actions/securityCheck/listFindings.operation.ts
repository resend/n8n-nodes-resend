import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest } from '../../transport';
import { createSecurityCheckIdField } from './shared';

export const description: INodeProperties[] = [
  createSecurityCheckIdField(
    'listFindings',
    "The security check whose findings to list. Findings of member checks aren't available through the API: view them in the Resend dashboard. Use an expression to pass any other check ID.",
  ),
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
    `/security-checks/${encodeURIComponent(securityCheckId)}/findings`,
  );

  const findings = (response.data as IDataObject[] | undefined) ?? [];
  return findings.map((finding) => ({
    json: finding,
    pairedItem: { item: index },
  }));
}
