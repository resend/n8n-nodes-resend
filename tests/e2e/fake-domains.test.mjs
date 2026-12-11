import { describe, expect, it } from 'vitest';
import { createFake } from '../../e2e/fake/engine.mjs';
import { isVerifiedSender } from '../../e2e/fake/overrides/outbox.mjs';
import {
  at,
  DAY,
  expectError,
  expectSpecEvents,
  fakeAccount,
  MINUTE,
  MISSING,
  spec,
  UUID,
} from './helpers/fake.mjs';

const D1 = '11111111-1111-4111-8111-111111111111';
const D2 = '22222222-2222-4222-8222-222222222222';

function setup(accountSetup) {
  const { call, ok, created, account, fake } = fakeAccount(accountSetup);
  const create = (body) => created('POST', '/domains', body);
  const get = (id) => ok('GET', `/domains/${id}`);
  const send = (from) =>
    call('POST', '/emails', {
      from,
      to: ['delivered@resend.dev'],
      subject: 'Hi',
      html: '<p>Hi</p>',
    });
  /** The id of the stored domain called `name`. */
  const idOf = (name) =>
    [...account.store.collection('/domains').values()].find(
      (d) => d.name === name,
    )?.id;
  return { fake, account, call, ok, create, get, send, idOf };
}

/** The domain events of `domainId`, oldest first, as `[type, status, at]`. */
const eventsOf = (account, domainId) =>
  account.events
    .filter((e) => e.type.startsWith('domain.') && e.data.id === domainId)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .map((e) => [e.type, e.data.status, e.created_at]);

const statuses = (domain) => domain.records.map((r) => r.status);

describe('setup.domains', () => {
  it('gives every account a verified example.com unless the setup lists domains', async () => {
    const { call, account } = setup();
    const list = await call('GET', '/domains');
    expect(list.body.data).toEqual([
      {
        id: expect.stringMatching(UUID),
        name: 'example.com',
        status: 'verified',
        created_at: at(0),
        region: 'us-east-1',
        open_tracking: false,
        click_tracking: false,
        capabilities: { sending: 'enabled', receiving: 'disabled' },
      },
    ]);
    expect(isVerifiedSender(account, 'A <a@example.com>')).toBe(true);
    expect(isVerifiedSender(account, 'a@EXAMPLE.com')).toBe(true);
    expect(isVerifiedSender(account, 'a@mail.example.com')).toBe(false);
    expect(isVerifiedSender(account, 'not an address')).toBe(false);

    const fake = createFake({ spec });
    const none = fake.createAccount({ domains: [] });
    expect(none.store.collection('/domains').size).toBe(0);
    expect(isVerifiedSender(none, 'a@example.com')).toBe(false);
    const own = fake.createAccount({ domains: [{ name: 'acme.test' }] });
    expect(
      [...own.store.collection('/domains').values()].map((d) => d.name),
    ).toEqual(['acme.test']);
    expect(isVerifiedSender(own, 'a@acme.test')).toBe(true);
    expect(isVerifiedSender(own, 'a@example.com')).toBe(false);
  });

  it('seeds statuses, regions, capabilities and records', async () => {
    const { call, get, account } = setup({
      domains: [
        { id: D1, name: 'a.example.com', status: 'not_started' },
        { name: 'b.example.com', status: 'failed', region: 'eu-west-1' },
        { name: 'c.example.com', status: 'pending' },
        {
          id: D2,
          name: 'd.example.com',
          capabilities: { sending: 'disabled', receiving: 'enabled' },
          tracking_subdomain: 'links',
        },
      ],
    });
    const a = await get(D1);
    expect(a.status).toBe('not_started');
    expect(statuses(a)).toEqual(['not_started', 'not_started', 'not_started']);
    const list = (await call('GET', '/domains')).body.data;
    expect(list.map((d) => [d.name, d.status, d.region])).toEqual([
      ['d.example.com', 'verified', 'us-east-1'],
      ['c.example.com', 'pending', 'us-east-1'],
      ['b.example.com', 'failed', 'eu-west-1'],
      ['a.example.com', 'not_started', 'us-east-1'],
    ]);
    // A seeded pending domain is mid-check: 60 s on, it is verified.
    account.clock.advance(MINUTE);
    const c = (await call('GET', '/domains')).body.data[1];
    expect(c).toMatchObject({ name: 'c.example.com', status: 'verified' });
    const d = await get(D2);
    expect(d.records.map((r) => [r.record, r.type, r.status])).toEqual([
      ['Receiving', 'MX', 'verified'],
      ['Tracking', 'CNAME', 'verified'],
    ]);
    expect(d.tracking_subdomain).toBe('links');
    // Receive-only: verified, but it can't send.
    expect(isVerifiedSender(account, 'a@d.example.com')).toBe(false);
    expect(isVerifiedSender(account, 'a@b.example.com')).toBe(false);
  });

  it('refuses a bad setup.domains entry, naming it', () => {
    const fake = createFake({ spec });
    const bad = (domains) => () => fake.createAccount({ domains });
    expect(bad('example.com')).toThrow(/setup\.domains must be an array/);
    expect(bad([{}])).toThrow(/domains\[0\]/);
    expect(bad([{ name: 'not a domain' }])).toThrow(/domains\[0\]/);
    expect(bad([{ name: 'a.test' }, { name: 'A.test' }])).toThrow(
      /domains\[1\].*already/,
    );
    expect(bad([{ name: 'a.test', status: 'verifying' }])).toThrow(
      /domains\[0\].*status/,
    );
    expect(bad([{ name: 'a.test', dnsOK: false }])).toThrow(
      /domains\[0\].*dnsOK/,
    );
    expect(bad([{ name: 'a.test', dnsOk: 'no' }])).toThrow(/dnsOk/);
    expect(bad([{ name: 'a.test', region: 'mars-1' }])).toThrow(/region/);
    expect(bad([{ name: 'a.test', tls: 'always' }])).toThrow(/tls/);
    expect(
      bad([{ name: 'a.test', capabilities: { sending: 'disabled' } }]),
    ).toThrow(/domains\[0\].*capabilit/);
    expect(
      bad([
        { id: D1, name: 'a.test' },
        { id: D1, name: 'b.test' },
      ]),
    ).toThrow(/domains\[1\].*id/);
  });
});

