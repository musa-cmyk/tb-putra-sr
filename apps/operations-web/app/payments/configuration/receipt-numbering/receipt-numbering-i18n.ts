export const numberingMessages = {
  'id-ID': {
    title: 'Penomoran dokumen',
    form: 'Ajukan format nomor dokumen',
    document: 'Dokumen',
    documents: {
      PAYMENT_RECEIPT: 'Struk pembayaran (kuitansi)',
      CASH_SESSION: 'Sesi kas (buka/tutup kas)',
      PURCHASE_ORDER: 'Pesanan pembelian (PO)',
      GOODS_RECEIPT: 'Penerimaan barang (GR)',
      GOODS_RECEIPT_REVERSAL: 'Pembatalan penerimaan barang',
    },
    inactive: 'Fitur pengajuan belum diaktifkan.',
    scope:
      'Pengajuan memakai cabang pada konteks aktif. Pilih cabang yang benar melalui menu Konteks sebelum mengisi.',
    forbidden:
      'Pengajuan perlu sesi aktif, izin mengatur penomoran, dan akses ke cabang terkait. Periksa sesi dan kewenangan Anda.',
    template: 'Format nomor',
    period: 'Periode penomoran',
    choose: 'Pilih periode secara eksplisit',
    none: 'Tanpa reset periode',
    year: 'Tahunan (YYYY)',
    month: 'Bulanan (YYYYMM)',
    from: 'Berlaku mulai (UTC)',
    until: 'Berlaku sebelum (UTC)',
    noEnd: 'Saya memilih tanpa batas akhir',
    syntax:
      'Contoh: KAS/{BR}/{PERIOD}/{SEQ:4} menjadi KAS/PST/202611/0001. {SEQ} (nomor urut) wajib ada satu kali; {SEQ:4} berarti nomor urut dibuat 4 digit (0001). {BR} = kode cabang, {PERIOD} = tahun atau tahun-bulan. Jika nomor diulang setiap tahun/bulan, format wajib memakai {PERIOD}.',
    submit: 'Ajukan melalui approval',
    pending: 'Mengirim pengajuan…',
    validation:
      'Periksa template, periode dan waktu UTC. Isi batas akhir atau pilih tanpa batas akhir; batas akhir harus setelah awal.',
    unknown:
      'Hasil pengajuan belum pasti. Isian asli disimpan; ulangi pengajuan yang sama setelah cabang dan kewenangan Anda sesuai.',
    retry: 'Ulangi pengajuan yang sama',
    held: 'Konteks atau sesi berubah. Pengajuan lama ditahan; jangan membuat pengajuan baru untuk mengganti hasil yang belum pasti.',
    changed: 'Konteks berubah. Mulai form kosong untuk cabang aktif sebelum mengajukan.',
    reset: 'Mulai form untuk konteks ini',
    conflict:
      'Pengajuan ditahan karena pengaturan atau aturan persetujuan belum tersedia atau berubah. Periksa kembali data dan pengaturannya.',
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
    title: 'Document numbering',
    form: 'Propose a document number format',
    document: 'Document',
    documents: {
      PAYMENT_RECEIPT: 'Payment receipt',
      CASH_SESSION: 'Cash session (open/close)',
      PURCHASE_ORDER: 'Purchase order (PO)',
      GOODS_RECEIPT: 'Goods receipt (GR)',
      GOODS_RECEIPT_REVERSAL: 'Goods receipt reversal',
    },
    inactive: 'Configuration proposals are not enabled.',
    scope:
      'This proposal uses the branch in the active context. Select the correct branch through Context before filling the form.',
    forbidden:
      'A proposal requires an active session, numbering-creation permission and the appropriate branch scope. Check your current session and authority.',
    template: 'Number format',
    period: 'Numbering period',
    choose: 'Select a period explicitly',
    none: 'No period reset',
    year: 'Yearly (YYYY)',
    month: 'Monthly (YYYYMM)',
    from: 'Effective from (UTC)',
    until: 'Effective before (UTC)',
    noEnd: 'I explicitly choose no end time',
    syntax:
      'Example: KAS/{BR}/{PERIOD}/{SEQ:4} becomes KAS/PST/202611/0001. {SEQ} (running number) must appear once; {SEQ:4} pads it to 4 digits (0001). {BR} = branch code, {PERIOD} = year or year-month. A number that restarts every year/month must include {PERIOD}.',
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
