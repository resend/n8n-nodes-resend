import type {
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest } from '../../transport';

export const description: INodeProperties[] = [];

export async function execute(
  this: IExecuteFunctions,
): Promise<INodeExecutionData[]> {
  const response = await apiRequest.call(
    this,
    'POST',
    '/security-checks/recheck',
  );

  return [{ json: response, pairedItem: { item: 0 } }];
}
