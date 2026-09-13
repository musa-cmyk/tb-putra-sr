# Public Website Integration Addendum v1.0

## TB Putra SR Unified Retail & Distribution System

| Attribute | Value |
|---|---|
| Document ID | PWA-v1.0 |
| Status | **LOCKED AMENDMENT** |
| Effective date | 2026-09-12 |
| Applies to | Documentation baseline v0.1 |
| Product area | Public Website and Public Product Catalog |
| Change type | Additive scope correction and limited override |
| Primary visual references | Existing TB Putra SR public demo and supplied Putra SR logo |

---

## 1. Purpose

Dokumen ini menetapkan **website publik TB Putra SR sebagai bagian resmi v0.1**. Website publik memperkenalkan toko, membantu pelanggan menemukan produk, dan mengarahkan minat pembelian ke WhatsApp sebelum transaksi diteruskan melalui workflow Sales/POS yang sudah dikunci.

Dokumen ini dibuat karena baseline terbaru telah mengunci sistem operasional dari Toqoo dan RootScripts, tetapi belum membawa ruang lingkup public-facing dari demo TB Putra SR secara utuh. Addendum ini mengoreksi gap tersebut tanpa menulis ulang seluruh PRD, Workflow, Business Rules, Lock Database, Lock API, Wireframe, atau Acceptance Criteria.

## 2. Authority and Override Rules

| ID | Rule | Status |
|---|---|---|
| PWA-GOV-001 | Addendum ini wajib dibaca setelah `AI_CONTEXT.md` dan `INDEX.md`, sebelum `PRD_FINAL.md`. | LOCKED |
| PWA-GOV-002 | Untuk topik website publik, katalog publik, branding publik, dan konversi WhatsApp, addendum ini mengalahkan pernyataan lama yang bertentangan. | LOCKED |
| PWA-GOV-003 | Baris PRD `NG-08 Public catalog/e-commerce` dikoreksi: **public website dan public catalog termasuk v0.1; full e-commerce tetap di luar v0.1**. | LOCKED |
| PWA-GOV-004 | Security, tenant isolation, server authority, canonical master, ledger, immutability, audit, dan invariants lain pada baseline tidak boleh dilemahkan. | LOCKED |
| PWA-GOV-005 | Semua ketentuan lama yang tidak secara eksplisit diubah oleh addendum ini tetap authoritative. | LOCKED |
| PWA-GOV-006 | Demo publik menjadi baseline arah visual public-facing. Wireframe v0.1 tetap authoritative untuk aplikasi operasional internal. | LOCKED |

Jika terjadi konflik, gunakan urutan berikut:

1. Security, privacy, tenant isolation, ledger integrity, dan posted-data immutability.
2. Addendum ini untuk hal yang secara eksplisit menyangkut public website.
3. Dokumen locked paling spesifik untuk database, API, internal UI, workflow, atau acceptance yang tidak diubah di sini.
4. PRD Final untuk scope umum.

## 3. Unified Product Definition

Produk final menggabungkan tiga sumber, bukan hanya dua sistem operasional.

| Source | Capability adopted into the unified product |
|---|---|
| Toqoo | POS, transaksi, pembayaran, piutang, finance, daily cash, return, relation, product/SKU, dan master data |
| store.rootscript.net | Multi-cabang, gudang, receiving, transfer, delivery, mutasi, dan reporting operasional |
| Existing TB Putra SR demo | Website publik, branding, homepage, katalog dan discovery produk, informasi toko, lokasi/kontak, jam operasional, dan CTA WhatsApp |

Target experience:

`Public Website -> Public Catalog -> Product Detail -> WhatsApp Inquiry -> Store Confirmation -> Canonical Sales/POS Workflow`

Public website dan aplikasi internal menggunakan satu sumber data bisnis. **Dilarang membuat database produk publik yang berdiri sendiri.**

## 4. Scope v0.1

### 4.1 Included P0

