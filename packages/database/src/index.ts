import { Kysely, PostgresDialect } from 'kysely';
import { Pool, types } from 'pg';
import type { DatabaseSchema } from './types.js';
export { revokeAffectedUserSessions } from './session-revocation.js';

types.setTypeParser(20, (value) => value);
types.setTypeParser(1700, (value) => value);

export type Database = Kysely<DatabaseSchema>;
export type * from './delivery-types.js';
export type * from './cash-session-types.js';
export type * from './payment-types.js';
export type * from './settlement-types.js';
export type {
  ApprovalAction,
  ApprovalActionsTable,
  ApprovalPoliciesTable,
  ApprovalRequestStatus,
  ApprovalRequestsTable,
  ApprovalScopeType,
  BarcodeRegistryTable,
  BarcodeTargetType,
  BrandsTable,
  CategoriesTable,
  CustomerTypesTable,
  CustomersTable,
  DatabaseSchema,
  JsonValue,
  InventoryLedgerTable,
  InventoryMovementType,
  InventoryPostingsTable,
  InventoryPostingType,
  ProductSkusTable,
  ProductsTable,
  SkuUnitsTable,
  StockBalancesTable,
  StockAdjustmentItemsTable,
  StockAdjustmentsTable,
  StockAdjustmentStatus,
  StockOpnameItemsTable,
  StockOpnamesTable,
  StockOpnameStatus,
  StockLocationsTable,
  StockLocationType,
  StockReservationsTable,
  StockReservationStatus,
  StockTransferItemsTable,
  StockTransfersTable,
  StockTransferStatus,
  TransferDiscrepanciesTable,
  TransferDiscrepancyCategory,
  TransferDiscrepancyResolutionsTable,
  TransferDispatchesTable,
  TransferDispatchItemsTable,
  TransferReceiptsTable,
  TransferReceiptItemsTable,
  Timestamp,
  UnitsTable,
} from './types.js';
export {
  appendAuditLog,
  appendOutboxEvent,
  type AppendAuditLogInput,
  type AppendOutboxEventInput,
} from './control-plane.js';
export {
  committedMigrationsDirectory,
  createMigrationVerifier,
  loadMigrationManifest,
  migrationFiles,
  verifyMigrations,
  type MigrationManifestEntry,
  type MigrationVerifier,
} from './migrate.js';
export {
  executeDatabaseRelease,
  runDatabaseRelease,
  type DatabaseReleaseLogEntry,
  type DatabaseReleaseLogger,
  type DatabaseReleaseOperations,
  type DatabaseReleaseStage,
} from './release.js';

export function createPool(connectionString: string, options: { max?: number } = {}): Pool {
  return new Pool({
    connectionString,
    max: options.max ?? 10,
    application_name: 'tbpsr-f0a',
  });
}

export function createDatabase(pool: Pool): Database {
  return new Kysely<DatabaseSchema>({ dialect: new PostgresDialect({ pool }) });
}

export type * from './payment-posting-types.js';
