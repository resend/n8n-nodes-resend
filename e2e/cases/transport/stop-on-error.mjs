import { createTopic, listTopics, resendError } from './_common.mjs';

const MISSING_FIELD = resendError(
  422,
  'missing_required_field',
  'The request body is missing one or more required fields.',
);

export default {
  name: 'transport: a step that stops on error fails the execution with its HTTP code',
  faults: [{ match: 'POST /topics', status: 422, body: MISSING_FIELD }],
  steps: [
    // n8n's default On Error: Stop Workflow.
    createTopic('Create topic', 'News', { continueOnFail: false }),
    listTopics('List topics'),
  ],
  expect: {
    steps: {
      'Create topic': {
        error: {
          statusCode: 422,
          message: 'Missing Required Field (422)',
          description:
            'The request body is missing one or more required fields.',
        },
      },
    },
    // The case workflow's own execution, not the dispatcher's that ran it.
    execution: {
      status: 'error',
      error: {
        httpCode: 422,
        node: 'Create topic',
        message: 'Missing Required Field (422)',
        description: 'The request body is missing one or more required fields.',
      },
    },
    requests: [
      {
        step: 'Create topic',
        method: 'POST',
        path: '/topics',
        status: 422,
        count: 1,
      },
      // The workflow stopped: the next step never ran.
      { step: 'List topics', path: '/topics', count: 0 },
    ],
  },
};