describe('POST /domains', () => {
  it('creates a not_started domain with SPF and DKIM records on the return path', async () => {
    const { create, get, account, fake } = setup();
    const created = await create({
      name: 'mail.example.com',
      region: 'eu-west-1',
      custom_return_path: 'bounce',
      tls: 'enforced',
      open_tracking: true,
    });
    const records = [
      {
        record: 'SPF',
        name: 'bounce',
        type: 'MX',
        ttl: 'Auto',
        status: 'not_started',
        value: 'feedback-smtp.eu-west-1.amazonses.com',
        priority: 10,
      },
      {
        record: 'SPF',
        name: 'bounce',
        type: 'TXT',
        ttl: 'Auto',
        status: 'not_started',
        value: '"v=spf1 include:amazonses.com ~all"',
      },
      {
        record: 'DKIM',
        name: 'resend._domainkey',
        type: 'TXT',
        ttl: 'Auto',
        status: 'not_started',
        value: expect.stringMatching(/^p=[A-Za-z0-9+/=]{40,}$/),
      },
    ];
    expect(created).toEqual({
      id: expect.stringMatching(UUID),
      name: 'mail.example.com',
      created_at: at(0),
      status: 'not_started',
      region: 'eu-west-1',
      open_tracking: true,
      click_tracking: false,
      capabilities: { sending: 'enabled', receiving: 'disabled' },
      records,
    });
    expect(await get(created.id)).toEqual({
      object: 'domain',
      ...created,
      tls: 'enforced',
    });
    expect(eventsOf(account, created.id)).toEqual([
      ['domain.created', 'not_started', at(0)],
    ]);
    expectSpecEvents(account, 'domain.');
    expect(fake.violations).toEqual([]);
  });

  it('derives the DKIM key from the domain name', async () => {
    const one = setup();
    const two = setup();
    const a = await one.create({ name: 'mail.example.com' });
    const b = await two.create({ name: 'mail.example.com' });
    const c = await one.create({ name: 'news.example.com' });
    const dkim = (d) => d.records.find((r) => r.record === 'DKIM').value;
    expect(dkim(a)).toBe(dkim(b));
    expect(dkim(a)).not.toBe(dkim(c));
  });

  it('adds the receiving MX and the tracking CNAME when asked', async () => {
    const { create, fake } = setup();
    const both = await create({
      name: 'in.example.com',
      capabilities: { receiving: 'enabled' },
      tracking_subdomain: 'links',
    });
    expect(both.capabilities).toEqual({
      sending: 'enabled',
      receiving: 'enabled',
    });
    expect(both.tracking_subdomain).toBe('links');
    expect(both.records.slice(3)).toEqual([
      {
        record: 'Receiving',
        name: '@',
        type: 'MX',
        ttl: 'Auto',
        status: 'not_started',
        value: 'inbound-smtp.us-east-1.amazonaws.com',
        priority: 10,
      },
      {
        record: 'Tracking',
        name: 'links',
        type: 'CNAME',
        ttl: 'Auto',
        status: 'not_started',
        value: 'links1.resend-dns.com',
      },
    ]);
    const inbound = await create({
      name: 'inbound.example.com',
      capabilities: { sending: 'disabled', receiving: 'enabled' },
    });
    expect(inbound.records.map((r) => r.record)).toEqual(['Receiving']);
    expect(fake.violations).toEqual([]);
  });

  it.each([
    ['a duplicate name', { name: 'example.com' }, /example\.com.*already/],
    ['a duplicate name in another case', { name: 'EXAMPLE.com' }],
    ['a bad name', { name: 'not a domain' }],
    ['a name without a dot', { name: 'localhost' }],
    [
      'no capability',
      { name: 'x.example.com', capabilities: { sending: 'disabled' } },
      /capabilit/,
    ],
    [
      'a bad return path',
      { name: 'x.example.com', custom_return_path: 'not a label' },
    ],
  ])('refuses %s', async (_label, body, message) => {
    const { call } = setup();
    expectError(await call('POST', '/domains', body), 422, message);
    const list = await call('GET', '/domains');
    expect(list.body.data.map((d) => d.name)).toEqual(['example.com']);
  });
});

