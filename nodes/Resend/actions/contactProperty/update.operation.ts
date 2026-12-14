import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeProperties,
} from 'n8n-workflow';
import { apiRequest } from '../../transport';
import {
  createDynamicIdField,
  resolveDynamicIdValue,
} from '../../utils/dynamicFields';

export const description: INodeProperties[] = [
  createDynamicIdField({
    fieldName: 'contactPropertyId',
    resourceName: 'contactProperty',
    displayName: 'Contact Property',
    required: true,
    placeholder: 'b6d24b8e-af0b-4c3c-be0c-359bbd97381e',
    description:
      'The unique identifier of the contact property to update. Obtain from the List Contact Properties operation.',
    displayOptions: {
      show: {
        resource: ['contactProperties'],
        operation: ['update'],
      },
    },
  }),
  {
    displayName: 'Update Fields',
    name: 'contactPropertyUpdateFields',
    type: 'collection',
    placeholder: 'Add Field',
    default: {},
    displayOptions: {
      show: {
        resource: ['contactProperties'],
        operation: ['update'],
      },
    },
    options: [
      {
        displayName: 'Fallback Value',
        name: 'fallbackValue',
        type: 'string',
        default: '',
        placeholder: 'Acme Corp',
        description:
          'New default value used in email templates when the property is not set on a contact. For number properties enter a number, for boolean properties true or false.',
      },
      {
        displayName: 'Remove Fallback Value',
        name: 'removeFallbackValue',
        type: 'boolean',
        default: false,
        description:
          'Whether to remove the fallback value, so the property has none. Overrides Fallback Value.',
      },
    ],
  },
];

export async function execute(
  this: IExecuteFunctions,
  index: number,
): Promise<INodeExecutionData[]> {
  const contactPropertyId = resolveDynamicIdValue(
    this,
    'contactPropertyId',
    index,
  );
  const updateFields = this.getNodeParameter(
    'contactPropertyUpdateFields',
    index,
    {},
  ) as {
    fallbackValue?: string;
    removeFallbackValue?: boolean;
  };

  const endpoint = `/contact-properties/${encodeURIComponent(contactPropertyId)}`;
  const body: IDataObject = {};
  const { fallbackValue, removeFallbackValue } = updateFields;
  if (removeFallbackValue) {
    // Resend removes the fallback when it is set to null.
    body.fallback_value = null;
  } else if (fallbackValue !== undefined) {
    body.fallback_value = fallbackValue;

    // Number and boolean properties need a fallback of their own type;
    // Resend rejects "42" or "true" with a 422. The field is a string, so look
    // up the property's type when the value could be a number or a boolean.
    // Other values are sent as they are.
    const text = String(fallbackValue).trim();
    const numericFallback = Number(fallbackValue);
    const isNumeric = text !== '' && Number.isFinite(numericFallback);
    const lowered = text.toLowerCase();
    const isBoolean = lowered === 'true' || lowered === 'false';
    if (isNumeric || isBoolean) {
      const property = await apiRequest.call(this, 'GET', endpoint);
      if (property.type === 'number' && isNumeric) {
        body.fallback_value = numericFallback;
      } else if (property.type === 'boolean' && isBoolean) {
        body.fallback_value = lowered === 'true';
      }
    }
  }

  const response = await apiRequest.call(this, 'PATCH', endpoint, body);

  return [{ json: response, pairedItem: { item: index } }];
}
