// POS-GUIDE-01 (Owner 2026-12-25): what Mode lengkap is for and what happens after it.
export function FullModeGuide() {
  return (
    <details className="card" open>
      <summary>
        <strong>Kapan memakai Mode lengkap?</strong>
      </summary>
      <p>
        Pembeli bayar tunai dan membawa barangnya sendiri? Pakai <strong>Kasir cepat</strong>. Mode
        lengkap dipakai bila:
      </p>
      <ul>
        <li>pelanggan membayar nanti (kredit / tempo);</li>
        <li>barang diantar ke alamat pelanggan;</li>
        <li>pelanggan membayar lewat transfer atau QRIS;</li>
        <li>pesanan ditahan dulu dan dilanjutkan nanti.</li>
      </ul>
      <p>
        <strong>Langkahnya:</strong>
      </p>
      <ol>
        <li>
          Pilih barang, lalu tekan <strong>Simpan konsep</strong>. Stok belum berkurang.
        </li>
        <li>
          Tekan <strong>Lanjutkan pesanan ini</strong>, lalu pilih pelanggan, cara bayar, dan
          diambil atau diantar.
        </li>
        <li>
          Konfirmasi, lalu <strong>bukukan</strong>. Faktur terbit.
        </li>
        <li>Terima pembayarannya, atau buat surat jalan bila barang diantar.</li>
      </ol>
    </details>
  );
}
