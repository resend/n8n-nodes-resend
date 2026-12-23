import type {
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest } from '../../transport';
import { createSecurityCheckIdField } from './shared';

export const description: INodeProperties[] = [
  createSecurityCheckIdField(
    'get',
    'The security check to retrieve. Use an expression to pass any other check ID.',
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
    `/security-checks/${encodeURIComponent(securityCheckId)}`,
  );

  return [{ json: response, pairedItem: { item: index } }];
}