| Requirement ID | Capability |
|---|---|
| PUB-FR-001 | Homepage publik dengan identitas Putra SR, hero, CTA katalog, CTA kontak/WhatsApp, dan informasi toko |
| PUB-FR-002 | Katalog produk publik |
| PUB-FR-003 | Halaman detail produk publik |
| PUB-FR-004 | Browse berdasarkan kategori |
| PUB-FR-005 | Search produk publik |
| PUB-FR-006 | Produk unggulan/populer/terbaru berdasarkan konfigurasi atau data canonical yang aman |
| PUB-FR-007 | Halaman Tentang Kami |
| PUB-FR-008 | Halaman lokasi, kontak, jam operasional, dan status buka/tutup |
| PUB-FR-009 | CTA WhatsApp dengan konteks produk |
| PUB-FR-010 | Responsive public website untuk desktop, tablet, dan smartphone |
| PUB-FR-011 | Branding Putra SR menggunakan logo dan arah visual demo |
| PUB-FR-012 | Konten dan publication state dapat dikelola melalui Master Data/Admin |

### 4.2 CONFIG

| Config ID | Configuration | Default behavior before business value is approved |
|---|---|---|
| PUB-CFG-01 | Public WhatsApp destination per company/branch | Tidak menampilkan CTA jika nomor belum valid |
| PUB-CFG-02 | Public price mode: `SHOW_PRICE`, `CONTACT_FOR_PRICE`, atau `HIDDEN` | `CONTACT_FOR_PRICE` |
| PUB-CFG-03 | Public price list and applicable branch scope | Tidak menerbitkan nominal tanpa price list aktif |
| PUB-CFG-04 | Availability thresholds for `AVAILABLE`, `LIMITED`, `OUT_OF_STOCK` | `CONTACT_STORE` jika policy belum lengkap |
| PUB-CFG-05 | Business hours and holiday override per branch | Status `CONTACT_STORE` bila jadwal tidak tersedia |
| PUB-CFG-06 | Featured/latest/popular selection policy | Manual featured; latest from canonical creation/effective date |
| PUB-CFG-07 | Promo/banner content and active period | Tidak ditampilkan bila tidak ada campaign aktif |
| PUB-CFG-08 | Public branch/location set | Hanya branch aktif dan explicitly published |
| PUB-CFG-09 | Public stock aggregation scope | Tidak mengungkap exact quantity |
| PUB-CFG-10 | Analytics/consent provider | Tidak aktif sampai privacy decision disetujui |

### 4.3 Explicit non-scope v0.1

Berikut tetap **OUT**:

- akun atau login pelanggan;
- cart;
- online checkout;
- payment checkout/payment gateway publik;
- marketplace multi-vendor;
- customer order portal;
- otomatisasi ongkir e-commerce;
- transaksi penjualan otomatis hanya karena pelanggan mengklik WhatsApp;
- reservasi stok otomatis dari public inquiry;
- publikasi exact stock, cost, margin, atau data internal sensitif.

Full e-commerce hanya dapat masuk melalui change request baru yang melengkapi Business Rules, Database, API, Wireframe, Acceptance Criteria, security, payment, dan fulfillment.

## 5. Public Information Architecture

| Route | Screen ID | Purpose | Minimum content |
|---|---|---|---|
| `/` | PUB-HOME | Memperkenalkan TB Putra SR dan jalur utama ke produk/kontak | Header, hero, open/closed status, category/product highlights, store value, CTA, footer |
| `/produk` | PUB-CATALOG | Discovery produk | Search, category filter, result state, product card, price/availability policy |
| `/produk/{slug}` | PUB-PRODUCT | Informasi produk dan conversion | Name, image, category/brand, description, variant/unit summary, price mode, availability, WhatsApp CTA |
| `/tentang` | PUB-ABOUT | Profil dan kepercayaan toko | Company story and value proposition from managed content |
| `/lokasi` | PUB-LOCATIONS | Membantu pelanggan menemukan cabang | Published branches, address, map link, phone/WhatsApp, hours, status |
| `/kontak` | PUB-CONTACT | Kontak langsung | Published contact channels and WhatsApp CTA |

Navigation label boleh disesuaikan untuk copywriting, tetapi route purpose dan capability tidak boleh hilang.

