import { createTestDatabase } from '@tbpsr/testing';
import { customerChildrenCases } from '../helpers/customer-children.cases.js';
customerChildrenCases(
  'Batch 1A.2 embedded transaction boundaries (native concurrency NOT RUN)',
  createTestDatabase,
  false,
);
