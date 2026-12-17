import { notFound } from '../errors.mjs';
import { reply } from './contacts-store.mjs';

const IDS = [
  'team.mfa_required',
  'team.owner_ratio',
  'members.mfa_enabled',
  'members.recently_signed_in',
  'api_keys.least_privilege',
  'api_keys.recently_used',
  'oauth_grants.recently_used',
  'sdks.up_to_date',
];

const check = (id) => ({
  object: 'security_check',
  id,
  severity: 'medium',
  status: 'unknown',
  title: id,
  description: 'The check has not run yet.',
  criteria: id,
  dashboard_url: null,
  evaluated_at: null,
  status_changed_at: null,
  finding_count: 0,
  findings: [],
});

export const overrides = {
  'GET /security-checks'() {
    return reply(200, {
      object: 'list',
      has_more: false,
      data: IDS.map(check),
    });
  },
  'GET /security-checks/{security_check_id}'(ctx) {
    const id = ctx.params.security_check_id;
    if (!IDS.includes(id)) return notFound('Security check not found');
    return reply(200, check(id));
  },
  'POST /security-checks/recheck'() {
    return reply(202, { object: 'security_check_recheck' });
  },
};
