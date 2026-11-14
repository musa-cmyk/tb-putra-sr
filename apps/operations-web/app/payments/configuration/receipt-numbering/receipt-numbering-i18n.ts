export const numberingMessages = {
  'id-ID': {
    title: 'Pengajuan nomor receipt',
    form: 'Ajukan konfigurasi nomor receipt',
    inactive: 'Fitur pengajuan belum diaktifkan.',
    scope:
      'Pengajuan memakai cabang pada konteks aktif. Pilih cabang yang benar melalui menu Konteks sebelum mengisi.',
    forbidden:
      'Pengajuan memerlukan sesi aktif, izin membuat konfigurasi penomoran, dan scope cabang yang sesuai. Periksa sesi serta kewenangan terbaru.',
    template: 'Template nomor receipt',
    period: 'Periode penomoran',
    choose: 'Pilih periode secara eksplisit',
    none: 'Tanpa reset periode',
    year: 'Tahunan (YYYY)',
    month: 'Bulanan (YYYYMM)',
    from: 'Berlaku mulai (UTC)',
    until: 'Berlaku sebelum (UTC)',
    noEnd: 'Saya memilih tanpa batas akhir',
    syntax:
      'Token yang didukung: {SEQ} wajib; {BR} dan {PERIOD} opsional. Periode tahunan/bulanan wajib memakai {PERIOD}. Panjang akhir, konflik dan waktu berlaku diperiksa kembali oleh server.',
    submit: 'Ajukan melalui approval',
    pending: 'Mengirim pengajuan…',
    validation:
      'Periksa template, periode dan waktu UTC. Isi batas akhir atau pilih tanpa batas akhir; batas akhir harus setelah awal.',
    unknown:
      'Hasil pengajuan belum diketahui. Payload asli dipertahankan; ulangi hanya pengajuan yang sama setelah konteks dan kewenangan sesuai.',
    retry: 'Ulangi pengajuan yang sama',
    held: 'Konteks atau sesi berubah. Pengajuan lama ditahan; jangan membuat pengajuan baru untuk mengganti hasil yang belum pasti.',
    changed: 'Konteks berubah. Mulai form kosong untuk cabang aktif sebelum mengajukan.',
    reset: 'Mulai form untuk konteks ini',
    conflict:
      'Pengajuan ditahan karena konfigurasi, policy approval atau dependensinya belum tersedia atau berubah. Tinjau data dan konfigurasi yang sah.',
    error: 'Pengajuan tidak dapat diterima. Tinjau isian dan kewenangan sebelum mengirim kembali.',
    saved:
      'Bukti pengajuan tersimpan. Ini bukan konfigurasi aktif; status approval terbaru harus dibaca pada permintaan terkait.',
    number: 'Nomor pengajuan',
    original: 'Status pada bukti pengajuan: PENDING',
    open: 'Buka permintaan approval',
    noRead:
      'Membuka status terbaru memerlukan izin baca permintaan approval. Tidak ada izin baru yang diberikan oleh form ini.',
  },
  'en-US': {
    title: 'Receipt numbering proposal',
    form: 'Propose receipt numbering configuration',
    inactive: 'Configuration proposals are not enabled.',
    scope:
      'This proposal uses the branch in the active context. Select the correct branch through Context before filling the form.',
    forbidden:
      'A proposal requires an active session, numbering-creation permission and the appropriate branch scope. Check your current session and authority.',
    template: 'Receipt number template',
    period: 'Numbering period',
    choose: 'Select a period explicitly',
    none: 'No period reset',
    year: 'Yearly (YYYY)',
    month: 'Monthly (YYYYMM)',
    from: 'Effective from (UTC)',
    until: 'Effective before (UTC)',
    noEnd: 'I explicitly choose no end time',
    syntax:
      'Supported tokens: {SEQ} is required; {BR} and {PERIOD} are optional. Yearly/monthly periods require {PERIOD}. Final length, conflicts and effective dates are checked again by the server.',
    submit: 'Submit for approval',
    pending: 'Submitting proposal…',
    validation:
      'Check the template, period and UTC times. Provide an end time or explicitly choose no end; end must follow start.',
    unknown:
      'The proposal outcome is unknown. The original payload is retained; retry only that proposal after restoring its context and current authority.',
    retry: 'Retry the same proposal',
    held: 'The context or session changed. The original proposal is held; do not create a replacement for an uncertain outcome.',
    changed: 'The context changed. Start a blank form for the active branch before submitting.',
    reset: 'Start form for this context',
    conflict:
      'Configuration, approval policy or its dependencies are unavailable or changed. Review the input and valid configuration.',
    error:
      'The proposal could not be accepted. Review input and authority before submitting again.',
    saved:
      'The proposal receipt is saved. This is not an active configuration; read the linked request for its latest approval status.',
    number: 'Proposal number',
    original: 'Status in the original proposal receipt: PENDING',
    open: 'Open approval request',
    noRead:
      'Reading the latest status requires approval-request read permission. This form does not grant it.',
  },
} as const;
