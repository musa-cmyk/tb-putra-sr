'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

export type Locale = 'id-ID' | 'en-US';

const messages = {
  'id-ID': {
    language: 'Bahasa',
    indonesian: 'Indonesia',
    english: 'English',
    home: 'Beranda',
    context: 'Konteks',
    security: 'Keamanan',
    access: 'Akses',
    audit: 'Audit',
    logout: 'Keluar',
    selectedBranch: 'Cabang terpilih',
    company: 'Perusahaan',
    checkingSession: 'Memeriksa sesi aman…',
    pageForbidden: 'Anda tidak memiliki izin untuk membuka halaman ini.',
    systemEyebrow: 'Sistem operasional terpadu',
    systemBoundary:
      'Akses internal dibatasi oleh identitas, izin, dan konteks perusahaan yang divalidasi server.',
    signIn: 'Masuk',
    verifyMfa: 'Verifikasi MFA',
    username: 'Username',
    usernameRequired: 'Username wajib diisi.',
    password: 'Kata sandi',
    passwordRequired: 'Kata sandi wajib diisi.',
    checking: 'Memeriksa…',
    method: 'Metode',
    authenticatorApp: 'Aplikasi autentikator',
    recoveryCode: 'Kode pemulihan',
    sixDigitCode: 'Kode 6 digit',
    verifying: 'Memverifikasi…',
    verify: 'Verifikasi',
    back: 'Kembali',
    loginFailed: 'Login tidak dapat diselesaikan.',
    mfaFailed: 'Verifikasi MFA gagal.',
    mfaNoSession: 'Verifikasi MFA tidak menghasilkan sesi.',
    chooseContext: 'Pilih konteks operasional',
    applying: 'Menerapkan…',
    continue: 'Lanjutkan',
    loadingContexts: 'Memuat konteks yang diizinkan…',
    contextsUnavailable: 'Konteks tidak dapat dimuat. Coba lagi tanpa mengubah pilihan aktif.',
    noContexts: 'Tidak ada konteks operasional yang diizinkan. Hubungi administrator.',
    allowedCombinations: 'Kombinasi yang diizinkan server',
    branch: 'Cabang',
    withoutWarehouse: 'Tanpa gudang',
    withoutCounter: 'Tanpa counter',
    contextFailed: 'Konteks tidak dapat dipilih.',
    spineTitle: 'Konteks dan keamanan operasional',
    identity: 'Identitas',
    session: 'Sesi',
    contextActiveBranch: 'Cabang, gudang, atau counter telah dipilih.',
    contextActiveCompany: 'Konteks perusahaan aktif.',
    chooseOperationalContext: 'Pilih konteks operasional',
    activeSliceBoundary: 'Batas slice aktif',
    activeSliceDescription:
      'F0-A menyediakan autentikasi, sesi, otorisasi, konteks tenant, audit, idempotensi, konkurensi, dan outbox. Modul transaksi bisnis belum diaktifkan.',
    accountSecurity: 'Keamanan akun',
    saveRecoveryCodes: 'Simpan kode pemulihan sekali ini.',
    multiFactorAuthentication: 'Autentikasi multi-faktor',
    status: 'Status',
    notEnabled: 'BELUM AKTIF',
    startTotp: 'Mulai pendaftaran TOTP',
    totpInstruction:
      'Tambahkan secret berikut ke aplikasi autentikator. Secret hanya ditampilkan pada tahap ini.',
    confirmMfa: 'Konfirmasi MFA',
    activeSessions: 'Sesi aktif dan riwayat',
    loadingSessions: 'Memuat sesi…',
    sessionsUnavailable: 'Daftar sesi tidak tersedia.',
    device: 'Perangkat',
    signedInAt: 'Waktu masuk',
    idleExpiry: 'Kedaluwarsa idle',
    action: 'Tindakan',
    thisSession: 'Sesi ini',
    revokeSession: 'Cabut sesi',
    securityCommandFailed: 'Perintah keamanan gagal.',
    securityReauthenticationRequired: 'Autentikasi ulang diperlukan.',
    securityReauthenticationExplanation:
      'Perubahan keamanan ini telah mencabut sesi lama. Simpan kode pemulihan, lalu masuk kembali untuk memperoleh sesi dan status CSRF baru.',
    signInAgain: 'Masuk kembali',
    auditTrail: 'Jejak audit',
    auditImmutable: 'Log audit tidak dapat diubah atau dihapus. Nilai sensitif tidak ditampilkan.',
    loadingAudit: 'Memuat jejak audit…',
    auditUnavailable: 'Jejak audit tidak dapat dimuat.',
    auditEmpty: 'Belum ada entri audit pada konteks ini.',
    time: 'Waktu',
    entity: 'Entitas',
    actor: 'Pelaku',
    accessAdministration: 'Pengguna, peran, izin, dan scope',
    changeSaved: 'Perubahan tersimpan dan dicatat dalam audit.',
    changeFailed: 'Perubahan gagal.',
    inviteUser: 'Undang pengguna',
    invitedNoDemoPassword: 'Pengguna baru dibuat dalam status INVITED tanpa kata sandi demo.',
    optionalEmail: 'Email opsional',
    createInvitation: 'Buat undangan',
    createRole: 'Buat peran',
    roleCode: 'Kode peran',
    roleName: 'Nama peran',
    users: 'Pengguna',
    loadingUsers: 'Memuat pengguna…',
    usersUnavailable: 'Daftar pengguna tidak tersedia.',
    viewAccess: 'Lihat akses',
    effectiveAccessPreview: 'Pratinjau akses efektif',
    calculatingAccess: 'Menghitung akses…',
    scheduledActiveRoles: 'Peran terjadwal/aktif',
    active: 'aktif',
    scheduledInactive: 'terjadwal/tidak aktif',
    directInheritedScopes: 'Scope langsung dan turunan',
    permissionCatalog: 'Katalog izin',
    canonicalPermissions: 'izin kanonik. Izin sensitif ditandai dengan teks.',
    module: 'Modul',
    code: 'Kode',
    classification: 'Klasifikasi',
    sensitive: 'Sensitif',
    standard: 'Standar',
    roles: 'Peran',
  },
  'en-US': {
    language: 'Language',
    indonesian: 'Indonesia',
    english: 'English',
    home: 'Home',
    context: 'Context',
    security: 'Security',
    access: 'Access',
    audit: 'Audit',
    logout: 'Sign out',
    selectedBranch: 'Selected branch',
    company: 'Company',
    checkingSession: 'Checking secure session…',
    pageForbidden: 'You do not have permission to open this page.',
    systemEyebrow: 'Unified operations system',
    systemBoundary:
      'Internal access is restricted by server-validated identity, permission, and company context.',
    signIn: 'Sign in',
    verifyMfa: 'Verify MFA',
    username: 'Username',
    usernameRequired: 'Username is required.',
    password: 'Password',
    passwordRequired: 'Password is required.',
    checking: 'Checking…',
    method: 'Method',
    authenticatorApp: 'Authenticator app',
    recoveryCode: 'Recovery code',
    sixDigitCode: '6-digit code',
    verifying: 'Verifying…',
    verify: 'Verify',
    back: 'Back',
    loginFailed: 'Sign in could not be completed.',
    mfaFailed: 'MFA verification failed.',
    mfaNoSession: 'MFA verification did not create a session.',
    chooseContext: 'Choose operational context',
    applying: 'Applying…',
    continue: 'Continue',
    loadingContexts: 'Loading permitted contexts…',
    contextsUnavailable:
      'Contexts could not be loaded. Try again without changing the active selection.',
    noContexts: 'No operational context is permitted. Contact an administrator.',
    allowedCombinations: 'Server-permitted combinations',
    branch: 'Branch',
    withoutWarehouse: 'No warehouse',
    withoutCounter: 'No counter',
    contextFailed: 'The context could not be selected.',
    spineTitle: 'Operational context and security',
    identity: 'Identity',
    session: 'Session',
    contextActiveBranch: 'A branch, warehouse, or counter is selected.',
    contextActiveCompany: 'Company context is active.',
    chooseOperationalContext: 'Choose operational context',
    activeSliceBoundary: 'Active slice boundary',
    activeSliceDescription:
      'F0-A provides authentication, sessions, authorization, tenant context, audit, idempotency, concurrency, and outbox. Business transaction modules are not enabled.',
    accountSecurity: 'Account security',
    saveRecoveryCodes: 'Save these one-time recovery codes.',
    multiFactorAuthentication: 'Multi-factor authentication',
    status: 'Status',
    notEnabled: 'NOT ENABLED',
    startTotp: 'Start TOTP enrollment',
    totpInstruction:
      'Add the following secret to your authenticator app. It is shown only at this stage.',
    confirmMfa: 'Confirm MFA',
    activeSessions: 'Active sessions and history',
    loadingSessions: 'Loading sessions…',
    sessionsUnavailable: 'The session list is unavailable.',
    device: 'Device',
    signedInAt: 'Signed in',
    idleExpiry: 'Idle expiry',
    action: 'Action',
    thisSession: 'This session',
    revokeSession: 'Revoke session',
    securityCommandFailed: 'The security command failed.',
    securityReauthenticationRequired: 'Reauthentication is required.',
    securityReauthenticationExplanation:
      'This security change revoked the old session. Save the recovery codes, then sign in again to establish a new session and CSRF state.',
    signInAgain: 'Sign in again',
    auditTrail: 'Audit trail',
    auditImmutable: 'Audit logs cannot be changed or deleted. Sensitive values are not shown.',
    loadingAudit: 'Loading audit trail…',
    auditUnavailable: 'The audit trail is unavailable.',
    auditEmpty: 'There are no audit entries in this context.',
    time: 'Time',
    entity: 'Entity',
    actor: 'Actor',
    accessAdministration: 'Users, roles, permissions, and scopes',
    changeSaved: 'The change was saved and recorded in the audit trail.',
    changeFailed: 'The change failed.',
    inviteUser: 'Invite user',
    invitedNoDemoPassword: 'A new user is created with INVITED status and no demo password.',
    optionalEmail: 'Optional email',
    createInvitation: 'Create invitation',
    createRole: 'Create role',
    roleCode: 'Role code',
    roleName: 'Role name',
    users: 'Users',
    loadingUsers: 'Loading users…',
    usersUnavailable: 'The user list is unavailable.',
    viewAccess: 'View access',
    effectiveAccessPreview: 'Effective access preview',
    calculatingAccess: 'Calculating access…',
    scheduledActiveRoles: 'Scheduled/active roles',
    active: 'active',
    scheduledInactive: 'scheduled/inactive',
    directInheritedScopes: 'Direct and inherited scopes',
    permissionCatalog: 'Permission catalog',
    canonicalPermissions: 'canonical permissions. Sensitive permissions are identified with text.',
    module: 'Module',
    code: 'Code',
    classification: 'Classification',
    sensitive: 'Sensitive',
    standard: 'Standard',
    roles: 'Roles',
  },
} as const;

