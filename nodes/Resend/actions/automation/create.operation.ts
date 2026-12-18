import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest } from '../../transport';
import { parseJsonField } from '../../utils/json';

export const description: INodeProperties[] = [
  {
    displayName: 'Name',
    name: 'automationName',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'Welcome series',
    displayOptions: {
      show: {
        resource: ['automations'],
        operation: ['create'],
      },
    },
    description: 'The name of the automation',
  },
  {
    displayName: 'Steps (JSON)',
    name: 'automationSteps',
    type: 'json',
    required: true,
    default:
      '[\n  {\n    "key": "trigger",\n    "type": "trigger",\n    "config": { "event_name": "user.created" }\n  }\n]',
    displayOptions: {
      show: {
        resource: ['automations'],
        operation: ['create'],
      },
    },
    description:
      'An array of step objects that define the automation\'s actions. Must include at least one trigger step. Step types: trigger, send_email, delay, wait_for_event, condition, contact_update, contact_delete, add_to_segment, skip_repeats, topic_update. A skip_repeats step lets each contact through once: {"skip": "always"} blocks repeat arrivals until the contact has not reached the step for 180 days, while {"skip": "for", "duration": "7 days"} lets the contact through once per window (1 hour to 90 days). A topic_update step opts the contact in or out of one topic: {"topic_id": "&lt;topic ID&gt;", "subscription": "opt_in"} or {"topic_id": "&lt;topic ID&gt;", "subscription": "opt_out"}. Opting in does not clear a global unsubscribe, and opting out of every topic does not set one.',
  },
  {
    displayName: 'Connections (JSON)',
    name: 'automationConnections',
    type: 'json',
    required: true,
    default: '[]',
    displayOptions: {
      show: {
        resource: ['automations'],
        operation: ['create'],
      },
    },
    description:
      'An array of connection objects that define the links between steps. Can be an empty array for single-step automations.',
  },
  {
    displayName: 'Additional Options',
    name: 'additionalOptions',
    type: 'collection',
    placeholder: 'Add Option',
    default: {},
    displayOptions: {
      show: {
        resource: ['automations'],
        operation: ['create'],
      },
    },
    options: [
      {
        displayName: 'Status',
        name: 'status',
        type: 'options',
        options: [
          { name: 'Enabled', value: 'enabled' },
          { name: 'Disabled', value: 'disabled' },
        ],
        default: 'disabled',
        description: 'The status of the automation. Defaults to disabled.',
      },
    ],
  },
];

export async function execute(
  this: IExecuteFunctions,
  index: number,
): Promise<INodeExecutionData[]> {
  const name = this.getNodeParameter('automationName', index) as string;
  const steps = this.getNodeParameter('automationSteps', index) as
    | string
    | object;
  const connections = this.getNodeParameter('automationConnections', index) as
    | string
    | object;
  const additionalOptions = this.getNodeParameter(
    'additionalOptions',
    index,
    {},
  ) as {
    status?: string;
  };

  const body: IDataObject = {
    name,
    steps: parseJsonField.call(this, steps, 'Steps', index),
    connections: parseJsonField.call(this, connections, 'Connections', index),
  };

  if (additionalOptions.status) {
    body.status = additionalOptions.status;
  }

  const response = await apiRequest.call(this, 'POST', '/automations', body);

  return [{ json: response, pairedItem: { item: index } }];
}