## 6. Customer Journey and Transaction Boundary

1. Pelanggan membuka public website tanpa login.
2. Pelanggan menelusuri atau mencari produk yang telah dipublikasikan.
3. Pelanggan membuka detail produk.
4. Pelanggan menekan CTA WhatsApp.
5. Sistem membuat pesan awal yang memuat nama produk dan URL produk; quantity dapat ditambahkan jika UI menyediakannya.
6. Pelanggan dan staf toko melakukan konfirmasi melalui WhatsApp.
7. Jika berlanjut menjadi transaksi, staf membuat atau melanjutkan transaksi melalui workflow Sales/POS canonical.

Boundary yang wajib dijaga:

- WhatsApp inquiry **bukan** sales order, invoice, payment, receivable, reservation, atau delivery order.
- Klik WhatsApp tidak mengurangi atau mereservasi stok.
- Public inquiry tidak otomatis membuat customer record.
- Nomor transaksi hanya dibuat melalui command Sales/POS yang sah.
- Price, stock, discount, tax, credit, delivery, dan approval final tetap diputuskan server/internal workflow.

## 7. Canonical Data and Publication Model

### 7.1 Source of truth

| Public information | Canonical source |
|---|---|
| Product identity | `products` |
| Sellable variants and units | `product_skus` and `sku_units` |
| Category and brand | `categories` and `brands` |
| Product image | `products.image_attachment_id -> attachments` |
| Selling price | Active `price_lists` and `price_list_items` selected by `PUB-CFG-03` |
| Availability | `stock_balances - active stock_reservations`, mapped through public policy |
| Branch identity and address | `branches` |
| Site content and policy | Versioned `company_settings` |

Public pages may use a cache or read model, tetapi cache/read model harus derived, refreshable, dan tidak menjadi source of truth kedua.

### 7.2 Additive database delta

Addendum ini mengizinkan perubahan additive berikut terhadap Lock Database v0.1. Migration harus forward-only, menggunakan common master fields yang berlaku, dan disertai update dokumentasi schema.

| Table | Additive field | Type | Rule |
|---|---|---|---|
| `products` | `public_enabled` | boolean NOT NULL DEFAULT false | Opt-in publication; false tidak boleh muncul di public API |
| `products` | `public_slug` | varchar(220) NULL | Wajib dan unique per company ketika published |
| `products` | `public_name` | varchar(200) NULL | Fallback ke canonical `name` |
| `products` | `public_description` | text NULL | Public-safe description |
| `products` | `seo_title` | varchar(160) NULL | Public metadata |
| `products` | `seo_description` | varchar(320) NULL | Public metadata |
| `products` | `public_sort_order` | integer NOT NULL DEFAULT 0 | Stable manual ordering |
| `product_skus` | `public_enabled` | boolean NOT NULL DEFAULT false | Hanya SKU active, sales-enabled, dan public-enabled yang boleh diekspos |
| `branches` | `public_enabled` | boolean NOT NULL DEFAULT false | Opt-in publication |
| `branches` | `public_whatsapp` | varchar(32) NULL | Normalized destination; tidak untuk generic export |
| `branches` | `public_map_url` | text NULL | Hanya URL scheme/domain yang diizinkan |
| `branches` | `business_hours_json` | jsonb NULL | Validated weekly schedule and holiday overrides |

Gunakan `company_settings` versioned untuk key berikut:

- `public_site.profile`
- `public_site.hero`
- `public_site.contact`
- `public_site.price_policy`
- `public_site.availability_policy`
- `public_site.featured_policy`
- `public_site.promotion`
- `public_site.analytics`

Publication constraints:

- product harus active dan `public_enabled = true`;
- minimal satu SKU harus active, `sales_enabled = true`, dan `public_enabled = true`;
- slug tidak boleh berubah diam-diam setelah dipublikasikan; perubahan wajib menyediakan redirect atau approved migration;
- unpublished/inactive product tidak boleh muncul pada list, search, detail, sitemap, atau cache;
- published branch harus active;
- perubahan public content tetap memiliki actor, timestamp, version, dan audit sesuai baseline.

