import type { IDataObject, IExecuteFunctions } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';

/**
 * Parses a JSON parameter. Values that are already objects (from an
 * expression) pass through. Invalid JSON throws a node error that names the
 * field, instead of a bare SyntaxError.
 */
export function parseJsonField(
  this: IExecuteFunctions,
  value: string | object | undefined,
  label: string,
  index: number,
): IDataObject | IDataObject[] | undefined {
  if (typeof value !== 'string') {
    return value as IDataObject | IDataObject[] | undefined;
  }
  try {
    return JSON.parse(value) as IDataObject | IDataObject[];
  } catch {
    throw new NodeOperationError(
      this.getNode(),
      `${label} must be valid JSON`,
      { itemIndex: index },
    );
  }
}
