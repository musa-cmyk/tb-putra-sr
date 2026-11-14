export const nameCorrectionMessages = {
  'id-ID': {
    proposalError:
      'Pengajuan belum dapat dibuat. Periksa pengajuan sebelumnya dan kewenangan, atau hubungi penanggung jawab konfigurasi persetujuan. Nama tidak berubah.',
    propose: 'Ajukan koreksi nama untuk persetujuan',
    queued:
      'Pengajuan tercatat PENDING saat dibuat. Nama belum berubah; ini bukan status approval terkini.',
    openApproval: 'Buka pengajuan persetujuan',
    approvalRead: 'Pembacaan pengajuan memerlukan kewenangan approval yang sesuai.',
    supersedes: 'ID pengajuan RETURNED/REJECTED yang diperbaiki (jika ada)',
    edit: 'Koreksi nama tampilan',
    name: 'Nama tampilan yang dikoreksi',
    reason: 'Alasan koreksi',
    help: 'Hanya perbaikan nama tanpa mengubah arti metode. Perubahan jenis, kode, rekening, status atau perilaku tidak tersedia di sini. Histori transaksi tetap memakai snapshot lamanya. Draf atau pengajuan yang terikat versi lama dapat ditahan untuk ditinjau; tidak diperbarui otomatis.',
    confirm: 'Saya memastikan koreksi ini tidak mengubah arti atau perilaku metode pembayaran.',
    save: 'Simpan koreksi nama',
    cancel: 'Batalkan koreksi',
    saving: 'Menyimpan koreksi…',
    unknown:
      'Hasil belum dapat dipastikan. Tetap di halaman ini; jangan membuat pengajuan baru. Ulangi hanya permintaan asli dengan nama, versi dan kunci yang sama.',
    retry: 'Ulangi koreksi asli',
    conflict:
      'Versi sudah berubah. Muat data terbaru dan tinjau kembali koreksi sebelum mengirim intent baru.',
    refresh: 'Muat dan tinjau versi terbaru',
    approval:
      'Koreksi langsung ditahan oleh policy approval atau pengajuan yang masih terbuka. Tidak ada perubahan nama. Selesaikan pengajuan yang ada atau ajukan koreksi melalui approval canonical; policy yang belum didukung tetap menahan pengajuan.',
    blocked:
      'Koreksi ditahan. Periksa kewenangan dan konteks asli; jangan mengganti permintaan yang hasilnya belum pasti.',
    invalid: 'Isi nama dan alasan koreksi, lalu pastikan makna tidak berubah.',
    error: 'Koreksi ditolak. Periksa data sebelum membuat permintaan baru.',
    saved:
      'Koreksi nama terkonfirmasi tersimpan. Ini tidak mengaktifkan metode atau mengubah histori transaksi.',
    request: 'Request ID',
  },
  'en-US': {
    proposalError:
      'The request could not be created. Check previous requests and authority, or contact the approval configuration owner. The name has not changed.',
    propose: 'Submit name correction for approval',
    queued:
      'The request was recorded PENDING at creation. The name has not changed; this is not the current approval status.',
    openApproval: 'Open approval request',
    approvalRead: 'Reading this request requires appropriate approval authority.',
    supersedes: 'Returned/rejected request ID being revised (if any)',
    edit: 'Correct display name',
    name: 'Corrected display name',
    reason: 'Correction reason',
    help: 'Only correct the name while preserving its meaning. Type, code, account, status and behavior cannot be changed here. Historical transactions retain their original snapshots. Drafts or proposals bound to the old version may be held for review; they are not updated automatically.',
    confirm: 'I confirm that this correction preserves the payment method’s meaning and behavior.',
    save: 'Save name correction',
    cancel: 'Cancel correction',
    saving: 'Saving correction…',
    unknown:
      'The outcome is unknown. Stay on this page and do not create another request. Retry only the original name, version and key.',
    retry: 'Retry original correction',
    conflict: 'The version changed. Refresh and review the correction before sending a new intent.',
    refresh: 'Load and review latest version',
    approval:
      'An approval policy or open request blocks direct correction. The name has not changed. Resolve an existing request or submit through the canonical approval flow; unsupported policies still block the request.',
    blocked:
      'Correction blocked. Check current authority and the original context; do not replace a request whose outcome is unknown.',
    invalid: 'Enter the name and correction reason, and confirm that the meaning is unchanged.',
    error: 'Correction rejected. Review the data before creating a new request.',
    saved:
      'The name correction is confirmed saved. This does not activate the method or rewrite transaction history.',
    request: 'Request ID',
  },
} as const;
