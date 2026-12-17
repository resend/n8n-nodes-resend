import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest, createListExecutionData } from '../../transport';

export const description: INodeProperties[] = [];

export async function execute(
  this: IExecuteFunctions,
): Promise<INodeExecutionData[]> {
  const response = await apiRequest.call(this, 'GET', '/security-checks');
  return createListExecutionData.call(
    this,
    (response.data as IDataObject[] | undefined) ?? [],
  );
}