## 8. Public Data Exposure

### 8.1 Allowed

- public slug;
- public product name and description;
- public category and brand;
- approved public image;
- public-safe variant/unit label;
- price presentation yang dihasilkan oleh active price policy;
- availability label;
- published branch name, address, phone/WhatsApp, map URL, dan hours;
- company profile, hero, contact, promo, dan SEO metadata yang telah dipublikasikan.

### 8.2 Forbidden

- purchase cost, margin, minimum price, supplier identity, atau commercial approval data;
- exact warehouse stock, reserved quantity, in-transit quantity, quarantine, damaged stock, atau stock location;
- customer, receivable, credit limit, deposit, payment, atau transaction data;
- internal UUID bila tidak diperlukan oleh public contract;
- employee, role, permission, approval, audit, idempotency, outbox, atau integration detail;
- secret, token, private attachment, private notes, atau internal error detail.

Public availability hanya boleh menggunakan:

- `AVAILABLE`
- `LIMITED`
- `OUT_OF_STOCK`
- `CONTACT_STORE`

Exact quantity tidak ditampilkan secara default.

## 9. Public API Delta

Semua endpoint menggunakan HTTPS, JSON UTF-8, response/error envelope, correlation ID, dan observability contract dari Lock API. Endpoint bersifat public read-only dan tidak membutuhkan customer login.

| API ID | Method and path | Purpose |
|---|---|---|
| PUB-API-001 | `GET /api/v1/public/site` | Site identity, navigation, hero, contact, policy-safe config, and active promotion |
| PUB-API-002 | `GET /api/v1/public/products` | Cursor-paginated list/search/filter of published products |
| PUB-API-003 | `GET /api/v1/public/products/{slug}` | Published product detail and public-safe variants |
| PUB-API-004 | `GET /api/v1/public/categories` | Categories that contain at least one published product |
| PUB-API-005 | `GET /api/v1/public/branches` | Published branch/contact/location/hours information |

### 9.1 Request rules

- Tenant/company context berasal dari trusted hostname/site mapping, bukan `company_id` yang dikirim client.
- Product list mendukung `q`, `category`, `branch`, `sort`, dan cursor pagination.
- Nilai filter divalidasi; unsupported filter menghasilkan safe `VALIDATION_ERROR`.
- Detail menggunakan published slug; unpublished/unknown slug menghasilkan public-safe `NOT_FOUND`.
- Public endpoints tidak menerima mutation, idempotency key, approval, atau state-transition command.

### 9.2 Minimum response contract

`PUB-API-001`:

- site name, tagline, logo URL, hero content;
- navigation;
- open/closed/contact-store status;
- published contact and CTA destinations;
- active promotion if configured.

`PUB-API-002` and `PUB-API-003`:

- slug, public name, category, brand, public image, public description/summary;
- public-safe variants and units where applicable;
- `price.mode`, `price.currency`, and `price.amount` only when mode is `SHOW_PRICE`;
- availability enum, never exact internal quantity;
- applicable published branch summary;
- WhatsApp inquiry context, not an order identifier.

`PUB-API-004` and `PUB-API-005`:

- published category or branch data only;
- branch response may include approved address, map link, phone/WhatsApp, hours, and derived open/closed status.

### 9.3 Security and caching

- Apply rate limiting, bot/abuse protection, input limits, and safe error redaction.
- Public attachment URL hanya untuk attachment berklasifikasi public.
- Cache key wajib memasukkan tenant/site, locale, resource, filter, dan relevant publication version.
- Publish/unpublish, price-policy, availability-policy, branch-hours, atau content change wajib menginvalidasi cache terkait.
- Cache tidak boleh menghidupkan kembali resource yang telah unpublished.

OpenAPI 3.1 wajib ditambah dengan kelima endpoint dan schema public sebelum implementasi dinyatakan selesai.

## 10. Master Data/Admin Delta

Authorized Admin harus dapat:

