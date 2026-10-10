import { createTestDatabase } from '@tbpsr/testing';
import { customerLifecycleCases } from '../helpers/customer-lifecycle.cases.js';
customerLifecycleCases(createTestDatabase, false);
