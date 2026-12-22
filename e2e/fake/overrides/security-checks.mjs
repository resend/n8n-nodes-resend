import { fakeError, notFound } from '../errors.mjs';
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
  name: id,
  description: 'The check has not run yet.',
  criteria: id,
  dashboard_url: null,
  updated_at: null,
  status_changed_at: null,
  finding_count: 0,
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
  'GET /security-checks/{security_check_id}/findings'(ctx) {
    const id = ctx.params.security_check_id;
    if (!IDS.includes(id)) return notFound('Security check not found');
    if (id.startsWith('members.')) {
      return fakeError(
        403,
        'validation_error',
        "Member findings aren't available through the API. View them in the dashboard, at the check's dashboard_url.",
      );
    }
    return reply(200, { object: 'list', has_more: false, data: [] });
  },
  'POST /security-checks/recheck'() {
    return reply(202, { object: 'security_check_recheck' });
  },
};
