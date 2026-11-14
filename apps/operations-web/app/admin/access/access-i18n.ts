'use client';

import { useLocale } from '../../lib/i18n';

const messages = {
  setup: ['Penyiapan administrasi', 'Administrative setup'],
  usersTable: ['Tabel pengguna', 'Users table'],
  email: ['Email', 'Email'],
  replaceWarning: [
    'Menyimpan mengganti seluruh set izin {role} dan mencabut sesi yang terdampak. Pengguna yang terdampak harus masuk kembali.',
    'Saving replaces the complete {role} permission set and revokes affected sessions. Affected users must sign in again.',
  ],
  savePermissions: ['Simpan seluruh set izin', 'Save complete permission set'],
  revokeRole: ['Cabut peran', 'Revoke role'],
  revokeScope: ['Cabut scope', 'Revoke scope'],
  scheduleRole: ['Jadwalkan penetapan peran', 'Schedule role assignment'],
  role: ['Peran', 'Role'],
  chooseRole: ['Pilih peran', 'Choose a role'],
  effectiveFrom: ['Berlaku mulai', 'Effective from'],
  effectiveTo: ['Berlaku sampai (opsional)', 'Effective to (optional)'],
  accessWarning: [
    'Menetapkan atau mencabut akses segera mencabut sesi pengguna yang terdampak. Pengguna harus masuk kembali.',
    "Assigning or revoking access immediately revokes the affected user's sessions. The user must sign in again.",
  ],
  assignRole: ['Tetapkan peran terjadwal', 'Assign scheduled role'],
  assignExplicitScope: ['Tetapkan scope eksplisit', 'Assign explicit scope'],
  scopeType: ['Jenis scope', 'Scope type'],
  scopeId: ['ID scope', 'Scope ID'],
  effect: ['Efek', 'Effect'],
  assignScope: [
    'Tetapkan scope dan cabut sesi terdampak',
    'Assign scope and revoke affected sessions',
  ],
  deactivate: ['Nonaktifkan pengguna', 'Deactivate user'],
  deactivateWarning: [
    'Tindakan ini membuat akun tidak dapat dipakai dan mencabut seluruh sesi, token refresh, serta status browser yang terikat CSRF yang terdampak. SYSTEM_ADMIN terakhir yang masih dapat digunakan dilindungi oleh server.',
    'This makes the account unusable and revokes every affected session, refresh token, and CSRF-bound browser state. The last usable SYSTEM_ADMIN is protected by the server.',
  ],
  deactivateSelected: ['Nonaktifkan pengguna terpilih', 'Deactivate selected user'],
  auditHistory: ['Riwayat audit', 'Audit history'],
  auditTable: ['Tabel riwayat audit', 'Audit history table'],
  requestId: ['Request ID', 'Request ID'],
  permissionTable: ['Tabel katalog izin', 'Permission catalog table'],
  permissionTree: ['Pohon izin peran', 'Role permission tree'],
  systemAdminWarning: [
    'SYSTEM_ADMIN adalah peran terlindungi yang setara dengan pemilik. Kewenangannya tidak dapat diganti melalui editor umum ini.',
    'SYSTEM_ADMIN is the protected owner-equivalent role. Its authority cannot be replaced through this generic editor.',
  ],
  forbidden: [
    'Perubahan akses tidak diizinkan untuk pengguna, peran, atau scope ini.',
    'This access change is not permitted for this user, role, or scope.',
  ],
  sessionExpired: [
    'Sesi berubah atau kedaluwarsa. Silakan masuk kembali.',
    'Session changed or expired. Please sign in again.',
  ],
  conflict: [
    'Data atau versi akses berubah. Muat ulang dan periksa kembali.',
    'Access data or its version changed. Reload and review.',
  ],
  validation: [
    'Periksa kembali isian administrasi akses.',
    'Review the access administration fields.',
  ],
  unavailable: [
    'Pengguna atau peran tidak tersedia pada scope ini.',
    'The user or role is unavailable in this scope.',
  ],
} as const;

export function useAccessText() {
  const { locale } = useLocale();
  return (key: keyof typeof messages) => messages[key][locale === 'en-US' ? 1 : 0];
}
