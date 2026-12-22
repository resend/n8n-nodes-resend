import type { INodeProperties } from 'n8n-workflow';

import * as get from './get.operation';
import * as list from './list.operation';
import * as listFindings from './listFindings.operation';
import * as recheck from './recheck.operation';

export { execute } from './execute';
export { get, list, listFindings, recheck };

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
          'Retrieve one security check with its status and number of findings',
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
        name: 'List Findings',
        value: 'listFindings',
        description:
          'Retrieve the API keys, apps, or client versions that a security check flags. Returns up to 250 findings.',
        action: 'List security check findings',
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
  ...listFindings.description,
  ...recheck.description,
];
