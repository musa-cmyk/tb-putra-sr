export const cashOpeningMessages = {
  'id-ID': {
    title: 'Buka sesi kas',
    form: 'Pembukaan sesi kas',
    inactive: 'Fitur buka kas belum diaktifkan. Tidak ada perintah yang dikirim.',
    context: 'Pilih cabang dan counter yang diizinkan melalui konteks sesi sebelum membuka kas.',
    branch: 'ID cabang',
    counter: 'ID counter',
    amount: 'Uang awal di laci (Rp)',
    help: 'Wajib diisi, termasuk 0 jika kosong. Tanpa pemisah ribuan; gunakan koma atau titik untuk maksimal dua angka desimal.',
    invalid:
      'Masukkan nominal nonnegatif, maksimal 17 digit rupiah dan dua digit desimal. Nominal tidak boleh kosong.',
    submit: 'Buka kas',
    pending: 'Mengirim pembukaan…',
    retry: 'Periksa ulang dengan perintah yang sama',
    unknown:
      'Hasil pembukaan belum diketahui. Nominal dan perintah dikunci agar tidak tercatat dua kali. Periksa ulang memakai perintah yang sama; jangan membuat pembukaan baru.',
    changed:
      'Konteks atau kewenangan berubah. Hasil lama tidak ditampilkan. Kembali ke cabang dan counter asal dengan kewenangan terkini untuk memeriksa perintah yang sama.',
    approval:
      'Pembukaan ditahan karena membutuhkan persetujuan. Sesi belum dibuka dan tidak ada pengajuan persetujuan otomatis; mekanisme persetujuan harus tersedia terlebih dahulu.',
    forbidden:
      'Sesi atau kewenangan buka kas tidak tersedia. Periksa kewenangan terkini sebelum melanjutkan.',
    conflict:
      'Pembukaan belum dapat diproses karena konflik sesi kas atau konteks. Periksa sesi yang belum selesai sebelum melanjutkan.',
    missing:
      'Cabang atau counter tidak tersedia dalam lingkup yang diizinkan. Perbarui konteks sesi.',
    error: 'Pembukaan ditolak. Periksa nominal dan konteks sesi sebelum mengirim kembali.',
    success: 'Bukti pembukaan diterima',
    receiptHelp:
      'Ini bukti pembukaan asli, termasuk bila dikirim ulang. Bukti ini tidak menyatakan status sesi atau saldo kas terkini.',
    memory:
      'Pemulihan perintah tersedia selama formulir ini tetap terbuka. Jika halaman dimuat ulang, periksa sesi kas sebelum membuat pembukaan baru.',
  },
  'en-US': {
    title: 'Open cash session',
    form: 'Cash session opening',
    inactive: 'Cash opening is not enabled. No command is sent.',
    context: 'Select an authorized branch and counter in the session context before opening cash.',
    branch: 'Branch ID',
    counter: 'Counter ID',
    amount: 'Opening cash in drawer (Rp)',
    help: 'Required, including 0 for an empty drawer. No thousands separators; use a comma or dot for up to two decimal places.',
    invalid:
      'Enter a nonnegative amount with up to 17 rupiah digits and two decimal places. The amount cannot be blank.',
    submit: 'Open cash',
    pending: 'Sending opening…',
    retry: 'Check again with the same command',
    unknown:
      'The opening outcome is unknown. The amount and command are locked to avoid duplicate recording. Check again with the same command; do not create another opening.',
    changed:
      'Context or authority changed. Previous results are hidden. Return to the original branch and counter with current authority to check the same command.',
    approval:
      'Opening is held because approval is required. No session is opened and no approval request is submitted automatically; the approval mechanism must be available first.',
    forbidden:
      'The session or cash-opening authority is unavailable. Check current authority before continuing.',
    conflict:
      'Opening cannot proceed because of a cash-session or context conflict. Check unfinished sessions before continuing.',
    missing:
      'The branch or counter is unavailable within the authorized scope. Update the session context.',
    error: 'Opening was rejected. Check the amount and session context before sending again.',
    success: 'Opening receipt received',
    receiptHelp:
      'This is the original opening receipt, including on replay. It does not establish the current session status or cash balance.',
    memory:
      'Command recovery is available while this form remains open. If the page reloads, check cash sessions before creating another opening.',
  },
} as const;