- mengatur identitas dan konten site;
- memilih logo/hero assets yang public-safe;
- publish/unpublish product dan SKU;
- mengelola public slug, name, description, SEO metadata, dan sort order;
- memilih price mode dan public price list;
- menentukan availability policy tanpa membuka exact stock;
- publish/unpublish branch;
- mengelola public contact, WhatsApp, address, map URL, hours, dan holiday override;
- mengelola featured products dan promo/banner;
- melihat preview sebelum publish.

Server wajib memvalidasi permission, company scope, version conflict, link safety, attachment classification, dan audit. Critical bulk publication atau price-policy change mengikuti maker-checker bila policy perusahaan mensyaratkannya.

## 11. WhatsApp Contract

CTA WhatsApp wajib:

- memakai nomor dari `PUB-CFG-01`, bukan nomor hard-coded;
- memakai URL/provider format yang aman dan encoded;
- membawa minimal nama produk dan canonical public product URL;
- membawa quantity hanya bila pelanggan mengisinya;
- tidak membawa cost, internal stock, internal ID, atau data pelanggan lain;
- tetap berfungsi pada mobile dan desktop melalui compatible fallback;
- tidak mencatat inquiry sebagai transaksi.

Contoh intent, bukan copy final:

> Halo TB Putra SR, saya ingin menanyakan [Nama Produk] dari [URL Produk]. Jumlah yang dibutuhkan: [opsional].

## 12. Visual Reference Assets

### 12.1 Public demo

[Public demo homepage reference](<../assets/public-web/demo-homepage-public.png>)

![Public demo homepage TB Putra SR](<../assets/public-web/demo-homepage-public.png>)

Baseline visual yang dipertahankan:

- dark navy/near-black public theme;
- red Putra SR accent;
- high-contrast, hero-led homepage;
- strong headline typography;
- header navigation ke Beranda, Katalog Produk, Tentang Kami, dan Lokasi/Kontak;
- visible open/closed indicator;
- clear product and consultation/contact CTA;
- professional, modern, and trustworthy material-store identity.

### 12.2 Supplied logo

[Putra SR logo reference](<../assets/public-web/logo-putra-sr.png>)

![Putra SR logo](<../assets/public-web/logo-putra-sr.png>)

Rules:

- Logo ini adalah reference asset resmi paket sampai ada approved replacement.
- Jangan menggambar ulang, mengubah proporsi, memotong core mark, atau mengganti warna utama tanpa approval.
- Responsive variants boleh dibuat dari asset yang sama selama identitas tetap terbaca dan aspect ratio tidak terdistorsi.
- Demo adalah baseline arah visual, bukan alasan untuk menyalin data dummy, membuat ulang backend lama, atau melemahkan accessibility.
- Untuk public UI, addendum dan acceptance di bawah mengalahkan detail demo yang tidak accessible, tidak responsive, atau tidak aman.

## 13. Accessibility, SEO, and Responsive Baseline

- Semantic landmarks, heading hierarchy, keyboard navigation, visible focus, label, alt text, dan status announcement wajib.
- Status buka/tutup dan availability tidak boleh disampaikan hanya melalui warna.
- Public pages harus dapat digunakan pada viewport 360 px, tablet, dan desktop tanpa horizontal overflow untuk konten utama.
- Product image memiliki meaningful alt text atau empty alt untuk dekorasi.
- Public route menyediakan unique title/description, canonical URL, dan crawl policy yang sesuai publication state.
- Unpublished resources tidak masuk sitemap atau search index.
- Business identity/location structured metadata dapat ditambahkan bila datanya approved dan tervalidasi.
- UI default Bahasa Indonesia; copy harus berasal dari managed content/translation strategy, bukan tersebar sebagai duplicate hard-coded data.

## 14. Acceptance Criteria Delta

