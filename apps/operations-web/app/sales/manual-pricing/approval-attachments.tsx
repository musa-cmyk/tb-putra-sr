'use client';
import { useState } from 'react';
import { Button, Notice } from '@tbpsr/ui';
import { apiRequest } from '../../lib/api';
import { useSession } from '../../providers';
import { downloadSalesEvidence, type SalesFileRequest } from './price-attachment-panel';

function attachmentIds(payload: unknown): string[] {
  if (!payload || typeof payload !== 'object') return [];
  const snapshot = (payload as { snapshot?: unknown }).snapshot;
  if (!snapshot || typeof snapshot !== 'object') return [];
  const lines = (snapshot as { lines?: unknown }).lines;
  if (!Array.isArray(lines)) return [];
  const ids: string[] = [];
  // Ambil hanya field attachment_id canonical, bukan URL/path arbitrary dalam catatan.
  function visit(value: unknown) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    for (const [key, item] of Object.entries(value)) {
      if (key === 'attachment_id' && typeof item === 'string' && /^[a-f0-9-]{36}$/i.test(item))
        ids.push(item);
      else if (typeof item === 'object') visit(item);
    }
  }
  lines.forEach(visit);
  return [...new Set(ids)];
}
export function SalesApprovalAttachments({
  payload,
  approvalId,
}: {
  payload: unknown;
  approvalId: string;
}) {
  const { profile, accessToken } = useSession(),
    [error, setError] = useState('');
  const context = profile?.session.context,
    ids = attachmentIds(payload);
  if (!ids.length) return null;
  const request: SalesFileRequest = (path, options = {}) =>
    apiRequest(path, {
      ...options,
      accessToken: accessToken!,
      companyId: context!.company_id,
      posContext: {
        branch_id: context!.branch_id!,
        warehouse_id: context!.warehouse_id!,
        counter_id: context!.counter_id!,
      },
    });
  return (
    <section aria-label="Bukti pengajuan harga">
      <h3>Bukti pengajuan harga</h3>
      <p>Unduhan memerlukan izin lampiran dan penugasan pemeriksaan yang sesuai.</p>
      {ids.map((id, index) => (
        <Button
          key={id}
          type="button"
          onClick={() => {
            setError('');
            void downloadSalesEvidence(request, id, approvalId).catch((value) =>
              setError(value instanceof Error ? value.message : 'Bukti belum dapat diunduh.'),
            );
          }}
        >
          Unduh bukti harga {index + 1}
        </Button>
      ))}
      {error ? <Notice kind="error">{error}</Notice> : null}
    </section>
  );
}
