import { it, expect } from 'vitest';
import {
  customerContactCreate,
  customerContactUpdate,
  customerAddressCreate,
  customerAddressUpdate,
  customerDeactivate,
} from '../../src/modules/customer-master/customer.schemas.js';
const customer_id = '94000000-0000-4000-8000-000000000001';
it.each([
  {},
  { reason_code_id: null },
  { reason_code_id: 'not-a-uuid' },
  { reason_code_id: customer_id, active: false },
  { reason_code_id: customer_id, company_id: customer_id },
  { reason_code_id: customer_id, notes: 'x'.repeat(2001) },
  { reason_code_id: customer_id, expected_version: 0 },
  { reason_code_id: customer_id, attachment_reference: 'https://example.invalid' },
])('K-CUS-06 strict lifecycle body rejects invalid or bypass fields %j', (input) =>
  expect(customerDeactivate.safeParse(input).success).toBe(false),
);
it.each([
  { active: false },
  { company_id: customer_id },
  { customer_id },
  { is_primary: 'true' },
  { email: 'invalid' },
  { name: '' },
  { phone: 'letters' },
])('contact PATCH rejects immutable/invalid input %j', (input) =>
  expect(customerContactUpdate.safeParse(input).success).toBe(false),
);
it.each([
  { address_type: 'HOME' },
  { latitude: '90.0000001' },
  { longitude: '-180.0000001' },
  { latitude: 1 },
  { latitude: '1.12345678' },
  { active: false },
  { customer_id },
])('address PATCH rejects invalid input %j', (input) =>
  expect(customerAddressUpdate.safeParse(input).success).toBe(false),
);
it('contacts normalize names and allow zero primary; exact coordinate bounds', () => {
  expect(customerContactCreate.parse({ customer_id, name: '  Test   person ' })).toMatchObject({
    name: 'Test person',
  });
  expect(
    customerAddressCreate.parse({
      customer_id,
      address_type: 'DELIVERY',
      label: 'Test',
      address_line: 'Synthetic',
      latitude: '-90.0000000',
      longitude: '180.0000000',
    }),
  ).toMatchObject({ latitude: '-90.0000000' });
});
