import { describe, expect, it } from 'vitest';
import { buildRoutes, isParam, matchRoute } from '../../e2e/fake/routes.mjs';
import { operations, spec } from './helpers/fake.mjs';

const routes = buildRoutes(operations, spec);
const route = (key) => {
  const found = routes.find((r) => r.key === key);
  if (!found) throw new Error(`no route ${key}`);
  return found;
};

const LINK = '/contacts/{contact_id}/segments/{segment_id}';

describe('buildRoutes', () => {
  it.each([
    ['GET /contacts', 'list'],
    ['POST /contacts', 'create'],
    ['GET /contacts/{id}', 'get'],
    ['PATCH /contacts/{id}', 'update'],
    ['DELETE /contacts/{id}', 'delete'],
    [`POST ${LINK}`, 'link'],
    [`DELETE ${LINK}`, 'unlink'],
    ['POST /domains/{domain_id}/verify', 'action'],
    ['POST /emails/batch', 'action'],
    ['GET /inboxes/{inbox_id}/threads', 'list'],
    // Link and unlink apply only without GET or PATCH, and a thread's own
    // delete is a delete.
    ['DELETE /inboxes/{inbox_id}/threads/{thread_id}', 'delete'],
    ['DELETE /inboxes/{inbox_id}/labels/{label_id}', 'delete'],
    [
      'DELETE /inboxes/{inbox_id}/threads/{thread_id}/labels/{label_id}',
      'unlink',
    ],
    // Lists are detected from the 200 schema.
    ['GET /emails/metrics', 'list'],
    ['GET /contacts/{contact_id}/topics', 'list'],
    ['GET /inboxes/{inbox_id}/threads/search', 'list'],
  ])('classifies %s as %s', (key, kind) => {
    expect(route(key).kind).toBe(kind);
  });

  it('names the item parameter and the collection', () => {
    expect(route('GET /contacts/{id}').itemParam).toBe('id');
    expect(route('GET /contacts/{id}').collection).toBe('/contacts');
    expect(route(`POST ${LINK}`).collection).toBe(
      '/contacts/{contact_id}/segments',
    );
    expect(route('GET /inboxes/{inbox_id}/threads').collection).toBe(
      '/inboxes/{inbox_id}/threads',
    );
  });

  it('gives every operation exactly one unique route', () => {
    expect(routes).toHaveLength(operations.length);
    expect(new Set(routes.map((r) => r.key)).size).toBe(routes.length);
    for (const r of routes) expect(r.operation.key).toBe(r.key);
  });

  it('makes only GET routes lists', () => {
    for (const r of routes.filter((x) => x.kind === 'list')) {
      expect(r.method).toBe('GET');
    }
  });
});

describe('matchRoute', () => {
  it('prefers a literal segment over a parameter', () => {
    expect(matchRoute(routes, 'POST', '/emails/batch').route.key).toBe(
      'POST /emails/batch',
    );
    expect(matchRoute(routes, 'GET', '/emails/receiving').route.key).toBe(
      'GET /emails/receiving',
    );
    expect(matchRoute(routes, 'GET', '/emails/abc').route.key).toBe(
      'GET /emails/{email_id}',
    );
  });

  it('returns decoded params keyed by the spec names', () => {
    const m = matchRoute(routes, 'GET', '/domains/a%20b');
    expect(m.params).toEqual({ domain_id: 'a b' });
    const link = matchRoute(routes, 'POST', '/contacts/c1/segments/s1');
    expect(link.params).toEqual({ contact_id: 'c1', segment_id: 's1' });
  });

  it('returns null when nothing matches', () => {
    expect(matchRoute(routes, 'GET', '/nope')).toBeNull();
    expect(matchRoute(routes, 'PUT', '/emails')).toBeNull();
  });
});

describe('isParam', () => {
  it('tells a path template parameter from a fixed segment', () => {
    expect(['{id}', '{inbox_id}', 'emails', '{}', '{a}b'].map(isParam)).toEqual(
      [true, true, false, false, false],
    );
  });
});