describe('POST /domains/{domain_id}/verify', () => {
  it('moves a domain to pending, then verified 60 s later', async () => {
    const { call, create, get, account, fake } = setup();
    const { id } = await create({ name: 'v.example.com' });
    const verified = await call('POST', `/domains/${id}/verify`);
    expect(verified.status).toBe(200);
    expect(verified.body).toEqual({ object: 'domain', id });
    const pending = await get(id);
    expect(pending.status).toBe('pending');
    expect(statuses(pending)).toEqual(['pending', 'pending', 'pending']);
    account.clock.advance(MINUTE - 1);
    expect((await get(id)).status).toBe('pending');
    account.clock.advance(1);
    const done = await get(id);
    expect(done.status).toBe('verified');
    expect(statuses(done)).toEqual(['verified', 'verified', 'verified']);
    expect(eventsOf(account, id)).toEqual([
      ['domain.created', 'not_started', at(0)],
      ['domain.updated', 'pending', at(0)],
      ['domain.updated', 'verified', at(MINUTE)],
    ]);
    expectSpecEvents(account, 'domain.');
    expect(fake.violations).toEqual([]);
  });

  it('ends failed when the setup domain has dnsOk: false', async () => {
    const { call, get, account } = setup({
      domains: [
        {
          id: D1,
          name: 'nodns.example.com',
          status: 'not_started',
          dnsOk: false,
        },
      ],
    });
    await call('POST', `/domains/${D1}/verify`);
    account.clock.advance(2 * MINUTE);
    const failed = await get(D1);
    expect(failed.status).toBe('failed');
    expect(statuses(failed)).toEqual(['failed', 'failed', 'failed']);
    expect(eventsOf(account, D1)).toEqual([
      ['domain.updated', 'pending', at(0)],
      ['domain.updated', 'failed', at(MINUTE)],
    ]);
    expectSpecEvents(account, 'domain.');
  });

  it('keeps a verified domain verified while it checks, then fails it if its DNS is gone', async () => {
    const { call, get, account } = setup({
      domains: [{ id: D1, name: 'gone.example.com', dnsOk: false }],
    });
    await call('POST', `/domains/${D1}/verify`);
    expect((await get(D1)).status).toBe('verified');
    expect(isVerifiedSender(account, 'a@gone.example.com')).toBe(true);
    account.clock.advance(MINUTE);
    expect((await get(D1)).status).toBe('failed');
    expect(isVerifiedSender(account, 'a@gone.example.com')).toBe(false);
    expect(eventsOf(account, D1)).toEqual([
      ['domain.updated', 'failed', at(MINUTE)],
    ]);
  });

  it('lets a domain send once its check is due, before any domains read', async () => {
    const { call, create, get, send, account } = setup();
    const { id } = await create({ name: 'send.example.com' });
    expectError(await send('Me <me@send.example.com>'), 403);
    await call('POST', `/domains/${id}/verify`);
    expectError(await send('Me <me@send.example.com>'), 403);
    account.clock.advance(2 * MINUTE);
    expect((await send('Me <me@send.example.com>')).status).toBe(200);
    // The status change is stamped when the check ended, not when read.
    expect((await get(id)).status).toBe('verified');
    expect(eventsOf(account, id).at(-1)).toEqual([
      'domain.updated',
      'verified',
      at(MINUTE),
    ]);
  });

  it.each([
    ['GET', `/domains/${MISSING}`],
    ['PATCH', `/domains/${MISSING}`, { open_tracking: true }],
    ['DELETE', `/domains/${MISSING}`],
    ['POST', `/domains/${MISSING}/verify`],
    ['POST', `/domains/${MISSING}/forge`, {}],
    ['GET', `/domains/${MISSING}/claim`],
    ['POST', `/domains/${MISSING}/claim/verify`],
    ['GET', `/domains/${MISSING}/connect-link`],
  ])('answers 404 for a missing domain on %s %s', async (...request) => {
    const { call } = setup();
    expectError(await call(...request), 404, /Domain not found/);
  });
});

