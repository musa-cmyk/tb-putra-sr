export const organizationDeactivateMessages = {
  'id-ID': {
    title: 'Ajukan penonaktifan lokasi',
    help: 'Lokasi tetap aktif sampai persetujuan akhir. Saldo, kewajiban dan ketergantungan operasional harus selesai; data yang belum lengkap memblokir tindakan. Riwayat tetap tersedia.',
    comment: 'Alasan penonaktifan',
    confirm: 'Saya mengajukan penonaktifan lokasi ini melalui persetujuan',
    submit: 'Ajukan penonaktifan',
    pending: 'Mengajukan…',
    retry: 'Ulangi pengajuan asli',
    unknown:
      'Hasil belum diketahui. Alasan, versi dan kunci pengajuan asli dikunci; ulangi hanya pengajuan yang sama.',
    dependencies:
      'Penonaktifan diblokir oleh saldo atau ketergantungan aktif. Selesaikan melalui alur yang sah sebelum mengajukan kembali.',
    unverified:
      'Penonaktifan belum dapat diproses karena pembuktian kewajiban belum lengkap. Data yang tidak tersedia tidak dianggap nol.',
    conflict: 'Versi lokasi berubah. Muat versi terbaru dan konfirmasikan pengajuan kembali.',
    reload: 'Muat versi terbaru',
    denied: 'Kewenangan atau scope tidak tersedia. Muat ulang konteks sebelum melanjutkan.',
    error: 'Pengajuan belum dapat diterima. Lokasi tidak dinyatakan nonaktif.',
    queued: 'Pengajuan penonaktifan tersimpan',
    queuedHelp:
      'Ini tanda terima awal, bukan status persetujuan terkini. Lokasi belum dinyatakan nonaktif.',
    open: 'Buka persetujuan',
    request: 'Request ID',
    version: 'Versi lokasi',
    inactive: 'Lokasi sudah nonaktif; riwayat tetap dapat dibaca.',
  },
  'en-US': {
    title: 'Request location deactivation',
    help: 'The location remains active until final approval. Balances, obligations and operational dependencies must be resolved; incomplete evidence blocks the action. History remains available.',
    comment: 'Reason for deactivation',
    confirm: 'I request deactivation of this location through approval',
    submit: 'Request deactivation',
    pending: 'Submitting…',
    retry: 'Retry the original request',
    unknown:
      'The outcome is unknown. The original reason, version and request key are locked; retry only the same request.',
    dependencies:
      'Deactivation is blocked by balances or active dependencies. Resolve them through the authorized workflow before submitting again.',
    unverified:
      'Deactivation cannot proceed because obligation evidence is incomplete. Unavailable data is not treated as zero.',
    conflict:
      'The location version changed. Reload the current version and confirm the request again.',
    reload: 'Reload current version',
    denied: 'Authority or scope is unavailable. Reload the context before continuing.',
    error: 'The request could not be accepted. The location has not been declared inactive.',
    queued: 'Deactivation request recorded',
    queuedHelp:
      'This is the initial receipt, not the current approval status. The location has not been declared inactive.',
    open: 'Open approval',
    request: 'Request ID',
    version: 'Location version',
    inactive: 'The location is inactive; history remains readable.',
  },
} as const;