| ID | Given / When / Then |
|---|---|
| PUB-AC-001 | Given site active, when anonymous visitor opens `/`, then homepage loads without login and shows approved Putra SR identity, navigation, primary CTA, and contact path. |
| PUB-AC-002 | Given mixed product states, when catalog is requested, then only active, product-public-enabled items with at least one active sales/public SKU are returned. |
| PUB-AC-003 | Given an unpublished or unknown slug, when detail is requested, then API/UI returns safe not-found and no cached/internal data. |
| PUB-AC-004 | Given a published product, when public API is inspected, then forbidden cost, margin, minimum price, supplier, exact stock, reserved, audit, and internal note fields are absent. |
| PUB-AC-005 | Given canonical product content is changed and approved, when publication/cache processing completes, then catalog reflects the canonical change without duplicate product master. |
| PUB-AC-006 | Given `SHOW_PRICE`, when price list is active, then only the policy-selected selling price is shown; minimum price and margin remain hidden. |
| PUB-AC-007 | Given `CONTACT_FOR_PRICE` or `HIDDEN`, when product renders, then no numeric amount leaks through UI, API, metadata, or structured data. |
| PUB-AC-008 | Given public availability, when stock changes, then only the configured enum is exposed and exact quantity remains hidden. |
| PUB-AC-009 | Given a product detail, when visitor activates WhatsApp CTA, then the message contains product name and public URL, uses configured destination, and creates no sale/reservation/customer record. |
| PUB-AC-010 | Given branch hours and timezone, when current time is evaluated, then open/closed status follows configured schedule and holiday override. |
| PUB-AC-011 | Given branch/contact changes by an authorized admin, when published, then public pages reflect the new version and audit identifies actor/time/version. |
| PUB-AC-012 | Given request tries to supply another `company_id`, when public endpoint is called, then trusted hostname mapping remains authoritative and cross-tenant data is not returned. |
| PUB-AC-013 | Given publish/unpublish or policy change, when public cache is read, then stale hidden content is not served. |
| PUB-AC-014 | Given public pages at 360 px, tablet, and desktop viewports, when tested, then primary content and CTA remain usable without main-content horizontal overflow. |
| PUB-AC-015 | Given keyboard/screen-reader use, when navigation, search, filters, product cards, status, and CTA are used, then focus, labels, hierarchy, and announcements are accessible. |
| PUB-AC-016 | Given a published page, when metadata and sitemap are inspected, then canonical URL and approved metadata are present; unpublished resources are absent. |

Setiap test memakai stable ID `PUB-AC-xxx` dalam nama test, traceability report, atau release evidence.

## 15. Implementation Handoff

Sebelum coding public website, agent wajib:

1. Membaca `AI_CONTEXT.md -> INDEX.md -> PUBLIC_WEB_ADDENDUM_v1.0.md -> PRD_FINAL.md`.
2. Menyatakan bahwa public website/catalog termasuk v0.1 dan full e-commerce tidak termasuk.
3. Memetakan existing code/demo sebelum redesign.
4. Menambahkan additive migration, OpenAPI public schemas, public read service, cache invalidation, Master/Admin controls, public UI, dan tests sebagai satu atau beberapa vertical slices yang traceable.
5. Menjaga public-to-internal boundary: inquiry tidak menjadi transaksi sampai staf menggunakan workflow Sales/POS yang sah.
6. Menggunakan reference assets di section 12; jangan menggunakan screenshot sebagai production asset.
7. Melaporkan `PUB-FR`, `PUB-API`, `PUB-CFG`, dan `PUB-AC` yang dipenuhi.

Recommended slice order:

1. Publication data delta and admin controls.
2. Public read API and OpenAPI.
3. Homepage, site identity, locations/contact.
4. Catalog, search/filter, and product detail.
5. WhatsApp conversion.
6. Accessibility, SEO, cache/security, and acceptance evidence.

## 16. Final Decision Summary

| Decision | Status |
|---|---|
| Public website is part of v0.1 | LOCKED |
| Public product catalog is part of v0.1 | LOCKED |
| Public and internal product data share one canonical source | LOCKED |
| WhatsApp is inquiry/confirmation channel, not automatic checkout | LOCKED |
| Customer login, cart, checkout, public payment, and marketplace are excluded | LOCKED |
| Existing demo and supplied logo are public visual references | LOCKED |
| Price visibility, availability thresholds, hours, promotions, and analytics provider | CONFIG |
| Internal operational contracts remain unchanged except additive public deltas stated here | LOCKED |

---

_End of Public Website Integration Addendum v1.0._
