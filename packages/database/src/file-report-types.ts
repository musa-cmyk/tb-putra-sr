import type { Generated } from 'kysely';
import type { Timestamp, JsonValue } from './types.js';
interface FileReportRoot {
  id: string;
  company_id: string;
  version_no: Generated<number>;
  created_at: Generated<Timestamp>;
  created_by: string | null;
  updated_at: Generated<Timestamp>;
  updated_by: string | null;
}
export interface AttachmentsTable extends FileReportRoot {
  storage_key: string;
  file_name: string;
  mime_type: string;
  byte_size: string;
  sha256: string;
  classification: string;
  uploaded_by: string;
  uploaded_at: Timestamp;
  deleted_at: Timestamp | null;
}
export interface ReportJobsTable extends FileReportRoot {
  report_code: string;
  requested_by: string;
  parameters_json: JsonValue;
  as_of_at: Timestamp;
  format: 'PDF' | 'XLSX' | 'CSV';
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  output_attachment_id: string | null;
  row_count: string | null;
  completed_at: Timestamp | null;
  error_message: string | null;
}
export interface FileReportDatabaseSchema {
  attachments: AttachmentsTable;
  report_jobs: ReportJobsTable;
}
