/** Disconnect needs an OAuth2 credential; with an API key it sends nothing. */
export default {
  name: 'account: Disconnect with an API key fails in the node, sending nothing',
  steps: [{ name: 'Disconnect', resource: 'account', operation: 'disconnect' }],
  expect: {
    steps: {
      Disconnect: {
        error: {
          message:
            "Disconnect is only available when the credential's Authentication is set to OAuth2.",
        },
      },
    },
    // No request of any method, to any path.
    requests: [{ step: 'Disconnect', path: /./, count: 0 }],
  },
};
