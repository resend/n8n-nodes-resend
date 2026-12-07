import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest } from '../../transport';
import { parseJsonField } from '../../utils/json';
import { idempotencyHeaders, idempotencyKeyField } from '../inboxThread/shared';

export const description: INodeProperties[] = [
  {
    displayName: 'Event Name',
    name: 'eventName',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'user.created',
    displayOptions: {
      show: {
        resource: ['events'],
        operation: ['send'],
      },
    },
    description:
      'The name of the event to trigger. Must match the event name configured in an Automation trigger step. Sending a name that does not exist yet creates that event.',
  },
  {
    displayName: 'Identify By',
    name: 'identifyBy',
    type: 'options',
    required: true,
    options: [
      { name: 'Contact ID', value: 'contactId' },
      { name: 'Email', value: 'email' },
    ],
    default: 'email',
    displayOptions: {
      show: {
        resource: ['events'],
        operation: ['send'],
      },
    },
    description: 'Whether to identify the contact by ID or email address',
  },
  {
    displayName: 'Contact ID',
    name: 'contactId',
    type: 'string',
    required: true,
    default: '',
    placeholder: '7f2e4a3b-dfbc-4e9a-8b2c-5f3a1d6e7c8b',
    displayOptions: {
      show: {
        resource: ['events'],
        operation: ['send'],
        identifyBy: ['contactId'],
      },
    },
    description: 'The ID of the contact to run the workflow for',
  },
  {
    displayName: 'Email',
    name: 'contactEmail',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'user@example.com',
    displayOptions: {
      show: {
        resource: ['events'],
        operation: ['send'],
        identifyBy: ['email'],
      },
    },
    description: 'The email address to run the workflow for',
  },
  {
    displayName: 'Payload (JSON)',
    name: 'eventPayload',
    type: 'json',
    default: '',
    displayOptions: {
      show: {
        resource: ['events'],
        operation: ['send'],
      },
    },
    description:
      'An optional object containing custom data to pass to the workflow. This data can be used in template variables and conditions.',
  },
  {
    displayName: 'Additional Options',
    name: 'additionalOptions',
    type: 'collection',
    placeholder: 'Add Option',
    default: {},
    displayOptions: {
      show: {
        resource: ['events'],
        operation: ['send'],
      },
    },
    options: [
      idempotencyKeyField(
        'A unique key, up to 256 characters, to ensure the event is sent only once. Useful for retries to prevent duplicate Automation runs. A retry with the same key, event and contact within 24 hours returns the first successful response and starts no runs. A failed request is not stored, so you can retry it with the same key.',
      ),
    ],
  },
];

export async function execute(
  this: IExecuteFunctions,
  index: number,
): Promise<INodeExecutionData[]> {
  const event = this.getNodeParameter('eventName', index) as string;
  const identifyBy = this.getNodeParameter('identifyBy', index) as string;

  const body: IDataObject = { event };

  if (identifyBy === 'contactId') {
    body.contact_id = this.getNodeParameter('contactId', index) as string;
  } else {
    body.email = this.getNodeParameter('contactEmail', index) as string;
  }

  const payloadRaw = this.getNodeParameter('eventPayload', index, '') as
    | string
    | object;
  if (payloadRaw) {
    body.payload =
      typeof payloadRaw === 'string' && payloadRaw.trim()
        ? parseJsonField.call(this, payloadRaw, 'Payload', index)
        : payloadRaw;
  }

  const options = this.getNodeParameter(
    'additionalOptions',
    index,
    {},
  ) as IDataObject;

  const response = await apiRequest.call(
    this,
    'POST',
    '/events/send',
    body,
    undefined,
    idempotencyHeaders(options),
  );

  return [{ json: response, pairedItem: { item: index } }];
}
