import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { apiRequest } from '../../transport';
import { parseJsonField } from '../../utils/json';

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
        operation: ['update'],
      },
    },
    description: 'The unique identifier of the automation to update',
  },
  {
    displayName: 'Status',
    name: 'automationStatus',
    type: 'options',
    options: [
      { name: 'Enabled', value: 'enabled' },
      { name: 'Disabled', value: 'disabled' },
      { name: 'Unchanged', value: '' },
    ],
    default: '',
    displayOptions: {
      show: {
        resource: ['automations'],
        operation: ['update'],
      },
    },
    description:
      'The status of the automation. Choose Unchanged to keep the current status.',
  },
  {
    displayName: 'Update Fields',
    name: 'automationUpdateFields',
    type: 'collection',
    placeholder: 'Add Field',
    default: {},
    displayOptions: {
      show: {
        resource: ['automations'],
        operation: ['update'],
      },
    },
    options: [
      {
        displayName: 'Connections (JSON)',
        name: 'connections',
        type: 'json',
        default: '[]',
        description:
          'An array of connection objects between steps. Must be provided together with Steps. The graph of an enabled automation cannot be updated.',
      },
      {
        displayName: 'Name',
        name: 'name',
        type: 'string',
        default: '',
        description: 'The new name of the automation',
      },
      {
        displayName: 'Steps (JSON)',
        name: 'steps',
        type: 'json',
        default: '[]',
        description:
          'An array of step objects that replaces the automation graph. Must be provided together with Connections. The graph of an enabled automation cannot be updated. Step types: trigger, send_email, delay, wait_for_event, condition, contact_update, contact_delete, add_to_segment, skip_repeats, topic_update. A skip_repeats step lets each contact through once: {"skip": "always"} blocks repeat arrivals until the contact has not reached the step for 180 days, while {"skip": "for", "duration": "7 days"} lets the contact through once per window (1 hour to 90 days). A topic_update step opts the contact in or out of one topic: {"topic_id": "&lt;topic ID&gt;", "subscription": "opt_in"} or {"topic_id": "&lt;topic ID&gt;", "subscription": "opt_out"}. Opting in does not clear a global unsubscribe, and opting out of every topic does not set one.',
      },
    ],
  },
];

export async function execute(
  this: IExecuteFunctions,
  index: number,
): Promise<INodeExecutionData[]> {
  const automationId = this.getNodeParameter('automationId', index) as string;
  const status = this.getNodeParameter('automationStatus', index, '') as string;
  const updateFields = this.getNodeParameter(
    'automationUpdateFields',
    index,
    {},
  ) as {
    connections?: string | object;
    name?: string;
    steps?: string | object;
  };

  const body: IDataObject = {};
  if (status) {
    body.status = status;
  }
  if (updateFields.name) {
    body.name = updateFields.name;
  }
  const hasSteps = updateFields.steps !== undefined;
  const hasConnections = updateFields.connections !== undefined;
  if (hasSteps !== hasConnections) {
    throw new NodeOperationError(
      this.getNode(),
      'Steps and Connections must be provided together',
      { itemIndex: index },
    );
  }
  if (hasSteps && hasConnections) {
    body.steps = parseJsonField.call(this, updateFields.steps, 'Steps', index);
    body.connections = parseJsonField.call(
      this,
      updateFields.connections,
      'Connections',
      index,
    );
  }
  if (Object.keys(body).length === 0) {
    throw new NodeOperationError(
      this.getNode(),
      'Provide a status, name, or steps and connections to update',
      { itemIndex: index },
    );
  }

  const response = await apiRequest.call(
    this,
    'PATCH',
    `/automations/${encodeURIComponent(automationId)}`,
    body,
  );

  return [{ json: response, pairedItem: { item: index } }];
}
