import type { INodeProperties } from 'n8n-workflow';

import * as disconnect from './disconnect.operation';
import * as getUsage from './getUsage.operation';
import * as listGrants from './listGrants.operation';
import * as revokeGrant from './revokeGrant.operation';

export { execute } from './execute';
export { disconnect, getUsage, listGrants, revokeGrant };

const operationOptions: INodeProperties['options'] = [
  {
    name: 'Disconnect',
    value: 'disconnect',
    description:
      'Revoke the connected Resend OAuth2 grant, ending the connection to your Resend account',
    action: 'Disconnect the resend account',
  },
  {
    name: 'Get Usage',
    value: 'getUsage',
    description:
      "Retrieve the account's current email, contact, and segment usage along with its plan limits",
    action: 'Get account usage',
  },
  {
    name: 'List Grants',
    value: 'listGrants',
    description:
      'Retrieve the OAuth grants issued by your team, including revoked ones',
    action: 'List oauth grants',
  },
  {
    name: 'Revoke Grant',
    value: 'revokeGrant',
    description:
      'Revoke an OAuth grant by ID, immediately disconnecting that OAuth client',
    action: 'Revoke an oauth grant',
  },
];

const operation = (
  defaultOperation: string,
  version: NonNullable<
    NonNullable<INodeProperties['displayOptions']>['show']
  >['@version'],
): INodeProperties => ({
  displayName: 'Operation',
  name: 'operation',
  type: 'options',
  noDataExpression: true,
  displayOptions: {
    show: {
      resource: ['account'],
      '@version': version,
    },
  },
  options: operationOptions,
  default: defaultOperation,
});

// Version 2.1 defaults to Get Usage. Before that the default was Disconnect,
// so a new Account node run as added would revoke an OAuth2 connection.
// n8n doesn't save parameters that equal their default, so older versions
// keep Disconnect: their saved workflows rely on it.
export const operations: INodeProperties[] = [
  operation('disconnect', [1, 2]),
  operation('getUsage', [{ _cnd: { gte: 2.1 } }]),
];

export const descriptions: INodeProperties[] = [
  ...operations,
  ...disconnect.description,
  ...getUsage.description,
  ...listGrants.description,
  ...revokeGrant.description,
];