export type MessageKey = keyof (typeof messages)['id-ID'];

interface LocaleContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: (key: MessageKey) => string;
  formatDateTime: (value: string | Date, style?: 'short' | 'medium') => string;
  formatCurrency: (value: number) => string;
}

const LocaleContext = createContext<LocaleContextValue | null>(null);

export function formatLocaleCurrency(locale: Locale, value: number): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'IDR' }).format(value);
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>('id-ID');

  useEffect(() => {
    const saved = window.localStorage.getItem('tbpsr-locale');
    if (saved === 'id-ID' || saved === 'en-US') setLocaleState(saved);
  }, []);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    window.localStorage.setItem('tbpsr-locale', next);
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const t = useCallback((key: MessageKey) => messages[locale][key], [locale]);
  const formatDateTime = useCallback(
    (value: string | Date, style: 'short' | 'medium' = 'short') =>
      new Intl.DateTimeFormat(locale, { dateStyle: style, timeStyle: style }).format(
        new Date(value),
      ),
    [locale],
  );
  const formatCurrency = useCallback(
    (value: number) => formatLocaleCurrency(locale, value),
    [locale],
  );
  const context = useMemo(
    () => ({ locale, setLocale, t, formatDateTime, formatCurrency }),
    [locale, setLocale, t, formatDateTime, formatCurrency],
  );
  return <LocaleContext.Provider value={context}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleContextValue {
  const value = useContext(LocaleContext);
  if (!value) throw new Error('useLocale must be used within LocaleProvider');
  return value;
}

export function LanguageSwitch() {
  const { locale, setLocale, t } = useLocale();
  return (
    <div className="language-switch">
      <label htmlFor="language-select">{t('language')}</label>
      <select
        id="language-select"
        aria-label={t('language')}
        value={locale}
        onChange={(event) => setLocale(event.target.value as Locale)}
      >
        <option value="id-ID">{t('indonesian')}</option>
        <option value="en-US">{t('english')}</option>
      </select>
    </div>
  );
}
