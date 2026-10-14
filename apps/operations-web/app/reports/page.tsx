'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { Protected } from '../components/protected';
import { AppHeader } from '../components/app-header';
import { useSession } from '../providers';
import { apiRequest, ApiError } from '../lib/api';
interface Definition {
  code: string;
  name: string;
}
interface Job {
  id: string;
  status: string;
  output_available: boolean;
  output_attachment_id: string | null;
  row_count: string | null;
  as_of_at: string;
  generated_at?: string;
  freshness_status?: string;
}
function Workspace() {
  const { profile, accessToken } = useSession();
  const context = {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
  };
  const can = (p: string) => Boolean(profile?.permissions.includes(p));
  const [q, setQ] = useState(''),
    [warehouse, setWarehouse] = useState(''),
    [includeZero, setZero] = useState(false),
    [anomaly, setAnomaly] = useState(false),
    [id, setId] = useState<string | null>(null),
    [message, setMessage] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  const catalog = useQuery({
    queryKey: ['stock-reports', profile?.user.id, profile?.session.context],
    queryFn: () => apiRequest<Definition[]>('/api/v1/reports/catalog', context),
    retry: false,
    gcTime: 0,
  });
  const available =
    !catalog.isFetching &&
    !catalog.isError &&
    catalog.data?.data.some((d) => d.code === 'INVENTORY_STOCK_QUANTITY_V1');
  const job = useQuery({
    queryKey: ['stock-report-job', profile?.user.id, profile?.session.context, id],
    queryFn: () => apiRequest<Job>(`/api/v1/report-jobs/${id}`, context),
    enabled: Boolean(id),
    retry: false,
    gcTime: 0,
    refetchInterval: (query) =>
      ['QUEUED', 'RUNNING'].includes(query.state.data?.data.status ?? '') ? 1500 : false,
  });
  const report = job.isError || job.isFetching ? undefined : job.data?.data;
  const labels: Record<string, string> = {
    QUEUED: 'Dalam antrean',
    RUNNING: 'Sedang dibuat',
    COMPLETED: 'Siap diunduh',
    FAILED: 'Gagal — hasil belum tersedia',
  };
  async function action(operation: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try {
      await operation();
    } catch (e) {
      setMessage(e instanceof ApiError ? e.message : 'Tindakan belum berhasil. Coba lagi.');
    } finally {
      setBusy(false);
    }
  }
  async function generate() {
    if (!available || !can('report.generate') || !can('inventory.balance.read')) return;
    await action(async () => {
      const result = await apiRequest<{ id: string }>('/api/v1/report-jobs', {
        ...context,
        method: 'POST',
        csrf: true,
        idempotent: true,
        body: {
          report_code: 'INVENTORY_STOCK_QUANTITY_V1',
          format: 'CSV',
          parameters_json: {
            definition_version: 1,
            ...(q.trim() ? { q: q.trim() } : {}),
            ...(warehouse ? { warehouse_id: warehouse } : {}),
            include_zero: includeZero,
            anomaly_only: anomaly,
          },
        },
      });
      setId(result.data.id);
    });
  }
  async function download() {
    if (!report?.output_available || !report.output_attachment_id || !can('attachment.read'))
      return;
    await action(async () => {
      const instruction = await apiRequest<{ download_url: string }>(
        `/api/v1/attachments/${report.output_attachment_id}/download`,
        context,
      );
      const result = await apiRequest<Blob>(instruction.data.download_url, {
        ...context,
        responseType: 'blob',
      });
      const url = URL.createObjectURL(result.data),
        link = document.createElement('a');
      link.href = url;
      link.download = 'kuantitas-stok-demo.csv';
      link.click();
      URL.revokeObjectURL(url);
    });
  }
  return (
    <PageShell
      title="Laporan stok"
      eyebrow="Salinan kuantitas stok dan reservasi pada satu waktu. File privat untuk review demo."
    >
      <Notice>
        CSV maksimal 100 baris stok dan 1 MiB. Persempit pencarian bila hasil melampaui batas.
        Salinan lama tidak mengikuti perubahan stok berikutnya.
      </Notice>
      {catalog.isPending ? (
        <p>Memuat jenis laporan.</p>
      ) : catalog.isError ? (
        <Notice>
          Laporan tidak dapat dimuat.{' '}
          <Button onClick={() => void catalog.refetch()}>Coba lagi</Button>
        </Notice>
      ) : !available ? (
        <Notice>Laporan stok belum tersedia untuk cakupan ini.</Notice>
      ) : null}
      {message ? <Notice>{message}</Notice> : null}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void generate();
        }}
      >
        <Field
          id="stock-report-query"
          label="Cari SKU atau produk"
          value={q}
          maxLength={160}
          onChange={(e) => setQ(e.target.value)}
        />
        <Field
          id="stock-report-warehouse"
          label="ID gudang (opsional)"
          value={warehouse}
          onChange={(e) => setWarehouse(e.target.value)}
        />
        <label>
          <input
            type="checkbox"
            checked={includeZero}
            onChange={(e) => setZero(e.target.checked)}
          />{' '}
          Sertakan saldo nol yang ada
        </label>
        <label>
          <input type="checkbox" checked={anomaly} onChange={(e) => setAnomaly(e.target.checked)} />{' '}
          Hanya anomali stok negatif
        </label>
        <Button
          type="submit"
          disabled={busy || !available || !can('report.generate') || !can('inventory.balance.read')}
        >
          Buat CSV stok
        </Button>
      </form>
      {id ? (
        <section aria-label="Hasil laporan">
          {job.isError ? (
            <Notice>
              Hasil tidak tersedia atau izin berubah.{' '}
              <Button onClick={() => void job.refetch()}>Periksa lagi</Button>
            </Notice>
          ) : report ? (
            <>
              <p role="status">{labels[report.status] ?? 'Status belum dikenali'}</p>
              <p>Data per: {report.as_of_at}</p>
              {report.generated_at ? <p>Dibuat: {report.generated_at}</p> : null}
              <p>Basis posting — salinan tetap</p>
              {report.row_count !== null ? (
                <p>
                  {report.row_count === '0'
                    ? 'Tidak ada baris stok pada filter ini.'
                    : `${report.row_count} baris stok`}
                </p>
              ) : null}
              <Button
                onClick={() => void download()}
                disabled={busy || !report.output_available || !can('attachment.read')}
              >
                Unduh CSV stok
              </Button>
            </>
          ) : (
            <p>Memuat hasil.</p>
          )}
        </section>
      ) : null}
    </PageShell>
  );
}
export default function ReportsPage() {
  const { profile } = useSession();
  const identity = JSON.stringify([
    profile?.session.id,
    profile?.session.context,
    profile?.permissions,
  ]);
  return (
    <Protected permission="report.read">
      <AppHeader />
      <Workspace key={identity} />
    </Protected>
  );
}
