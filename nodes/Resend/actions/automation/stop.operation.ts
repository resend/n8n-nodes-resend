import type {
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest } from '../../transport';

export const description: INodeProperties[] = [
  {
    displayName: 'Automation ID',
    name: 'automationId',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'c9b16d4f-ba6c-4e2e-b044-6bf4404e57fd',
    displayOptions: {
      show: {
        resource: ['automations'],
        operation: ['stop'],
      },
    },
    description: 'The unique identifier of the automation to stop',
  },
  {
    displayName: 'Let Runs Finish',
    name: 'drain',
    type: 'boolean',
    default: false,
    displayOptions: {
      show: {
        resource: ['automations'],
        operation: ['stop'],
      },
    },
    description:
      'Whether to let the runs in progress finish instead of cancelling them. No new runs start either way. The automation is then draining until its last run ends, and disabled after that.',
  },
];

export async function execute(
  this: IExecuteFunctions,
  index: number,
): Promise<INodeExecutionData[]> {
  const automationId = this.getNodeParameter('automationId', index) as string;
  const drain = this.getNodeParameter('drain', index, false) as boolean;

  const response = await apiRequest.call(
    this,
    'POST',
    `/automations/${encodeURIComponent(automationId)}/stop`,
    drain ? { drain: true } : undefined,
  );

  return [{ json: response, pairedItem: { item: index } }];
}
