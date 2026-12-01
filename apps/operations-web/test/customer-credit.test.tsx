// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CustomerCreditView,
  limitInput,
  type CreditProfile,
} from '../app/master/customers/customer-credit-panel';

// CRD-01a (Owner decisions 2026-11-22: CR-01, CR-03, CR-04).
const profile: CreditProfile = {
  id: 'da000000-0000-4000-8000-0000000000f1',
  customer_id: 'da000000-0000-4000-8000-0000000000f2',
  credit_limit: '5000000.00',
  payment_term_days: 14,
  credit_status: 'ACTIVE',
  version_no: 2,
  exposure: {
    outstanding: '1250000.00',
    available: '3750000.00',
    overdue_invoices: 0,
    overdue_amount: '0.00',
    grace_days: 7,
  },
  credit_allowed: true,
};
const view = (
  p: CreditProfile | null,
  overrides: Partial<Parameters<typeof CustomerCreditView>[0]> = {},
) => {
  const onSave = vi.fn(),
    onStop = vi.fn();
  render(
    <CustomerCreditView
      profile={p}
      locale="id-ID"
      canCreate
      canUpdate
      canStop
      busy={false}
      message={null}
      onSave={onSave}
      onStop={onStop}
      {...overrides}
    />,
  );
  return { onSave, onStop };
};

describe('CRD-01a panel kredit pelanggan', () => {
  afterEach(cleanup);

  it('membaca batas yang diketik dengan titik ribuan', () => {
    expect(limitInput('5.000.000')).toBe('5000000');
    expect(limitInput('250000,50')).toBe('250000.50');
    expect(limitInput('-1')).toBeNull();
  });

  it('menampilkan batas, utang, sisa batas, dan menyimpan perubahan', async () => {
    const { onSave } = view(profile);
    expect(screen.getByText('Boleh kredit')).toBeInTheDocument();
    expect(screen.getByText('Rp 1.250.000')).toBeInTheDocument();
    expect(screen.getByText('Rp 3.750.000')).toBeInTheDocument();
    const user = userEvent.setup();
    await user.clear(screen.getByLabelText('Batas kredit (Rp)'));
    await user.type(screen.getByLabelText('Batas kredit (Rp)'), '7.500.000');
    await user.click(screen.getByRole('button', { name: 'Simpan' }));
    expect(onSave).toHaveBeenCalledWith({
      credit_limit: '7500000',
      payment_term_days: 14,
      reactivate: false,
    });
  });

  it('pelanggan tanpa pengaturan: penjelasan dan tombol Atur kredit', async () => {
    const { onSave } = view(null);
    expect(screen.getByText(/belum punya pengaturan kredit/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.type(screen.getByLabelText('Batas kredit (Rp)'), '1000000');
    await user.click(screen.getByRole('button', { name: 'Atur kredit' }));
    expect(onSave).toHaveBeenCalledWith({
      credit_limit: '1000000',
      payment_term_days: 14,
      reactivate: false,
    });
  });

  it('faktur telat memberi peringatan; menghentikan kredit butuh alasan', async () => {
    const { onStop } = view({
      ...profile,
      credit_allowed: false,
      exposure: { ...profile.exposure, overdue_invoices: 2, overdue_amount: '900000.00' },
    });
    expect(screen.getByText(/2 faktur telat lebih dari 7 hari/)).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Hentikan kredit' }));
    expect(onStop).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Alasan menghentikan'), 'Sering telat');
    await user.click(screen.getByRole('button', { name: 'Hentikan kredit' }));
    expect(onStop).toHaveBeenCalledWith('Sering telat');
  });

  it('kredit yang dihentikan bisa diaktifkan lagi; tanpa izin ubah hanya bisa dilihat', async () => {
    const { onSave } = view({ ...profile, credit_status: 'INACTIVE', credit_allowed: false });
    expect(screen.getByText('Kredit dihentikan')).toBeInTheDocument();
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Aktifkan lagi dengan isian di atas' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ reactivate: true }));
    cleanup();
    view(profile, { canUpdate: false, canStop: false });
    expect(screen.queryByRole('button')).toBeNull();
  });
});
