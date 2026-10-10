import { describe, expect, it } from 'vitest';
import {
  customerCreate,
  customerUpdate,
  customerTypeCreate,
  matchText,
  matchPhone,
  matchTax,
} from '../../src/modules/customer-master/customer.schemas.js';
import { customerEvidence } from '../../src/modules/customer-master/customer.service.js';
describe('Batch 1A.1 deterministic validation and privacy', () => {
  const valid = {
    customer_no: 'CUS-1',
    customer_type_id: '91000000-0000-4000-8000-000000000001',
    name: 'Customer',
  };
  it('normalizes identity matching without scoring or shared-phone identity inference', () => {
    expect(matchText('  Cafe\u0301  Store ')).toBe(matchText('CAFÉ Store'));
    expect(matchPhone('+62 (812) 345-67')).toBe('+6281234567');
    expect(matchTax('01.23 / 45-67')).toBe('01234567');
    expect(customerCreate.parse({ ...valid, name: '  Customer  One ' }).name).toBe('Customer One');
  });
  it.each([
    'company_id',
    'active',
    'status',
    'version_no',
    'credit_limit',
    'default_payment_term_days',
    'credit_status',
    'exposure_cache',
    'identity_number_encrypted',
  ])('rejects mass assignment %s', (field) => {
    expect(customerUpdate.safeParse({ name: 'Safe', [field]: 'forbidden' }).success).toBe(false);
  });
  it.each(['credit_allowed', 'default_payment_term_days', 'company_id'])(
    'rejects credit or scope type mutation %s',
    (field) => {
      expect(
        customerTypeCreate.safeParse({ code: 'TYPE', name: 'Type', [field]: true }).success,
      ).toBe(false);
    },
  );
  it('enforces locked customer number length, contact validity and nonempty PATCH', () => {
    expect(customerCreate.safeParse({ ...valid, customer_no: 'x'.repeat(49) }).success).toBe(false);
    expect(customerCreate.safeParse({ ...valid, email: 'invalid' }).success).toBe(false);
    expect(customerCreate.safeParse({ ...valid, phone: '+++' }).success).toBe(false);
    expect(customerUpdate.safeParse({ expected_version: 1 }).success).toBe(false);
    expect(customerUpdate.parse({ alias: null })).toEqual({ alias: null });
  });
  it('safe evidence excludes profile PII, identity and ciphertext', () => {
    expect(
      customerEvidence(
        {
          id: 'safe',
          version_no: 2,
          active: true,
          name: 'PII',
          phone: 'PII',
          identity_number: 'PII',
        },
        ['name'],
      ),
    ).toEqual({ id: 'safe', version_no: 2, active: true, changed_fields: ['name'] });
  });
});
