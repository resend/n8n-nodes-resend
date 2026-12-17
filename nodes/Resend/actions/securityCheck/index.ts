import type { INodeProperties } from 'n8n-workflow';

import * as get from './get.operation';
import * as list from './list.operation';
import * as recheck from './recheck.operation';

export { execute } from './execute';
export { get, list, recheck };

export const operations: INodeProperties[] = [
  {
    displayName: 'Operation',
    name: 'operation',
    type: 'options',
    noDataExpression: true,
    displayOptions: {
      show: {
        resource: ['securityChecks'],
      },
    },
    options: [
      {
        name: 'Get',
        value: 'get',
        description:
          'Retrieve one security check with the result of its latest run and its findings',
        action: 'Get a security check',
      },
      {
        name: 'List',
        value: 'list',
        description:
          'List every security check with the result of its latest run. Runs once, whatever the number of input items.',
        action: 'List security checks',
      },
      {
        name: 'Recheck',
        value: 'recheck',
        description:
          'Request a new run of every security check. Runs once, whatever the number of input items.',
        action: 'Recheck security checks',
      },
    ],
    default: 'list',
  },
];

export const descriptions: INodeProperties[] = [
  ...operations,
  ...get.description,
  ...list.description,
  ...recheck.description,
];
