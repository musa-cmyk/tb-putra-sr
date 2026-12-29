/** One plain sentence per menu entry, shown in the bubble when somebody points at it. */
export const menuHelp: Record<string, [string, string]> = {
  '/': ['Ringkasan toko hari ini.', "Today's overview of the store."],
  '/pos': [
    'Cari barang, hitung belanja, dan terima uang.',
    'Find goods, total the sale and take cash.',
  ],
  '/sales/orders': [
    'Semua penjualan yang tersimpan, dan langkah berikutnya.',
    'All saved sales and their next step.',
  ],
  '/sales/manual-pricing': [
    'Ubah harga atau beri potongan pada penjualan yang belum dikonfirmasi.',
    'Change a price or give a discount on a sale that is not confirmed yet.',
  ],
  '/delivery': [
    'Surat jalan: siapkan, berangkatkan, dan catat barang sampai.',
    'Delivery notes: prepare, dispatch and record arrival.',
  ],
  '/sales/returns': ['Catat barang yang dikembalikan pelanggan.', 'Record goods brought back.'],
  '/cash/sessions': [
    'Buka laci kas di awal kerja, hitung dan tutup di akhir.',
    'Open the drawer at the start, count and close it at the end.',
  ],
  '/payments/receipts': ['Bukti pembayaran pelanggan.', 'Customer payment receipts.'],
  '/payments/receipts/noncash': [
    'Catat pembayaran lewat transfer bank atau QRIS.',
    'Record a bank transfer or QRIS payment.',
  ],
  '/finance/receivables': [
    'Siapa yang masih berutang dan sudah telat berapa hari.',
    'Who still owes and how many days late.',
  ],
  '/inventory': ['Stok barang per gudang.', 'Stock per warehouse.'],
  '/inventory/minimum': [
    'Batas stok tiap barang. Di bawah batas ini, aplikasi memberi tanda stok menipis.',
    'The stock limit of each item. Below it, the app warns that stock is low.',
  ],
  '/inventory/ledger': ['Riwayat barang masuk dan keluar.', 'History of goods in and out.'],
  '/inventory/reservations': [
    'Barang yang sudah dipesan tetapi belum keluar.',
    'Goods promised to an order but not yet out.',
  ],
  '/inventory/adjustments': [
    'Betulkan jumlah stok, misalnya barang rusak.',
    'Correct a stock quantity, for example damaged goods.',
  ],
  '/inventory/opname': [
    'Hitung barang di rak lalu cocokkan dengan sistem.',
    'Count the shelves and compare with the system.',
  ],
  '/inventory/transfers': ['Pindahkan barang antar gudang.', 'Move goods between warehouses.'],
  '/admin/stock-locations': ['Daftar rak di tiap gudang.', 'Shelves in each warehouse.'],
  '/purchasing': [
    'Pesan ke pemasok, terima barang, dan bayar tagihan.',
    'Order from suppliers, receive goods and pay bills.',
  ],
  '/master/products': ['Daftar barang, satuan, dan foto.', 'Goods, units and photos.'],
  '/master/customers': [
    'Data pelanggan, alamat, dan batas kredit.',
    'Customers, addresses and credit limits.',
  ],
  '/master/pricing': ['Harga jual tiap barang.', 'Selling prices.'],
  '/master/pricing/manual-limits': [
    'Batas potongan harga yang boleh diberikan.',
    'How much discount may be given.',
  ],
  '/approvals': ['Permintaan yang menunggu keputusan.', 'Requests waiting for a decision.'],
  '/reports/sales': ['Omzet, uang masuk, dan laba kotor.', 'Sales, money in and gross profit.'],
  '/reports': ['Unduh daftar stok ke Excel (CSV).', 'Download the stock list (CSV).'],
  '/admin/audit': ['Catatan siapa melakukan apa dan kapan.', 'Who did what and when.'],
  '/admin/access': ['Akun karyawan dan hak aksesnya.', 'Accounts and what they may do.'],
  '/admin/organization': ['Cabang, gudang, dan loket kasir.', 'Branches, warehouses and counters.'],
  '/admin/employees': ['Data karyawan, termasuk sopir.', 'Employees, drivers included.'],
  '/admin/reason-codes': [
    'Pilihan alasan untuk retur, koreksi stok, dan pembatalan.',
    'Reasons offered for returns, corrections and voids.',
  ],
  '/master/payment-methods': ['Tunai, transfer, QRIS.', 'Cash, transfer, QRIS.'],
  '/master/banks': ['Rekening toko untuk menerima transfer.', 'Store accounts for transfers.'],
  '/master/return-fees': [
    'Persen yang ditahan toko saat barang diretur.',
    'Percent the store keeps on a return.',
  ],
  '/master/delivery-zones': ['Ongkos kirim per wilayah.', 'Delivery fee per area.'],
  '/payments/configuration/cash-context': [
    'Metode bayar yang boleh dipakai di tiap loket.',
    'Which payment methods each counter accepts.',
  ],
  '/payments/configuration/receipt-numbering': [
    'Bentuk nomor untuk nota, faktur, dan surat jalan.',
    'How document numbers are built.',
  ],
  '/admin/sales-runtime': [
    'Menyalakan atau mematikan penjualan toko.',
    'Turn selling on or off for the store.',
  ],
  '/admin/import': [
    'Pindahkan data lama dari Excel ke aplikasi.',
    'Bring old data from a spreadsheet.',
  ],
  '/admin/migration': ['Impor barang contoh untuk uji coba.', 'Import sample goods for a trial.'],
  '/admin/publication/site': ['Isi dan tampilan situs toko.', 'Content of the store website.'],
  '/admin/publication/products': [
    'Barang yang tampil di katalog umum.',
    'Goods shown in the public catalogue.',
  ],
  '/admin/publication/branches': [
    'Cabang yang tampil di situs toko.',
    'Branches shown on the website.',
  ],
  '/select-context': [
    'Pilih cabang, gudang, dan loket tempat Anda bekerja.',
    'Choose the branch, warehouse and counter you work at.',
  ],
  '/security': ['Sesi masuk dan pengaman akun Anda.', 'Your sign-ins and account protection.'],
};