describe('PATCH /domains/{domain_id}', () => {
  it('updates tracking, TLS and the tracking subdomain', async () => {
    const { call, create, get, fake } = setup();
    const { id } = await create({ name: 'u.example.com' });
    const res = await call('PATCH', `/domains/${id}`, {
      open_tracking: true,
      click_tracking: true,
      tls: 'enforced',
      tracking_subdomain: 'links',
    });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'domain', id });
    const after = await get(id);
    expect(after).toMatchObject({
      open_tracking: true,
      click_tracking: true,
      tls: 'enforced',
      tracking_subdomain: 'links',
    });
    expect(after.records.at(-1)).toMatchObject({
      record: 'Tracking',
      name: 'links',
      status: 'not_started',
    });
    // A new subdomain adds its record; the old one stays listed.
    await call('PATCH', `/domains/${id}`, { tracking_subdomain: 'clicks' });
    const changed = await get(id);
    expect(changed.tracking_subdomain).toBe('clicks');
    expect(
      changed.records.filter((r) => r.record === 'Tracking').map((r) => r.name),
    ).toEqual(['links', 'clicks']);
    expectError(
      await call('PATCH', `/domains/${id}`, { tracking_subdomain: '' }),
      422,
    );
    expect((await get(id)).tracking_subdomain).toBe('clicks');
    expect(fake.violations).toEqual([]);
  });

  it('changes one capability and keeps the other', async () => {
    const { call, get, send } = setup({
      domains: [
        {
          id: D1,
          name: 'both.example.com',
          capabilities: { sending: 'enabled', receiving: 'enabled' },
        },
      ],
    });
    await call('PATCH', `/domains/${D1}`, {
      capabilities: { sending: 'disabled' },
    });
    expect((await get(D1)).capabilities).toEqual({
      sending: 'disabled',
      receiving: 'enabled',
    });
    expectError(await send('a@both.example.com'), 403);
    // With sending off, turning receiving off too would leave neither.
    const res = await call('PATCH', `/domains/${D1}`, {
      capabilities: { receiving: 'disabled' },
    });
    expectError(res, 422, /capabilit/);
    expect((await get(D1)).capabilities).toEqual({
      sending: 'disabled',
      receiving: 'enabled',
    });
  });

  it('adds a receiving MX that leaves the domain partially verified until checked', async () => {
    const { call, get, send, idOf, account } = setup();
    const id = idOf('example.com');
    await call('PATCH', `/domains/${id}`, {
      capabilities: { receiving: 'enabled' },
    });
    const partly = await get(id);
    expect(partly.status).toBe('partially_verified');
    expect(partly.records.at(-1)).toMatchObject({
      record: 'Receiving',
      status: 'not_started',
    });
    // Its sending records stay verified, so it still sends.
    expect((await send('a@example.com')).status).toBe(200);
    await call('POST', `/domains/${id}/verify`);
    account.clock.advance(MINUTE);
    expect((await get(id)).status).toBe('verified');
    expect(eventsOf(account, id)).toEqual([
      ['domain.updated', 'partially_verified', at(0)],
      ['domain.updated', 'verified', at(MINUTE)],
    ]);
    expectSpecEvents(account, 'domain.');
  });
});

