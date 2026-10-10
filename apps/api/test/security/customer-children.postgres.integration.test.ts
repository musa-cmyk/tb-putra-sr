import { describe } from 'vitest';
import { customerPostgres } from '../helpers/customer-postgres.js';
import { customerChildrenCases } from '../helpers/customer-children.cases.js';
describe.skipIf(
  !process.env.CUSTOMER_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('PostgreSQL17 disposable', () => {
  customerChildrenCases('Batch 1A.2 native invariants', customerPostgres, true);
});
