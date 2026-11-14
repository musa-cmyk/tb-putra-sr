// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageSwitch, LocaleProvider } from '../app/lib/i18n';
import { SupplierContacts } from '../app/purchasing/supplier-contacts';
import type { PurchasingRow } from '../app/purchasing/purchasing-api';

const row: PurchasingRow = {
  id: '78000000-0000-4000-8000-000000000001',
  version_no: 3,
  name: 'Kontak sintetis',
  role_title: 'Buyer',
  phone: '000123',
  email: 'fixture@example.invalid',
  is_primary: true,
  active: true,
};
const permissions = ['create', 'update', 'deactivate'].map(
  (action) => 'master.supplier_contact.' + action,
);
function show(rows = [row], allowed = permissions, pending = false) {
  const onSave = vi.fn(),
    onDeactivate = vi.fn();
  render(
    <LocaleProvider>
      <LanguageSwitch />
      <SupplierContacts
        rows={rows}
        permissions={allowed}
        pending={pending}
        onSave={onSave}
        onDeactivate={onDeactivate}
      />
    </LocaleProvider>,
  );
  return { onSave, onDeactivate };
}
function english() {
  fireEvent.change(screen.getByRole('combobox', { name: 'Bahasa' }), {
    target: { value: 'en-US' },
  });
  expect(screen.getByRole('combobox', { name: 'Language' })).toHaveValue('en-US');
}
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('PRD-ADM-008 / AC-GEN-035: bahasa panel kontak pemasok', () => {
  it('mengikuti English pada judul, status dan aksi tanpa menerjemahkan data kontak', () => {
    show([
      row,
      {
        ...row,
        id: '78000000-0000-4000-8000-000000000002',
        name: 'Arsip contoh',
        is_primary: false,
        active: false,
      },
    ]);
    english();
    expect(screen.getByRole('heading', { name: 'Supplier contacts' })).toBeInTheDocument();
    expect(screen.getByText('Kontak sintetis', { exact: false })).toHaveTextContent('Primary');
    expect(screen.getByText('Arsip contoh', { exact: false })).toHaveTextContent('Inactive');
    expect(screen.getAllByRole('button', { name: 'Edit contact' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Deactivate contact' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Add contact' })).toBeInTheDocument();
    expect(screen.getAllByText(/fixture@example.invalid/)).toHaveLength(2);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('bahasa Indonesia tetap default untuk empty state dan formulir', () => {
    show([]);
    expect(screen.getByRole('heading', { name: 'Kontak pemasok' })).toBeInTheDocument();
    expect(screen.getByText('Belum ada kontak pemasok.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Tambah kontak' }));
    expect(screen.getByRole('group', { name: 'Kontak baru' })).toBeInTheDocument();
    expect(screen.getByLabelText('Nama kontak')).toBeRequired();
    expect(screen.getByLabelText('Email kontak')).toHaveAttribute('type', 'email');
  });
  it('pergantian bahasa saat mengisi kontak baru mempertahankan input dan payload canonical', () => {
    const { onSave } = show([]);
    fireEvent.click(screen.getByRole('button', { name: 'Tambah kontak' }));
    fireEvent.change(screen.getByLabelText('Nama kontak'), { target: { value: 'Data tetap' } });
    fireEvent.change(screen.getByLabelText('Telepon kontak'), { target: { value: '000123' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Kontak utama' }));
    english();
    expect(screen.getByRole('group', { name: 'New contact' })).toBeInTheDocument();
    expect(screen.getByLabelText('Contact name')).toHaveValue('Data tetap');
    expect(screen.getByLabelText('Contact phone')).toHaveValue('000123');
    expect(screen.getByRole('checkbox', { name: 'Primary contact' })).toBeChecked();
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save contact' }));
    expect(onSave).toHaveBeenCalledWith(
      { name: 'Data tetap', role_title: null, phone: '000123', email: null, is_primary: true },
      undefined,
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it('edit, cancel dan deactivate tetap mengacu pada row existing saat bahasa berubah', () => {
    const { onSave, onDeactivate } = show();
    english();
    fireEvent.click(screen.getByRole('button', { name: 'Edit contact' }));
    expect(screen.getByLabelText('Job title')).toHaveValue('Buyer');
    fireEvent.change(screen.getByLabelText('Job title'), { target: { value: 'Purchasing' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), {
      target: { value: 'id-ID' },
    });
    expect(screen.getByLabelText('Jabatan')).toHaveValue('Purchasing');
    fireEvent.click(screen.getByRole('button', { name: 'Simpan kontak' }));
    expect(onSave).toHaveBeenCalledWith(
      {
        name: row.name,
        role_title: 'Purchasing',
        phone: row.phone,
        email: row.email,
        is_primary: true,
      },
      row,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Batal' }));
    expect(screen.queryByLabelText('Nama kontak')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Nonaktifkan kontak' }));
    expect(onDeactivate).toHaveBeenCalledWith(row);
  });
  it('pemilihan bahasa tidak memberi aksi tanpa permission kontak tersendiri', () => {
    const { onSave, onDeactivate } = show([row], []);
    english();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(onSave).not.toHaveBeenCalled();
    expect(onDeactivate).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it('pending tetap menonaktifkan kontrol dan terjemahan empty state tersedia dalam English', () => {
    const { onSave, onDeactivate } = show([], permissions, true);
    english();
    expect(screen.getByText('No supplier contacts yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add contact' })).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
    expect(onDeactivate).not.toHaveBeenCalled();
  });
});
