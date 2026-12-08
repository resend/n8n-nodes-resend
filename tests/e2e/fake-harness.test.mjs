import { describe, expect, it, vi } from 'vitest';
import {
  expectError,
  expectSpecEvents,
  fakeAccount,
  op,
} from './helpers/fake.mjs';

/** The request `call` made, read off a spy on `fake.handle`. */
async function sent(accountOptions, ...callArgs) {
  const { fake, call } = fakeAccount(undefined, accountOptions);
  const handle = vi.spyOn(fake, 'handle');
  await call(...callArgs);
  return handle.mock.calls[0][0];
}

describe('call', () => {
  it('sends no body and no content-type without a body', async () => {
    const request = await sent(undefined, 'GET', '/usage');
    expect(request.body).toBeUndefined();
    expect(request.headers).toEqual({ authorization: 'Bearer re_full_0001' });
  });

  it('sends a null body as JSON null', async () => {
    const request = await sent(undefined, 'POST', '/contacts', null);
    expect(request.body.toString()).toBe('null');
    expect(request.headers['content-type']).toBe('application/json');
  });

  it('sends no Authorization header for key: null', async () => {
    const request = await sent(undefined, 'GET', '/usage', undefined, {
      key: null,
    });
    expect(request.headers).not.toHaveProperty('authorization');
  });

  it('merges the default headers with those of the call', async () => {
    const request = await sent(
      { headers: { 'user-agent': 'a', 'x-one': '1' } },
      'GET',
      '/usage',
      undefined,
      { headers: { 'x-one': '2' } },
    );
    expect(request.headers).toMatchObject({ 'user-agent': 'a', 'x-one': '2' });
  });
});

describe('op', () => {
  it('finds an operation by its key and throws on an unknown one', () => {
    expect(op('GET /usage').key).toBe('GET /usage');
    expect(() => op('GET /nowhere')).toThrow('no operation GET /nowhere');
  });
});

describe('created', () => {
  it('fails on a 200', async () => {
    const { created } = fakeAccount();
    await expect(created('GET', '/usage')).rejects.toThrow(
      /expected 200 to be 201/,
    );
  });
});

describe('expectSpecEvents', () => {
  it('checks an event of any type the spec has a webhook for', async () => {
    const { account, created } = fakeAccount();
    await created('POST', '/topics', {
      name: 'News',
      default_subscription: 'opt_in',
    });
    expectSpecEvents(account, 'topic.');
  });

  it('fails on an event type the spec has no webhook for', () => {
    const { account } = fakeAccount();
    account.events.push({ type: 'nope.created', data: {} });
    expect(() => expectSpecEvents(account)).toThrow(
      'the spec has no webhook event nope.created',
    );
  });
});

describe('expectError', () => {
  const res = {
    status: 404,
    body: { statusCode: 404, name: 'not_found', message: 'Gone' },
  };

  it.each([null, [], 'Gone'])('throws a TypeError for %j', (expected) => {
    expect(() => expectError(res, 404, expected)).toThrow(TypeError);
  });

  it.each([undefined, /Go/, { name: 'not_found', message: 'Gone' }])(
    'accepts %s',
    (expected) => {
      expectError(res, 404, expected);
    },
  );
});
