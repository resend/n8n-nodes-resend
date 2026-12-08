import { describe, expect, it } from 'vitest';
import { buildRoutes, isParam, matchRoute } from '../../e2e/fake/routes.mjs';
import { loadSpec } from '../../e2e/spec/load.mjs';

const { spec, operations } = loadSpec();
const routes = buildRoutes(operations, spec);
const route = (key) => {
  const found = routes.find((r) => r.key === key);
  if (!found) throw new Error(`no route ${key}`);
  return found;
};

describe('buildRoutes', () => {
  it('classifies CRUD routes', () => {
    expect(route('GET /contacts').kind).toBe('list');
    expect(route('POST /contacts').kind).toBe('create');
    expect(route('GET /contacts/{id}').kind).toBe('get');
    expect(route('PATCH /contacts/{id}').kind).toBe('update');
    expect(route('DELETE /contacts/{id}').kind).toBe('delete');
    expect(route('GET /contacts/{id}').itemParam).toBe('id');
    expect(route('GET /contacts/{id}').collection).toBe('/contacts');
  });

  it('classifies link and unlink routes', () => {
    const path = '/contacts/{contact_id}/segments/{segment_id}';
    expect(route(`POST ${path}`).kind).toBe('link');
    expect(route(`DELETE ${path}`).kind).toBe('unlink');
    expect(route(`POST ${path}`).collection).toBe(
      '/contacts/{contact_id}/segments',
    );
  });

  it('classifies actions', () => {
    expect(route('POST /domains/{domain_id}/verify').kind).toBe('action');
    expect(route('POST /emails/batch').kind).toBe('action');
  });

  it('classifies nested lists', () => {
    const r = route('GET /inboxes/{inbox_id}/threads');
    expect(r.kind).toBe('list');
    expect(r.collection).toBe('/inboxes/{inbox_id}/threads');
  });

  it('keeps thread deletes a delete, not an unlink', () => {
    expect(route('DELETE /inboxes/{inbox_id}/threads/{thread_id}').kind).toBe(
      'delete',
    );
  });

  it('gives every operation exactly one unique route', () => {
    expect(routes).toHaveLength(operations.length);
    expect(new Set(routes.map((r) => r.key)).size).toBe(routes.length);
    for (const r of routes) expect(r.operation.key).toBe(r.key);
  });

  it('applies link and unlink only without GET or PATCH', () => {
    expect(route('DELETE /inboxes/{inbox_id}/labels/{label_id}').kind).toBe(
      'delete',
    );
    expect(
      route('DELETE /inboxes/{inbox_id}/threads/{thread_id}/labels/{label_id}')
        .kind,
    ).toBe('unlink');
    const path = '/contacts/{contact_id}/segments/{segment_id}';
    expect(route(`POST ${path}`).kind).toBe('link');
    expect(route(`DELETE ${path}`).kind).toBe('unlink');
  });

  it('detects lists from the 200 schema', () => {
    for (const r of routes.filter((x) => x.kind === 'list')) {
      expect(r.method).toBe('GET');
    }
    for (const key of [
      'GET /emails/metrics',
      'GET /contacts/{contact_id}/topics',
      'GET /inboxes/{inbox_id}/threads/search',
    ]) {
      expect(route(key).kind).toBe('list');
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