describe('POST /domains/{domain_id}/forge', () => {
  it('refuses the forge scope on verify before Forge is enabled', async () => {
    const { call, idOf } = setup();
    const res = await call('POST', `/domains/${idOf('example.com')}/verify`, {
      scope: ['forge'],
    });
    expectError(res, 422, { name: 'forge_not_enabled', message: /Forge/ });
  });

  it('enables Forge with a pending CNAME; calling again returns the same state', async () => {
    const { call, get, send, idOf, account, fake } = setup();
    const id = idOf('example.com');
    const res = await call('POST', `/domains/${id}/forge`, {
      custom_return_path: 'Forge',
    });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      object: 'domain',
      id,
      status: 'partially_verified',
    });
    const forge = {
      record: 'SPF',
      name: 'forge',
      type: 'CNAME',
      ttl: 'Auto',
      status: 'pending',
      value: 'send.forge.rmta.net',
    };
    expect(res.body.records.at(-1)).toEqual(forge);
    const again = await call('POST', `/domains/${id}/forge`, {
      custom_return_path: 'other',
    });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(res.body);
    expect(await get(id)).toEqual(res.body);
    // Sending goes on through the other records while Forge verifies.
    expect((await send('a@example.com')).status).toBe(200);
    expect(eventsOf(account, id)).toEqual([
      ['domain.updated', 'partially_verified', at(0)],
    ]);
    expect(fake.violations).toEqual([]);
  });

  it('verifies only the Forge record with the forge scope', async () => {
    const { call, get, create, account } = setup();
    const { id } = await create({ name: 'f.example.com' });
    await call('POST', `/domains/${id}/forge`, {});
    const enabled = await get(id);
    expect(enabled.records.at(-1)).toMatchObject({
      name: 'mail',
      type: 'CNAME',
      status: 'pending',
    });
    const res = await call('POST', `/domains/${id}/verify`, {
      scope: ['forge'],
    });
    expect(res.status).toBe(200);
    account.clock.advance(MINUTE);
    const done = await get(id);
    expect(statuses(done)).toEqual([
      'not_started',
      'not_started',
      'not_started',
      'verified',
    ]);
    expect(done.status).toBe('partially_verified');
  });

  it('refuses Forge on a receive-only domain and on a host in use', async () => {
    const { call, idOf } = setup({
      domains: [
        { name: 'example.com', tracking_subdomain: 'links' },
        {
          id: D1,
          name: 'inbound.example.com',
          capabilities: { sending: 'disabled', receiving: 'enabled' },
        },
      ],
    });
    expectError(await call('POST', `/domains/${D1}/forge`, {}), 422, {
      name: 'forge_unavailable',
    });
    const id = idOf('example.com');
    for (const label of ['send', 'links']) {
      expectError(
        await call('POST', `/domains/${id}/forge`, {
          custom_return_path: label,
        }),
        422,
        { name: 'return_path_unavailable' },
      );
    }
  });
});

