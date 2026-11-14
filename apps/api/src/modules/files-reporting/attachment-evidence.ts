import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/contracts.js';
export interface AttachmentMetadata {
  company_id: string;
  storage_key: string;
  file_name: string;
  mime_type: string;
  byte_size: string;
  sha256: string;
  classification: string;
}
export interface AttachmentPolicy {
  maxBytes: bigint;
  mimeTypes: readonly string[];
  classifications: readonly string[];
}
// Port server-only. Tidak menerima pernyataan "clean" dari payload client.
export interface AttachmentEvidencePort {
  policy(metadata: AttachmentMetadata): Promise<AttachmentPolicy | null>;
  inspect(metadata: AttachmentMetadata): Promise<{
    bytes: Uint8Array;
    detectedMime: string;
    accepted: boolean;
    scan: 'CLEAN' | 'REJECTED' | 'UNAVAILABLE';
  } | null>;
}
@Injectable()
export class UnavailableAttachmentEvidence implements AttachmentEvidencePort {
  policy(): Promise<null> {
    return Promise.resolve(null);
  }
  inspect(): Promise<null> {
    return Promise.resolve(null);
  }
}
export async function verifyAttachmentEvidence(
  metadata: AttachmentMetadata,
  port: AttachmentEvidencePort,
) {
  const policy = await port.policy(metadata);
  if (!policy || policy.maxBytes <= 0n)
    throw new AppError(409, 'STATE_CONFLICT', 'Konfigurasi file belum sah');
  if (
    !/^\d+$/.test(metadata.byte_size) ||
    !/^([0-9a-f]{64})$/.test(metadata.sha256) ||
    !metadata.file_name ||
    metadata.file_name.length > 255 ||
    /[\\/]/.test(metadata.file_name) ||
    [...metadata.file_name].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    throw AppError.validation('attachment', 'INVALID_METADATA', 'Metadata file tidak valid');
  const size = BigInt(metadata.byte_size);
  if (
    size > policy.maxBytes ||
    !policy.mimeTypes.includes(metadata.mime_type) ||
    !policy.classifications.includes(metadata.classification)
  )
    throw AppError.validation(
      'attachment',
      'POLICY_REJECTED',
      'File tidak memenuhi konfigurasi yang berlaku',
    );
  const evidence = await port.inspect(metadata);
  if (!evidence || evidence.scan === 'UNAVAILABLE')
    throw new AppError(409, 'STATE_CONFLICT', 'Pemeriksaan file belum tersedia');
  if (
    !evidence.accepted ||
    evidence.scan !== 'CLEAN' ||
    evidence.detectedMime !== metadata.mime_type ||
    BigInt(evidence.bytes.byteLength) !== size ||
    createHash('sha256').update(evidence.bytes).digest('hex') !== metadata.sha256
  )
    throw AppError.validation(
      'attachment',
      'VERIFICATION_FAILED',
      'Bukti file tidak cocok atau tidak aman',
    );
  return { sha256: metadata.sha256, byte_size: metadata.byte_size, mime_type: metadata.mime_type };
}
