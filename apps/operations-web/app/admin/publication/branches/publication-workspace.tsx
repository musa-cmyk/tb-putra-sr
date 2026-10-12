'use client';
import { useState, useRef } from 'react';
import Link from 'next/link';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Button, Field, Notice, PageShell } from '@tbpsr/ui';
import { AppHeader } from '../../../components/app-header';
import { Protected } from '../../../components/protected';
import { useSession } from '../../../providers';
import { apiRequest, ApiError } from '../../../lib/api';
const days = {
  MONDAY: 'Senin',
  TUESDAY: 'Selasa',
  WEDNESDAY: 'Rabu',
  THURSDAY: 'Kamis',
  FRIDAY: 'Jumat',
  SATURDAY: 'Sabtu',
  SUNDAY: 'Minggu',
};
type Day = keyof typeof days;
type Interval = { open: string; close: string };
type Hours = {
  timezone: string;
  weekly: Record<Day, Interval[]>;
  holiday_overrides: Array<{
    date: string;
    closed: boolean;
    label: string;
    intervals?: Interval[];
  }>;
};
type Candidate = {
  public_whatsapp: string | null;
  public_map_url: string | null;
  business_hours_json: Hours | null;
};
type State = Candidate & {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  address_json: Record<string, unknown>;
  public_enabled: boolean;
  version_no: number;
};
type Preview = {
  code: string;
  name: string;
  address: Record<string, string | null>;
  phone: string | null;
  whatsapp: string | null;
  map_url: string | null;
  business_hours: Hours | null;
  opening_status: string;
  preview: true;
};
function useContext() {
  const { profile, accessToken } = useSession();
  return {
    ...(accessToken ? { accessToken } : {}),
    ...(profile ? { companyId: profile.session.context.company_id } : {}),
    scope: JSON.stringify([
      profile?.session.id,
      profile?.session.version_no,
      profile?.session.context,
      profile?.permissions,
    ]),
    can: (permission: string) => Boolean(profile?.permissions.includes(permission)),
  };
}
function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === 'VERSION_CONFLICT')
      return 'Data berubah. Muat ulang dan buat pratinjau kembali.';
    if (['FORBIDDEN', 'SCOPE_FORBIDDEN'].includes(error.code))
      return 'Izin atau cakupan cabang tidak mengizinkan tindakan ini.';
    if (error.status === 422)
      return 'Isian belum sah. Periksa nomor, tautan, zona waktu serta jam buka.';
  }
  return 'Tindakan belum berhasil. Muat ulang untuk memeriksa status terakhir.';
}
const emptyHours = (): Hours => ({
  timezone: 'Asia/Jakarta',
  weekly: {
    MONDAY: [],
    TUESDAY: [],
    WEDNESDAY: [],
    THURSDAY: [],
    FRIDAY: [],
    SATURDAY: [],
    SUNDAY: [],
  },
  holiday_overrides: [],
});
function Editor({ state, onReload }: { state: State; onReload: () => Promise<unknown> }) {
  const context = useContext(),
    cache = useQueryClient(),
    [draft, setDraft] = useState<Candidate>({
      public_whatsapp: state.public_whatsapp,
      public_map_url: state.public_map_url,
      business_hours_json: state.business_hours_json,
    }),
    [preview, setPreview] = useState<Preview | null>(null);
  const draftRef = useRef(draft);
  const change = (patch: Partial<Candidate>) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraft(next);
    setPreview(null);
  };
  const hours = draft.business_hours_json;
  const setDay = (day: Day, intervals: Interval[]) => {
    if (hours)
      change({ business_hours_json: { ...hours, weekly: { ...hours.weekly, [day]: intervals } } });
  };
  const setHoliday = (index: number, value: Hours['holiday_overrides'][number]) => {
    if (hours)
      change({
        business_hours_json: {
          ...hours,
          holiday_overrides: hours.holiday_overrides.map((current, i) =>
            i === index ? value : current,
          ),
        },
      });
  };
  const execute = useMutation({
    mutationFn: async (kind: 'preview' | 'publish' | 'unpublish') => {
      if (kind === 'preview') {
        const input = draftRef.current,
          identity = JSON.stringify(input);
        const r = await apiRequest<Preview>(`/api/v1/branches/${state.id}/publication/preview`, {
          ...context,
          method: 'POST',
          body: input,
        });
        if (JSON.stringify(draftRef.current) === identity) setPreview(r.data);
        return;
      }
      await apiRequest(`/api/v1/branches/${state.id}/publication/${kind}`, {
        ...context,
        method: 'POST',
        idempotent: true,
        expectedVersion: state.version_no,
        body:
          kind === 'publish'
            ? { ...draft, expected_version: state.version_no }
            : { expected_version: state.version_no },
      });
      setPreview(null);
      await cache.invalidateQueries({ queryKey: ['publication-branch', context.scope, state.id] });
    },
    onError: () => setPreview(null),
  });
  return (
    <section className="card">
      <h2>{state.name}</h2>
      <p>{state.public_enabled ? 'Cabang tampil di katalog' : 'Cabang belum tampil di katalog'}</p>
      <p>
        Alamat dan telepon memakai data master cabang. Formulir ini mengatur informasi yang akan
        ditampilkan kepada pengunjung.
      </p>
      <Field
        id="branch-whatsapp"
        label="WhatsApp untuk pengunjung (opsional)"
        value={draft.public_whatsapp ?? ''}
        onChange={(e) => change({ public_whatsapp: e.target.value || null })}
      />
      <p>Gunakan nomor internasional, misalnya awalan 62. Tautan tidak mengirim pesan otomatis.</p>
      <Field
        id="branch-map"
        label="Tautan lokasi Maps (opsional)"
        value={draft.public_map_url ?? ''}
        onChange={(e) => change({ public_map_url: e.target.value || null })}
      />
      <label>
        <input
          type="checkbox"
          checked={Boolean(hours)}
          onChange={(e) => change({ business_hours_json: e.target.checked ? emptyHours() : null })}
        />{' '}
        Jam buka telah ditetapkan
      </label>
      {!hours ? (
        <p>Jadwal belum ditetapkan; pengunjung diarahkan untuk menghubungi toko.</p>
      ) : (
        <>
          <Field
            id="branch-timezone"
            label="Zona waktu"
            value={hours.timezone}
            onChange={(e) =>
              change({ business_hours_json: { ...hours, timezone: e.target.value } })
            }
          />
          <p>Isi jadwal yang sudah disetujui. Hari tanpa rentang jam ditampilkan sebagai tutup.</p>
          {(Object.keys(days) as Day[]).map((day) => (
            <fieldset key={day}>
              <legend>{days[day]}</legend>
              {hours.weekly[day].map((interval, index) => (
                <div className="page-actions" key={index}>
                  <Field
                    id={`branch-${day}-${index}-open`}
                    label={`Buka ${days[day]} ${index + 1}`}
                    type="time"
                    value={interval.open}
                    onChange={(e) =>
                      setDay(
                        day,
                        hours.weekly[day].map((value, i) =>
                          i === index ? { ...value, open: e.target.value } : value,
                        ),
                      )
                    }
                  />
                  <Field
                    id={`branch-${day}-${index}-close`}
                    label={`Tutup ${days[day]} ${index + 1}`}
                    type="time"
                    value={interval.close}
                    onChange={(e) =>
                      setDay(
                        day,
                        hours.weekly[day].map((value, i) =>
                          i === index ? { ...value, close: e.target.value } : value,
                        ),
                      )
                    }
                  />
                  <Button
                    className="secondary"
                    onClick={() =>
                      setDay(
                        day,
                        hours.weekly[day].filter((_, i) => i !== index),
                      )
                    }
                  >
                    Hapus rentang {days[day]} {index + 1}
                  </Button>
                </div>
              ))}
              {!hours.weekly[day].length && <p>Tutup</p>}
              <Button
                className="secondary"
                onClick={() => setDay(day, [...hours.weekly[day], { open: '', close: '' }])}
              >
                Tambah rentang {days[day]}
              </Button>
            </fieldset>
          ))}
          <h3>Pengecualian tanggal</h3>
          <p>
            Hari libur menggantikan jadwal biasa. Rentang khusus yang sudah tersimpan dipertahankan.
          </p>
          {hours.holiday_overrides.map((holiday, index) => (
            <div key={index}>
              <Field
                id={`branch-holiday-${index}-date`}
                label={`Tanggal pengecualian ${index + 1}`}
                type="date"
                value={holiday.date}
                onChange={(e) =>
                  change({
                    business_hours_json: {
                      ...hours,
                      holiday_overrides: hours.holiday_overrides.map((value, i) =>
                        i === index ? { ...value, date: e.target.value } : value,
                      ),
                    },
                  })
                }
              />
              <Field
                id={`branch-holiday-${index}-label`}
                label={`Keterangan pengecualian ${index + 1}`}
                value={holiday.label}
                onChange={(e) =>
                  change({
                    business_hours_json: {
                      ...hours,
                      holiday_overrides: hours.holiday_overrides.map((value, i) =>
                        i === index ? { ...value, label: e.target.value } : value,
                      ),
                    },
                  })
                }
              />
              <p>
                {holiday.closed
                  ? 'Tutup'
                  : holiday.intervals?.map((i) => `${i.open}–${i.close}`).join(', ')}
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={holiday.closed}
                  onChange={(e) =>
                    setHoliday(index, {
                      date: holiday.date,
                      label: holiday.label,
                      closed: e.target.checked,
                      ...(!e.target.checked
                        ? { intervals: holiday.intervals ?? [{ open: '', close: '' }] }
                        : {}),
                    })
                  }
                />{' '}
                Tutup pada tanggal ini
              </label>
              {!holiday.closed && (
                <>
                  {(holiday.intervals ?? []).map((interval, range) => (
                    <div className="page-actions" key={range}>
                      <Field
                        id={`branch-holiday-${index}-${range}-open`}
                        label={`Buka pengecualian ${index + 1}, rentang ${range + 1}`}
                        type="time"
                        value={interval.open}
                        onChange={(e) =>
                          setHoliday(index, {
                            ...holiday,
                            intervals: (holiday.intervals ?? []).map((current, i) =>
                              i === range ? { ...current, open: e.target.value } : current,
                            ),
                          })
                        }
                      />
                      <Field
                        id={`branch-holiday-${index}-${range}-close`}
                        label={`Tutup pengecualian ${index + 1}, rentang ${range + 1}`}
                        type="time"
                        value={interval.close}
                        onChange={(e) =>
                          setHoliday(index, {
                            ...holiday,
                            intervals: (holiday.intervals ?? []).map((current, i) =>
                              i === range ? { ...current, close: e.target.value } : current,
                            ),
                          })
                        }
                      />
                      <Button
                        className="secondary"
                        onClick={() =>
                          setHoliday(index, {
                            ...holiday,
                            intervals: holiday.intervals?.filter((_, i) => i !== range) ?? [],
                          })
                        }
                      >
                        Hapus rentang pengecualian {index + 1}/{range + 1}
                      </Button>
                    </div>
                  ))}
                  <Button
                    className="secondary"
                    onClick={() =>
                      setHoliday(index, {
                        ...holiday,
                        intervals: [...(holiday.intervals ?? []), { open: '', close: '' }],
                      })
                    }
                  >
                    Tambah rentang pengecualian {index + 1}
                  </Button>
                </>
              )}
              <Button
                className="secondary"
                onClick={() =>
                  change({
                    business_hours_json: {
                      ...hours,
                      holiday_overrides: hours.holiday_overrides.filter((_, i) => i !== index),
                    },
                  })
                }
              >
                Hapus pengecualian {index + 1}
              </Button>
            </div>
          ))}
          <Button
            className="secondary"
            onClick={() =>
              change({
                business_hours_json: {
                  ...hours,
                  holiday_overrides: [
                    ...hours.holiday_overrides,
                    { date: '', closed: true, label: '' },
                  ],
                },
              })
            }
          >
            Tambah pengecualian tanggal
          </Button>
        </>
      )}
      <div className="page-actions">
        {context.can('public.branch.preview') && (
          <Button disabled={execute.isPending} onClick={() => execute.mutate('preview')}>
            Pratinjau cabang
          </Button>
        )}
        {context.can('public.branch.publish') && (
          <>
            <Button
              disabled={execute.isPending || !preview}
              onClick={() => execute.mutate('publish')}
            >
              Terbitkan cabang
            </Button>
            <Button
              className="secondary"
              disabled={execute.isPending || !state.public_enabled}
              onClick={() => execute.mutate('unpublish')}
            >
              Tarik cabang
            </Button>
          </>
        )}
        <Button
          className="secondary"
          disabled={execute.isPending}
          onClick={() => {
            setPreview(null);
            void onReload();
          }}
        >
          Muat ulang
        </Button>
      </div>
      {execute.isError && <Notice kind="error">{errorMessage(execute.error)}</Notice>}
      {preview && (
        <section aria-label="Pratinjau cabang">
          <h3>Pratinjau cabang — belum disimpan</h3>
          <p>{preview.name}</p>
          <p>{Object.values(preview.address).filter(Boolean).join(', ')}</p>
          <p>{preview.whatsapp ? `WhatsApp: ${preview.whatsapp}` : 'WhatsApp belum ditetapkan'}</p>
          {preview.map_url && (
            <a href={preview.map_url} target="_blank" rel="noopener noreferrer">
              Lihat lokasi di Maps
            </a>
          )}
          <p>
            {preview.opening_status === 'OPEN'
              ? 'Buka sekarang'
              : preview.opening_status === 'CLOSED'
                ? 'Sedang tutup'
                : 'Hubungi toko untuk jadwal'}
          </p>
        </section>
      )}
    </section>
  );
}
function Content() {
  const context = useContext(),
    [selected, setSelected] = useState('');
  const choices = useQuery({
    queryKey: ['publication-branch-choices', context.scope],
    queryFn: () =>
      apiRequest<{ branches: Array<{ id: string; code: string; name: string }> }>(
        '/api/v1/me/contexts',
        context,
      ),
  });
  const state = useQuery({
    queryKey: ['publication-branch', context.scope, selected],
    enabled: Boolean(selected),
    queryFn: () => apiRequest<State>(`/api/v1/branches/${selected}/publication`, context),
  });
  return (
    <>
      <AppHeader />
      <PageShell eyebrow="Katalog toko" title="Publikasi cabang">
        <p>
          <Link href={{ pathname: '/admin/publication/products' }}>Publikasi produk</Link>
        </p>
        <Notice>
          Pratinjau tidak menyimpan perubahan. Tindakan tersedia sesuai izin dan cakupan cabang
          Anda.
        </Notice>
        <div className="field">
          <label htmlFor="publication-branch">Pilih cabang</label>
          <select
            id="publication-branch"
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">Pilih cabang</option>
            {choices.data?.data.branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.code} — {b.name}
              </option>
            ))}
          </select>
        </div>
        {choices.isPending && <p>Memuat cabang…</p>}
        {choices.isError && <Notice kind="error">{errorMessage(choices.error)}</Notice>}
        {selected && state.isPending && <p>Memuat informasi cabang…</p>}
        {state.isError && <Notice kind="error">{errorMessage(state.error)}</Notice>}
        {state.data && (
          <Editor
            key={state.data.data.id + ':' + state.data.data.version_no}
            state={state.data.data}
            onReload={() => state.refetch()}
          />
        )}
      </PageShell>
    </>
  );
}
export function BranchPublicationWorkspace() {
  const context = useContext();
  return (
    <Protected>
      {context.can('public.branch.read') ? (
        <Content key={context.scope} />
      ) : (
        <>
          <AppHeader />
          <PageShell eyebrow="Katalog toko" title="Publikasi cabang">
            <Notice kind="error">Anda belum memiliki izin membaca publikasi cabang.</Notice>
          </PageShell>
        </>
      )}
    </Protected>
  );
}