describe('GET /domains/{domain_id}/connect-link', () => {
  it('is unsupported when the DNS provider has no Domain Connect', async () => {
    const { ok, idOf, fake } = setup();
    expect(
      await ok('GET', `/domains/${idOf('example.com')}/connect-link`),
    ).toEqual({ object: 'connect_link', supported: false });
    expect(fake.violations).toEqual([]);
  });

  it('links the mail records, and the tracking record once a tracking subdomain is set', async () => {
    const { ok, call, fake } = setup({
      domains: [{ id: D1, name: 'example.com', dnsProvider: 'cloudflare' }],
    });
    const mailOnly = await ok('GET', `/domains/${D1}/connect-link`);
    expect(mailOnly).toEqual({
      object: 'connect_link',
      supported: true,
      dns_provider: 'cloudflare',
      links: [{ purpose: 'mail', url: expect.stringContaining('example.com') }],
    });
    await call('PATCH', `/domains/${D1}`, { tracking_subdomain: 'links' });
    const both = await ok('GET', `/domains/${D1}/connect-link`);
    expect(both.links.map((l) => l.purpose)).toEqual(['mail', 'tracking']);
    expect(both.links[1].url).not.toBe(both.links[0].url);
    expect(fake.violations).toEqual([]);
  });

  it('folds a free-form provider name into a valid url hostname', async () => {
    const { ok } = setup({
      domains: [{ id: D1, name: 'example.com', dnsProvider: 'GoDaddy / Inc.' }],
    });
    const { dns_provider, links } = await ok(
      'GET',
      `/domains/${D1}/connect-link`,
    );
    expect(dns_provider).toBe('GoDaddy / Inc.');
    expect(new URL(links[0].url).hostname).toBe(
      'domainconnect.godaddy-inc.test',
    );
  });

  it('refuses a dnsProvider seed that is not a non-empty string', () => {
    const fake = createFake({ spec });
    expect(() =>
      fake.createAccount({
        domains: [{ name: 'example.com', dnsProvider: '' }],
      }),
    ).toThrow(/domains\[0\].*dnsProvider/);
  });
});

describe('domain claims', () => {
  it('claims a domain the account lacks: a placeholder domain and a TXT claim', async () => {
    const { call, get, account, fake } = setup();
    const res = await call('POST', '/domains/claim', {
      name: 'claimed.example.com',
      region: 'eu-west-1',
    });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      object: 'domain_claim',
      id: expect.stringMatching(UUID),
      name: 'claimed.example.com',
      status: 'pending',
      domain_id: expect.stringMatching(UUID),
      region: 'eu-west-1',
      record: {
        type: 'TXT',
        name: 'claimed.example.com',
        value: expect.stringMatching(
          /^resend-domain-verification=[0-9a-f]{32}$/,
        ),
        ttl: 'Auto',
      },
      blocked_reason: null,
      failure_reason: null,
      created_at: at(0),
      expires_at: at(7 * DAY),
    });
    const placeholder = await get(res.body.domain_id);
    expect(placeholder).toMatchObject({
      name: 'claimed.example.com',
      status: 'not_started',
      region: 'eu-west-1',
    });
    const again = await call('POST', '/domains/claim', {
      name: 'claimed.example.com',
    });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(res.body);
    const got = await call('GET', `/domains/${res.body.domain_id}/claim`);
    expect(got.status).toBe(200);
    expect(got.body).toEqual(res.body);
    expectSpecEvents(account, 'domain.');
    expect(fake.violations).toEqual([]);
  });

  it('refuses to claim a domain the account has', async () => {
    const { call } = setup();
    const res = await call('POST', '/domains/claim', { name: 'Example.com' });
    expectError(res, 422, /already/);
  });

  it('verifies a claim: pending while it checks, completed 60 s later', async () => {
    const { call, account } = setup();
    const claim = (await call('POST', '/domains/claim', { name: 'c.test' }))
      .body;
    const url = `/domains/${claim.domain_id}/claim`;
    const verify = await call('POST', `${url}/verify`);
    expect(verify.status).toBe(200);
    expect(verify.body).toEqual(claim);
    account.clock.advance(MINUTE - 1);
    expect((await call('GET', url)).body.status).toBe('pending');
    account.clock.advance(1);
    expect((await call('GET', url)).body).toEqual({
      ...claim,
      status: 'completed',
    });
  });

  it('fails a claim whose TXT record is missing and expires one never verified', async () => {
    const { call, account } = setup();
    const failing = (await call('POST', '/domains/claim', { name: 'f.test' }))
      .body;
    account.store.collection('/domains').get(failing.domain_id).dnsOk = false;
    await call('POST', `/domains/${failing.domain_id}/claim/verify`);
    const idle = (await call('POST', '/domains/claim', { name: 'e.test' }))
      .body;
    account.clock.advance(MINUTE);
    const failed = await call('GET', `/domains/${failing.domain_id}/claim`);
    expect(failed.body).toMatchObject({
      status: 'failed',
      failure_reason: expect.stringMatching(/TXT/),
    });
    account.clock.advance(7 * DAY);
    const expired = await call('GET', `/domains/${idle.domain_id}/claim`);
    expect(expired.body.status).toBe('expired');
    // A new claim on the same placeholder replaces the expired one.
    const renewed = await call('POST', '/domains/claim', { name: 'e.test' });
    expect(renewed.status).toBe(201);
    expect(renewed.body).toMatchObject({
      domain_id: idle.domain_id,
      status: 'pending',
    });
    expect(renewed.body.id).not.toBe(idle.id);
  });

  it('expires a claim whose check would end at or after its deadline', async () => {
    const { call, account } = setup();
    const late = (await call('POST', '/domains/claim', { name: 'late.test' }))
      .body;
    const early = (await call('POST', '/domains/claim', { name: 'early.test' }))
      .body;
    account.clock.advance(7 * DAY - 2 * MINUTE);
    // The check of `early` ends a minute before the deadline.
    await call('POST', `/domains/${early.domain_id}/claim/verify`);
    account.clock.advance(MINUTE);
    // The check of `late` would end at the deadline itself.
    await call('POST', `/domains/${late.domain_id}/claim/verify`);
    account.clock.advance(MINUTE);
    const status = async (claim) =>
      (await call('GET', `/domains/${claim.domain_id}/claim`)).body.status;
    expect(await status(early)).toBe('completed');
    expect(await status(late)).toBe('expired');
  });

  it('checks the settings of a claim that replaces an expired one', async () => {
    const { call, account } = setup();
    const first = (await call('POST', '/domains/claim', { name: 'again.test' }))
      .body;
    account.clock.advance(7 * DAY);
    const url = `/domains/${first.domain_id}/claim`;
    expect((await call('GET', url)).body.status).toBe('expired');
    const bad = await call('POST', '/domains/claim', {
      name: 'again.test',
      custom_return_path: 'not a label!',
    });
    expectError(bad, 422, /custom_return_path/);
    expect((await call('GET', url)).body).toMatchObject({
      id: first.id,
      status: 'expired',
    });
  });

  it.each([
    ['GET', '/claim'],
    ['POST', '/claim/verify'],
  ])(
    'answers 404 for %s %s of a domain without a claim',
    async (method, tail) => {
      const { call, idOf } = setup();
      const res = await call(method, `/domains/${idOf('example.com')}${tail}`);
      expectError(res, 404, /claim not found/);
    },
  );

  it('answers 404 for the claim of a deleted domain', async () => {
    const { call } = setup();
    const claim = (await call('POST', '/domains/claim', { name: 'd.test' }))
      .body;
    const deleted = await call('DELETE', `/domains/${claim.domain_id}`);
    expect(deleted.body).toEqual({
      object: 'domain',
      id: claim.domain_id,
      deleted: true,
    });
    expectError(await call('GET', `/domains/${claim.domain_id}/claim`), 404);
  });
});

