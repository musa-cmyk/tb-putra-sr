'use client';
import { StatusBadge } from '@tbpsr/ui';
import { useState } from 'react';
import { useLocale } from '../lib/i18n';
import { purchasingText, type PurchasingRow } from './purchasing-api';
import { IconButton } from '../components/tidy';
const idLabels = {
  title: 'Kontak pemasok',
  empty: 'Belum ada kontak pemasok.',
  primaryStatus: 'Utama',
  inactive: 'Nonaktif',
  edit: 'Edit kontak',
  deactivate: 'Nonaktifkan kontak',
  add: 'Tambah kontak',
  newContact: 'Kontak baru',
  name: 'Nama kontak',
  role: 'Jabatan',
  phone: 'Telepon kontak',
  email: 'Email kontak',
  primary: 'Kontak utama',
  save: 'Simpan kontak',
  cancel: 'Batal',
};
const enLabels: Record<keyof typeof idLabels, string> = {
  title: 'Supplier contacts',
  empty: 'No supplier contacts yet.',
  primaryStatus: 'Primary',
  inactive: 'Inactive',
  edit: 'Edit contact',
  deactivate: 'Deactivate contact',
  add: 'Add contact',
  newContact: 'New contact',
  name: 'Contact name',
  role: 'Job title',
  phone: 'Contact phone',
  email: 'Contact email',
  primary: 'Primary contact',
  save: 'Save contact',
  cancel: 'Cancel',
};
export function SupplierContacts({
  rows,
  permissions,
  pending,
  onSave,
  onDeactivate,
}: {
  rows: PurchasingRow[];
  permissions: string[];
  pending: boolean;
  onSave: (body: Record<string, unknown>, row?: PurchasingRow) => void;
  onDeactivate: (row: PurchasingRow) => void;
}) {
  const { locale } = useLocale();
  const text = locale === 'en-US' ? enLabels : idLabels;
  const [selected, setSelected] = useState<PurchasingRow>();
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [primary, setPrimary] = useState(false);
  const canCreate = permissions.includes('master.supplier_contact.create'),
    canUpdate = permissions.includes('master.supplier_contact.update'),
    canDeactivate = permissions.includes('master.supplier_contact.deactivate');
  function edit(row?: PurchasingRow) {
    setSelected(row);
    setEditing(true);
    setValues(
      Object.fromEntries(
        ['name', 'role_title', 'phone', 'email'].map((key) => [
          key,
          purchasingText(row?.[key] ?? ''),
        ]),
      ),
    );
    setPrimary(Boolean(row?.is_primary));
  }
  return (
    <section className="card">
      <div className="section-head">
        <h2>{text.title}</h2>
        {canCreate ? (
          <IconButton icon="plus" label={text.add} disabled={pending} onClick={() => edit()} />
        ) : null}
      </div>
      {!rows.length ? <p>{text.empty}</p> : null}
      <ul className="row-list">
        {rows.map((row) => (
          <li key={row.id}>
            <div className="row-title">
              <strong>{row.name}</strong>
              {row.is_primary ? <StatusBadge tone="good">{text.primaryStatus}</StatusBadge> : null}
              {row.active === false ? <StatusBadge tone="off">{text.inactive}</StatusBadge> : null}
            </div>
            <span className="muted">
              {[row.role_title, row.phone, row.email]
                .filter(Boolean)
                .map((value) => purchasingText(value))
                .join(' · ')}
            </span>
            <span className="row-actions">
              {canUpdate ? (
                <IconButton
                  icon="edit"
                  label={text.edit}
                  disabled={pending}
                  onClick={() => edit(row)}
                />
              ) : null}
              {canDeactivate && row.active !== false ? (
                <IconButton
                  icon="stop"
                  tone="danger"
                  label={text.deactivate}
                  disabled={pending}
                  onClick={() => onDeactivate(row)}
                />
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      {editing && (selected ? canUpdate : canCreate) ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            onSave(
              {
                name: values.name,
                role_title: values.role_title || null,
                phone: values.phone || null,
                email: values.email || null,
                is_primary: primary,
              },
              selected,
            );
          }}
        >
          <fieldset className="form-grid" disabled={pending}>
            <legend>{selected ? text.edit : text.newContact}</legend>
            {[
              ['name', text.name],
              ['role_title', text.role],
              ['phone', text.phone],
              ['email', text.email],
            ].map(([key, label]) => (
              <label key={key} className="field">
                {label}
                <input
                  required={key === 'name'}
                  type={key === 'email' ? 'email' : 'text'}
                  value={values[key!] ?? ''}
                  onChange={(event) =>
                    setValues((previous) => ({ ...previous, [key!]: event.target.value }))
                  }
                />
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={primary}
                onChange={(event) => setPrimary(event.target.checked)}
              />
              {text.primary}
            </label>
            <button type="submit">{text.save}</button>
            <button type="button" className="secondary" onClick={() => setEditing(false)}>
              {text.cancel}
            </button>
          </fieldset>
        </form>
      ) : null}
    </section>
  );
}
