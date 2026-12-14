import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { apiRequest } from '../../transport';

export const description: INodeProperties[] = [
  {
    displayName: 'Key',
    name: 'contactPropertyKey',
    type: 'string',
    required: true,
    default: '',
    placeholder: 'company_name',
    displayOptions: {
      show: {
        resource: ['contactProperties'],
        operation: ['create'],
      },
    },
    description:
      'Unique identifier for the property using lowercase letters, numbers, and underscores (e.g., company_name, signup_date). Used to reference the property when creating/updating contacts.',
  },
  {
    displayName: 'Type',
    name: 'contactPropertyType',
    type: 'options',
    required: true,
    default: 'string',
    displayOptions: {
      show: {
        resource: ['contactProperties'],
        operation: ['create'],
      },
    },
    options: [
      { name: 'String', value: 'string' },
      { name: 'Number', value: 'number' },
      { name: 'Boolean', value: 'boolean' },
    ],
    description:
      'The data type for this property. Use String for text values, Number for numeric values like quantities or prices, Boolean for true/false values.',
  },
  {
    displayName: 'Fallback Value',
    name: 'contactPropertyFallbackValue',
    type: 'string',
    default: '',
    placeholder: 'Acme Corp',
    displayOptions: {
      show: {
        resource: ['contactProperties'],
        operation: ['create'],
      },
    },
    description:
      'Default value used in email templates when the property is not set for a contact. Ensures templates render correctly even with missing data. For number properties enter a number, for boolean properties true or false.',
  },
];

export async function execute(
  this: IExecuteFunctions,
  index: number,
): Promise<INodeExecutionData[]> {
  const key = this.getNodeParameter('contactPropertyKey', index) as string;
  const type = this.getNodeParameter('contactPropertyType', index) as string;
  const fallbackValue = this.getNodeParameter(
    'contactPropertyFallbackValue',
    index,
    '',
  ) as string;

  const body: IDataObject = { key, type };

  if (fallbackValue !== '' && fallbackValue !== undefined) {
    if (type === 'number') {
      const numericFallback = Number(fallbackValue);
      if (
        String(fallbackValue).trim() === '' ||
        !Number.isFinite(numericFallback)
      ) {
        throw new NodeOperationError(
          this.getNode(),
          'Fallback Value must be a number for number properties',
          { itemIndex: index },
        );
      }
      body.fallback_value = numericFallback;
    } else if (type === 'boolean') {
      const normalized = String(fallbackValue).trim().toLowerCase();
      if (normalized !== 'true' && normalized !== 'false') {
        throw new NodeOperationError(
          this.getNode(),
          'Fallback Value must be true or false for boolean properties',
          { itemIndex: index },
        );
      }
      body.fallback_value = normalized === 'true';
    } else {
      body.fallback_value = fallbackValue;
    }
  }

  const response = await apiRequest.call(
    this,
    'POST',
    '/contact-properties',
    body,
  );

  return [{ json: response, pairedItem: { item: index } }];
}
