import { describe } from 'vitest';
import { customerPostgres } from '../helpers/customer-postgres.js';
import { customerLifecycleCases } from '../helpers/customer-lifecycle.cases.js';
describe.skipIf(
  !process.env.CUSTOMER_TEST_DATABASE_URL && process.env.RUN_POSTGRES_INTEGRATION !== 'true',
)('K-CUS-06 PostgreSQL17 disposable', () => customerLifecycleCases(customerPostgres, true));