describe('DELETE /domains/{domain_id}', () => {
  it('removes the domain, which then cannot send, with a domain.deleted event', async () => {
    const { call, send, idOf, account, fake } = setup();
    const id = idOf('example.com');
    const res = await call('DELETE', `/domains/${id}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ object: 'domain', id, deleted: true });
    expectError(await call('GET', `/domains/${id}`), 404);
    expect((await call('GET', '/domains')).body.data).toEqual([]);
    expectError(await send('a@example.com'), 403);
    expect(eventsOf(account, id)).toEqual([
      ['domain.deleted', 'verified', at(0)],
    ]);
    expectSpecEvents(account, 'domain.');
    expect(fake.violations).toEqual([]);
  });
});

describe('GET /domains', () => {
  it('lists newest first without records and pages with limit and after', async () => {
    const { call } = setup({
      domains: [{ name: 'a.test' }, { name: 'b.test' }, { name: 'c.test' }],
    });
    const first = await call('GET', '/domains?limit=2');
    expect(first.body).toMatchObject({ object: 'list', has_more: true });
    expect(first.body.data.map((d) => d.name)).toEqual(['c.test', 'b.test']);
    expect(first.body.data[0]).not.toHaveProperty('records');
    const rest = await call(
      'GET',
      `/domains?limit=2&after=${first.body.data[1].id}`,
    );
    expect(rest.body.has_more).toBe(false);
    expect(rest.body.data.map((d) => d.name)).toEqual(['a.test']);
  });
});
