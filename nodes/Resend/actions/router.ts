import type {
  IDataObject,
  IExecuteFunctions,
  INode,
  INodeExecutionData,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError } from 'n8n-workflow';
import { handleResendApiError, type OperationRouter } from '../transport';
import * as account from './account';
import * as automations from './automation';
import * as broadcasts from './broadcast';
import * as contacts from './contact';
import * as contactProperties from './contactProperty';
import * as domains from './domain';
import * as email from './email';
import * as events from './event';
import * as inboxes from './inbox';
import * as inboxDrafts from './inboxDraft';
import * as inboxThreads from './inboxThread';
import * as logs from './log';
import * as receivingEmails from './receivingEmail';
import * as securityChecks from './securityCheck';
import * as segments from './segment';
import * as suppressions from './suppression';
import * as templates from './template';
import * as topics from './topic';
import * as webhooks from './webhook';

const resourceModules: Record<string, { execute: OperationRouter }> = {
  account,
  automations,
  email,
  templates,
  domains,
  broadcasts,
  segments,
  suppressions,
  topics,
  contacts,
  contactProperties,
  webhooks,
  receivingEmails,
  events,
  inboxes,
  inboxThreads,
  inboxDrafts,
  logs,
  securityChecks,
};

const LEGACY_WORKFLOWS_RESOURCE = 'workflows';

const REMOVED_TRACKING_DOMAIN_OPERATIONS = new Set([
  'createTrackingDomain',
  'getTrackingDomain',
  'listTrackingDomains',
  'deleteTrackingDomain',
  'verifyTrackingDomain',
]);

function isRunOnceOperationAt(this: IExecuteFunctions, index: number): boolean {
  try {
    const resource = this.getNodeParameter('resource', index) as string;
    const operation = this.getNodeParameter('operation', index, '') as string;
    return (
      resourceModules[resource]?.execute.runOnceOperations.has(operation) ??
      false
    );
  } catch {
    return false;
  }
}

export async function router(
  this: IExecuteFunctions,
): Promise<INodeExecutionData[][]> {
  const items = this.getInputData();
  const returnData: INodeExecutionData[] = [];

  // Run-once operations have no per-item input: list operations resolve their
  // parameters at item index 0 and return a whole collection, and Send and Wait
  // sends one email and pauses the execution once. Running them once per input
  // item would repeat the same API calls and emit duplicate output rows. Item 0
  // decides: if its `resource`/`operation` resolve to a run-once operation, only
  // item 0 is executed. Otherwise every item runs with its own resolved
  // `resource`/`operation`.
  const itemCount = isRunOnceOperationAt.call(this, 0) ? 1 : items.length;

  for (let i = 0; i < itemCount; i++) {
    try {
      const resource = this.getNodeParameter('resource', i) as string;
      const operation = this.getNodeParameter('operation', i, '') as string;

      const mod = resourceModules[resource];
      if (!mod) {
        if (resource === LEGACY_WORKFLOWS_RESOURCE) {
          throw new NodeOperationError(
            this.getNode(),
            'The Workflow resource was renamed to Automation, because Resend renamed this API from /workflows to /automations',
            {
              itemIndex: i,
              description:
                'Open this node, select the Automation resource, pick the operation again, and re-enter the ID in the Automation ID field (previously Workflow ID).',
            },
          );
        }

        throw new NodeOperationError(
          this.getNode(),
          `Unknown resource: ${resource}`,
        );
      }

      if (
        resource === 'domains' &&
        REMOVED_TRACKING_DOMAIN_OPERATIONS.has(operation)
      ) {
        throw new NodeOperationError(
          this.getNode(),
          'The Tracking Domain operations were removed, because Resend no longer offers the /domains/{id}/tracking-domains endpoints',
          {
            itemIndex: i,
            description:
              'Set the Tracking Subdomain option on Domain → Create or Domain → Update instead. Click and open tracking use that subdomain once it is verified.',
          },
        );
      }

      const executionData = await mod.execute.call(this, i, operation);
      returnData.push(...executionData);
    } catch (error) {
      if (!this.continueOnFail()) {
        handleResendApiError(this.getNode(), error, i);
      }

      const errorData: IDataObject = {
        error: (error as Error).message,
      };

      if (error instanceof NodeApiError && error.httpCode) {
        errorData.statusCode = error.httpCode;
      }

      if (
        (error instanceof NodeApiError ||
          error instanceof NodeOperationError) &&
        error.description
      ) {
        errorData.description = error.description;
      }

      // n8n sends an item to the error output (On Error: Continue (using
      // error output)) only when it has a top-level `error`, or when its JSON
      // has no keys but `error`, `message` and `details`. With Continue
      // (regular output), n8n replaces the JSON of an item that has a
      // top-level `error` with `{ error: message }`, dropping `statusCode`
      // and `description`, so the item only carries it for the error output.
      const node = this.getNode();
      returnData.push({
        json: errorData,
        ...(node.onError === 'continueErrorOutput'
          ? { error: toNodeError(node, error, i) }
          : {}),
        pairedItem: { item: i },
      });
    }
  }

  return [returnData];
}

/** The error as n8n shows a node's error: the one the node would throw. */
function toNodeError(
  node: INode,
  error: unknown,
  itemIndex: number,
): NodeApiError | NodeOperationError {
  if (error instanceof NodeApiError || error instanceof NodeOperationError) {
    return error;
  }
  try {
    handleResendApiError(node, error, itemIndex);
  } catch (converted) {
    if (
      converted instanceof NodeApiError ||
      converted instanceof NodeOperationError
    ) {
      return converted;
    }
  }
  return new NodeOperationError(node, error as Error, { itemIndex });
}
