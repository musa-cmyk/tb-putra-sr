import { describe, expect, it } from 'vitest';
import {
  AccessPolicyService,
  type EffectiveScope,
} from '../../src/modules/identity-access/access-policy.service.js';

const ids = {
  COMPANY: 'abcdef01-1111-4111-8111-111111111111',
  BRANCH: 'abcdef02-2222-4222-8222-222222222222',
  WAREHOUSE: 'abcdef03-3333-4333-8333-333333333333',
  COUNTER: 'abcdef04-4444-4444-8444-444444444444',
};
type Scope = keyof typeof ids;
const scope = (type: Scope, effect: 'ALLOW' | 'DENY', id = ids[type]): EffectiveScope => ({
  source: 'USER',
  source_id: ids.COMPANY,
  scope_type: type,
  scope_id: id,
  effect,
});
const allowed = (scopes: EffectiveScope[], path = ids) =>
  AccessPolicyService.prototype.isContextAllowed(
    scopes,
    path.COMPANY,
    path.BRANCH,
    path.WAREHOUSE,
    path.COUNTER,
  );

describe('AC-GEN-004 / TECH-AC-AUTH-007/008: identitas UUID scope', () => {
  it.each(['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER'] as const)(
    '%s DENY menang pada representasi UUID berbeda',
    (type) => {
      const scopes = [scope('COMPANY', 'ALLOW'), scope(type, 'DENY')];
      expect(allowed(scopes)).toBe(false);
      expect(allowed(scopes, { ...ids, [type]: ids[type].toUpperCase() })).toBe(false);
      expect(allowed(scopes, { ...ids, [type]: `{${ids[type].toUpperCase()}}` })).toBe(false);
      expect(allowed(scopes, { ...ids, [type]: ids[type].replaceAll('-', '').toUpperCase() })).toBe(
        false,
      );
      expect(
        allowed([scope('COMPANY', 'ALLOW'), scope(type, 'DENY', ids[type].toUpperCase())]),
      ).toBe(false);
    },
  );
  it.each(['COMPANY', 'BRANCH', 'WAREHOUSE', 'COUNTER'] as const)(
    '%s ALLOW merujuk entitas UUID yang sama',
    (type) => {
      expect(allowed([scope(type, 'ALLOW')], { ...ids, [type]: ids[type].toUpperCase() })).toBe(
        true,
      );
    },
  );
  it('entitas dan jenis scope berbeda tidak disamakan', () => {
    expect(allowed([scope('BRANCH', 'ALLOW', ids.WAREHOUSE)])).toBe(false);
    expect(allowed([scope('BRANCH', 'ALLOW', 'abcdef99-9999-4999-8999-999999999999')])).toBe(false);
    expect(allowed([scope('COMPANY', 'ALLOW'), scope('BRANCH', 'DENY', ids.WAREHOUSE)])).toBe(true);
  });
  it('label non-UUID mempertahankan perbandingan existing dan tanpa ALLOW tetap ditolak', () => {
    expect(allowed([], ids)).toBe(false);
    expect(
      allowed([scope('BRANCH', 'ALLOW', 'demo-branch')], { ...ids, BRANCH: 'DEMO-BRANCH' }),
    ).toBe(false);
    expect(
      allowed([scope('BRANCH', 'ALLOW', 'demo-branch')], { ...ids, BRANCH: 'demo-branch' }),
    ).toBe(true);
  });
});
