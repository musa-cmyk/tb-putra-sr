# TB Putra SR — UI/UX Design Specification (`desain.md`)

**Project:** TB Putra Sumber Rejeki — Unified Retail & Distribution System  
**Document purpose:** Source of truth for UI/UX design generation in Google Stitch and later frontend implementation  
**Status:** Design specification v1.0 — visual/interaction direction only  
**Scope:** Operations Web first. Public Web remains intentionally fail-closed until public catalog is authorized.  
**Important:** This document must not override locked business rules, security rules, API contracts, workflow rules, or database semantics.

---

## 1. How to Use This File

This file is intended to be given to Google Stitch as the primary UI/UX design brief.

Google Stitch should use this document to generate:

- coherent screen designs;
- consistent layout and component behavior;
- a reusable design system;
- desktop-first internal operations screens with responsive tablet/mobile support;
- visual prototypes that preserve the existing application workflows.

Google Stitch must **not**:

- invent new business rules;
- change approval behavior;
- change inventory semantics;
- bypass RBAC, tenant/context selection, or maker-checker rules;
- invent public ecommerce checkout;
- expose stock, cost, margin, or internal data on the public web;
- add a public catalog implementation while that slice is still unauthorized;
- replace operational workflows with simplified marketing-style flows.

The implementation team may later translate the approved design into the existing frontend stack.

---

# 2. Product Context

TB Putra SR is a professional retail, warehouse, inventory, sales, purchasing, and distribution management system for a building-materials business.

The system is not a simple dashboard.

It is an operational system that will eventually support:

- authentication and secure access;
- company / branch / warehouse / counter context;
- user access management;
- approval workflows;
- product, SKU, barcode, category, brand, and UOM master data;
- inventory stock visibility;
- stock ledger;
- stock adjustment;
- stock opname;
- warehouse transfer;
- purchasing;
- pricing;
- sales / POS;
- cash operations;
- reports;
- migration / opening balances;
- future customer-facing public catalog.

Current locked implementation already includes strong foundations for:

- authentication;
- MFA/session security;
- RBAC with DENY-wins semantics;
- approval engine;
- audit trail;
- idempotency;
- concurrency control;
- Product / SKU / UOM / barcode;
- Inventory / ledger / adjustment / opname / transfer.

The visual design must therefore feel like a serious operational ERP/POS system rather than a generic startup dashboard.

---

# 3. Primary Design Goal

Create an interface that feels:

**modern, professional, trustworthy, fast, operational, premium, and appropriate for a building-materials retail/distribution business.**

The system should look modern without becoming overly futuristic.

Avoid:

- neon cyberpunk aesthetics;
- excessive gradients;
- glassmorphism everywhere;
- decorative animations that slow operators down;
- large empty hero areas inside operational screens;
- excessive rounded cards;
- marketing-page visual patterns inside data-heavy workflows.

Preferred visual character:

> **Modern Retail ERP + Professional Distribution System + Premium Construction-Supply Identity**

The interface should communicate:

- stability;
- accuracy;
- inventory control;
- operational confidence;
- strong hierarchy;
- easy scanning;
- clear action priority.

---

# 4. Design Principles

## 4.1 Operational clarity first

Users may use this system for hours.

Prioritize:

- readability;
- information density;
- predictable navigation;
- fast scanning;
- obvious primary actions;
- safe destructive actions;
- clear statuses.

## 4.2 Premium, not decorative

Premium should come from:

- typography;
- spacing;
- proportion;
- contrast;
- component consistency;
- subtle depth;
- strong alignment.

Not from unnecessary visual effects.

## 4.3 Dense where useful

Tables, stock, ledger, transfer, and product screens should support dense operational information while still being easy to read.

## 4.4 Progressive complexity

Simple screens should remain simple.

Complex screens may expose advanced controls progressively:

- filters;
- expandable details;
- drawers;
- secondary actions;
- advanced search.

## 4.5 Context must always be visible

When relevant, the UI should clearly communicate:

- active company;
- active branch;
- warehouse / operational context;
- current user;
- current permission-sensitive environment.

## 4.6 Security-aware UX

Never visually imply that an action is available when the backend does not authorize it.

The UI may hide or disable actions based on authorized capabilities, but backend authorization remains authoritative.

## 4.7 Indonesian-first copy

Primary UI language: **Bahasa Indonesia**.

Use concise professional Indonesian.

Avoid overly technical English in primary labels unless the term is standard and clearer.

---

# 5. Visual Direction

## 5.1 Main palette

Recommended base palette:

### Brand / Primary
- Deep Forest: `#103F2C`
- Forest: `#176B49`
- Emerald Action: `#1F8A5B`
- Emerald Hover: `#176E49`

### Background
- App Background: `#F5F7F5`
- Surface: `#FFFFFF`
- Surface Secondary: `#F0F3F1`
- Dark Navigation: `#102A22`

### Text
- Primary Text: `#17201C`
- Secondary Text: `#5F6B65`
- Muted Text: `#87918C`
- Inverse Text: `#F7FAF8`

### Borders
- Default Border: `#DCE3DF`
- Strong Border: `#C5D0CA`

### Semantic
- Success: `#168556`
- Warning: `#B7791F`
- Error / Destructive: `#C43D3D`
- Info: `#3567B7`

Colors may be refined during visual exploration, but the system should preserve this overall character: **deep green + neutral gray + warm white + restrained semantic accents.**

Do not flood full screens with saturated green.

---

# 6. Typography

Use a clean modern sans-serif.

Preferred characteristics:

- high readability;
- excellent numeric readability;
- good Indonesian/Latin support;
- professional rather than playful.

Suggested options:

- Inter;
- Geist Sans;
- Plus Jakarta Sans.

Recommended hierarchy:

- Display / Page title: 28–32 px, semibold/bold
- Section title: 20–24 px, semibold
- Card title: 16–18 px, semibold
- Body: 14–16 px
- Table: 13–14 px
- Caption / Metadata: 12–13 px

Numbers such as stock, totals, amounts, and quantities must remain easy to compare vertically.

Use tabular numerals where appropriate.

---

# 7. Spacing, Radius, and Depth

Use an 8px-oriented spacing system.

Typical spacing:

- 4 px: micro gap
- 8 px: compact internal gap
- 12 px: field / small component spacing
- 16 px: standard component spacing
- 24 px: card / section spacing
- 32 px: major content spacing
- 40–48 px: page-level separation

Corner radius:

- Input: 8–10 px
- Buttons: 8–10 px
- Cards: 12–14 px
- Dialogs: 14–16 px

Avoid extreme pill-shaped controls unless semantically appropriate.

Shadows:

- very subtle;
- mainly for overlays, floating menus, dialogs, or selected elevated surfaces;
- operational cards should often rely on border + background instead of heavy shadow.

---

# 8. Application Shell

The application shell should become the visual backbone of the Operations Web.

## 8.1 Desktop layout

Recommended structure:

```text
┌───────────────────────────────────────────────────────────────┐
│ Topbar: Search | Context | Notifications | User | Settings    │
├───────────────┬───────────────────────────────────────────────┤
│ Sidebar       │                                               │
│               │ Main Content Area                             │
│ Dashboard     │                                               │
│ Penjualan     │ Page Header                                   │
│ Pembelian     │ Filters / Summary                             │
│ Inventory     │ Tables / Forms / Cards                        │
│ Produk        │                                               │
│ Approval      │                                               │
│ Laporan       │                                               │
│ Admin         │                                               │
│               │                                               │
└───────────────┴───────────────────────────────────────────────┘
```

Recommended dimensions:

- sidebar expanded: ~240–260 px;
- sidebar collapsed: ~72–80 px;
- topbar: ~64 px;
- content max width may remain fluid for table-heavy screens.

## 8.2 Sidebar

Sidebar should:

- use deep dark forest / graphite background;
- support groups;
- support collapsed state;
- clearly show active navigation;
- use simple icons;
- avoid oversized navigation items.

Suggested navigation groups:

### Utama
- Dashboard

### Operasional
- Penjualan
- Pembelian
- Inventory
- Transfer
- Opname

### Master Data
- Produk
- SKU / UOM
- Kategori
- Brand
- Referensi

### Kontrol
- Approval
- Audit

### Administrasi
- Pengguna & Akses
- Konteks Operasional
- Pengaturan

Only show modules appropriate to currently authorized capabilities.

Do not treat this navigation list as a new business-rule specification.

## 8.3 Topbar

Recommended contents:

- sidebar toggle;
- current company / branch context;
- optional global search;
- notification icon;
- user avatar / name;
- profile menu;
- settings shortcut if authorized.

Keep it compact.

---

# 9. Responsive Behavior

## Desktop

Primary operational mode.

Tables may use:

- sticky headers;
- horizontal scroll where necessary;
- pinned identity columns;
- column visibility controls.

## Tablet

Sidebar may collapse.

Filters may move into an expandable panel.

## Mobile

Internal mobile layout should prioritize:

- view;
- approval;
- quick operational actions;
- simple forms;
- status checking.

Large ERP tables should transform carefully rather than simply shrink.

Possible mobile transformation:

- stacked record cards;
- key-value rows;
- bottom sheet filters;
- sticky primary actions.

Do not try to force all desktop table columns into a narrow mobile viewport.

---

# 10. Core Component System

Google Stitch should create a coherent reusable component library.

Required components:

## Navigation
- sidebar;
- topbar;
- breadcrumbs;
- context switcher;
- tabs.

## Actions
- primary button;
- secondary button;
- outline button;
- ghost button;
- destructive button;
- icon button;
- split/dropdown action where appropriate.

## Forms
- text input;
- password input;
- number input;
- currency input;
- select;
- searchable combobox;
- date picker;
- date-time picker;
- textarea;
- checkbox;
- radio;
- toggle;
- barcode field;
- quantity + UOM field;
- form help / validation.

## Data
- table;
- compact table;
- status badge;
- KPI card;
- metric;
- empty state;
- timeline;
- audit event;
- key-value detail;
- pagination;
- filter chips.

## Overlay
- modal;
- confirmation dialog;
- side drawer;
- popover;
- dropdown;
- toast.

## Feedback
- skeleton;
- loading indicator;
- success state;
- warning banner;
- error banner;
- permission denied;
- stale/conflict warning;
- unavailable warning if ever needed.

---

# 11. Status Language

Use consistent status treatment.

Suggested semantic behavior:

- neutral / draft → gray
- active / completed / success → green
- pending / awaiting approval → amber
- warning / discrepancy → orange
- failed / rejected / cancelled / destructive → red
- informational / in transit → blue

Never rely on color alone.

Every status badge must include text.

---

# 12. Global UX States

Every major page should define:

## Loading
Use skeletons for initial page loads.

Avoid blocking full-screen spinners except for unavoidable transitions.

## Empty state
Explain:

- what is empty;
- why it matters;
- what authorized action the user may take next.

## Error
Provide:

- concise explanation;
- retry when appropriate;
- safe fallback;
- no stack traces.

## Forbidden
Use a dedicated state such as:

**Anda tidak memiliki akses ke halaman ini.**

Do not disguise permission denial as a missing record.

## Conflict / stale data
When an optimistic-concurrency conflict occurs, communicate clearly:

**Data telah berubah sejak halaman ini dibuka. Muat ulang data sebelum melanjutkan.**

Do not silently overwrite.

---

# 13. Existing / Authorized Operations Screens

The following screens should be designed first because they correspond to already-existing or already-locked system areas.

---

# 14. Screen: Login

## Goal

Secure, polished, professional entrance to the Operations Web.

## Current visual issue

The existing screen is functional but visually generic and uses a large empty green panel.

## New direction

Use a balanced split layout on large screens.

### Left area

Brand / system identity.

Possible content:

**TB Putra Sumber Rejeki**  
**Sistem Operasional Terpadu**

Short statement:

> Kelola produk, persediaan, gudang, transaksi, dan distribusi dalam satu sistem operasional.

Use subtle geometric/architectural decoration inspired by:

- shelving;
- inventory grids;
- stacked building materials;
- warehouse geometry.

Do not use literal generic tech artwork.

### Right area

Login card containing:

- language selector;
- username;
- password;
- show password;
- primary “Masuk” button;
- security/support note where relevant.

Avoid marketing clutter.

## Desktop
Split layout.

## Mobile
Single centered login card with compact brand header.

## States

- idle;
- submitting;
- invalid credential;
- locked/disabled user;
- MFA continuation if required;
- system unavailable.

---

# 15. Screen: Context Selection

Purpose:

Allow an authenticated user to select the operational company / branch / warehouse / counter context allowed by the backend.

Design as an operational context picker, not as onboarding.

Recommended:

- page title: **Pilih Konteks Operasional**
- cards or compact rows;
- company;
- branch;
- warehouse/counter where relevant;
- recently used context;
- clearly disabled unavailable context.

The currently selected context should later be visible in the topbar.

---

# 16. Screen: Dashboard

The dashboard should feel operational, not decorative.

Recommended structure:

## Header
- greeting / operator identity;
- active context;
- date;
- relevant quick actions.

## KPI row
Examples where backed by real data:

- total SKU aktif;
- stok tersedia;
- transfer berjalan;
- adjustment menunggu approval;
- opname aktif;
- pending approval.

Do not invent metrics unsupported by the backend.

## Main content
Possible cards:

- inventory health summary;
- pending approvals;
- active transfers;
- recent stock movement;
- exceptions/discrepancies;
- recent audit activities;
- quick actions.

Charts should only be used when they improve decisions.

Avoid “dashboard chart wallpaper.”

---

# 17. Screen: User & Access Management

Purpose:

Manage users, roles/capabilities, scope, activation, and security-sensitive access.

Recommended layout:

## Main
User table:

- user;
- status;
- role / capability summary;
- branch/company scope summary;
- MFA/session indicators if relevant;
- last activity if supported.

## Detail drawer

- identity;
- status;
- scope;
- permissions;
- security actions;
- audit history.

Destructive/security-sensitive changes require strong confirmation.

Do not simplify DENY-wins or backend authorization into unsafe frontend-only assumptions.

---

# 18. Screen: Audit Log

Audit is an investigative screen.

Design should support:

- date/time filtering;
- actor;
- action;
- resource type;
- resource ID;
- scope/context;
- result;
- correlation/idempotency identifiers where appropriate.

Recommended:

- dense table;
- expandable event detail drawer;
- before/after values where safely available;
- strong filtering;
- export only if/when authorized.

Visual style should emphasize evidence and traceability.

---

# 19. Screen: Approval Inbox

Purpose:

Allow authorized users to review approval proposals.

Recommended structure:

## Header
- **Approval**
- status tabs such as Menunggu, Diproses, Disetujui, Ditolak, and Kedaluwarsa where relevant.

## List/table
Columns may include:

- request type;
- subject;
- requester;
- requested at;
- current step;
- SLA / due state;
- status.

## Detail drawer/page
Show:

- immutable proposal summary;
- policy snapshot;
- steps;
- approvals collected;
- scope;
- supporting data;
- audit timeline.

Primary actions:

- Setujui;
- Tolak.

Self-approval restrictions must remain enforced by backend and reflected in UI.

---

# 20. Screen: Reference Master

For category, brand, unit, and similar reference entities.

Use consistent CRUD patterns:

- search;
- filters;
- add;
- edit;
- active/inactive status;
- detail drawer;
- pagination.

Keep these pages compact.

---

# 21. Screen: Product Master

This is a major screen.

## List

Columns / data may include:

- product name;
- SKU;
- category;
- brand;
- base unit;
- barcode summary;
- status.

Recommended features:

- search by product / SKU / barcode;
- category filter;
- brand filter;
- status filter;
- dense table;
- column visibility.

## Product detail

Tabs:

- Ringkasan
- SKU
- UOM / Konversi
- Barcode
- Riwayat / Audit

## Product creation/edit

Use sections rather than an extremely long flat form.

Important:

- base unit identity must be visually clear;
- revision/effective-date behavior for UOM conversion must not be flattened into unsafe direct editing;
- permanent barcode semantics should be reflected in warning/help copy.

---

# 22. Screen: Inventory Stock

Purpose:

Fast visibility of current inventory.

Recommended top section:

- search;
- branch/warehouse/location filter where allowed;
- SKU/product filter;
- availability state;
- low/zero stock filters if supported.

Table:

- product;
- SKU;
- warehouse/location;
- on hand;
- reserved;
- available;
- UOM;
- last movement.

Quantity numbers should align right.

Negative or exceptional stock should be visually obvious.

If negative-stock policy blocks action, show an explicit explanation.

---

# 23. Screen: Stock Ledger

The ledger is an evidence/history screen.

Recommended:

- dense transaction table;
- sticky filters;
- date range;
- SKU;
- location;
- movement type;
- reference type;
- reference ID.

Columns may include:

- timestamp;
- SKU;
- location;
- direction;
- quantity;
- running/reference information;
- actor/system source.

Detail drawer should show canonical source document and audit references.

Do not visually imply editable ledger entries.

Ledger records are historical evidence.

---

# 24. Screen: Stock Adjustment

Recommended list:

- adjustment number;
- warehouse/location;
- reason;
- created by;
- approval status;
- posting status;
- created time.

Creation workflow:

1. Choose context/location.
2. Add one or more SKU lines.
3. Enter adjustment quantity.
4. Reason / evidence.
5. Review summary.
6. Submit for appropriate approval/posting behavior.

Use a clear summary before final submission.

Large quantity changes should visually stand out.

---

# 25. Screen: Stock Opname

Opname is a controlled operational workflow.

Recommended phases:

- Draft / Created
- Counting
- Review
- Approval if required
- Reconciliation / Posted
- Completed

Page should prominently show current phase.

Counting interface should prioritize speed:

- SKU;
- expected/system quantity where business rule permits visibility;
- counted quantity;
- variance;
- notes.

Use mobile-friendly counting patterns.

Do not alter locked opname semantics.

---

# 26. Screen: Warehouse Transfer

This is one of the most important operational screens.

## Transfer list

Columns:

- transfer number;
- source;
- destination;
- status;
- requested by;
- dispatched quantity summary;
- received quantity summary;
- discrepancy indicator;
- updated time.

Statuses must clearly differentiate:

- requested / approval;
- approved;
- picking;
- shipped;
- in transit;
- partial received;
- received;
- completed;
- cancelled where allowed.

## Transfer detail

### Header
- transfer ID;
- status;
- source;
- destination;
- timeline.

### Item lines
Show exact quantities with clear stages:

- requested;
- reserved;
- dispatched;
- received;
- discrepancy.

### Timeline
Visualize:

Request → Approval → Picking → Dispatch → Transit → Receiving → Reconciliation → Complete

### Discrepancies
A dedicated panel should show:

- short receipt;
- over receipt;
- damaged;
- rejected;
- wrong item;
- other.

Unresolved discrepancies should produce a prominent warning and block-completion explanation.

## Important UX rule

Do not create UI that suggests receiving is allowed before the transfer reaches the valid status.

Do not expose ordinary cancel after dispatch when locked semantics prohibit it.

---

# 27. Future Module Placeholder: Purchasing

Design direction only. Do not treat as implemented behavior.

Future screens likely need:

- supplier master;
- purchase order;
- receiving;
- purchase return;
- payable summary.

Use the same operational shell and table/form patterns.

Detailed workflow must follow the future locked Purchasing specification.

---

# 28. Future Module Placeholder: Pricing

Potential screen direction:

- price lists;
- effective price;
- branch/context;
- change history;
- approval where required.

Do not invent pricing formulas or margin rules.

---

# 29. Future Module Placeholder: Sales / POS

POS should be designed separately from normal ERP tables.

Future visual direction:

- very fast product search;
- barcode-ready;
- cart/order panel;
- quantity/UOM;
- customer;
- discounts only where authorized;
- totals;
- payment;
- receipt;
- keyboard-centric workflow.

POS must optimize speed and error prevention.

Do not implement public ecommerce checkout from this design.

---

# 30. Future Module Placeholder: Cash

Potential areas:

- opening cash session;
- cashier/session status;
- cash movements;
- closing;
- discrepancy;
- daily reconciliation.

Actual rules must come from the future locked cash specification.

---

# 31. Future Module Placeholder: Reports

Reports should favor useful operational reporting over decorative charts.

Potential patterns:

- date range;
- branch/context;
- filter presets;
- summary cards;
- detailed table;
- printable/exportable report where authorized.

---

# 32. Public Web Boundary

The public web is currently intentionally fail-closed.

Google Stitch may define only a **future visual direction**, not a production screen set.

Do not implement:

- customer account;
- shopping cart;
- checkout;
- online payment;
- marketplace;
- public stock quantities;
- public cost/margin.

Future intended public flow:

```text
Catalog
→ Product Detail
→ WhatsApp Inquiry
→ Store Confirmation
→ Canonical Internal Sales/POS
```

The future public visual identity may be more marketing-oriented than Operations Web.

However, **Operations Web design is the current priority.**

---

# 33. Tables

Tables are central to this product.

Requirements:

- clear header contrast;
- sortable columns where backed by real behavior;
- filterable data;
- pagination;
- selected row state;
- hover state;
- sticky header on long lists;
- right-aligned numeric columns;
- consistent date/time format;
- status badge;
- overflow action menu;
- column visibility for complex screens where useful.

Avoid excessive vertical whitespace.

Suggested row height:

- compact: ~40–44 px;
- comfortable: ~48–52 px.

---

# 34. Forms

Forms should:

- group related fields;
- mark required fields;
- show validation next to the field;
- preserve typed values after validation errors;
- show dangerous consequences before irreversible actions;
- prevent duplicate submission;
- distinguish save draft / submit / approve where workflows require it.

Use a sticky footer action bar for long forms where useful.

---

# 35. Confirmation Patterns

Use stronger confirmation for:

- destructive actions;
- security-sensitive access changes;
- approval/rejection;
- posting irreversible inventory transactions;
- actions with major stock implications.

Confirmation dialog should state:

1. what will happen;
2. what object is affected;
3. whether the action is reversible;
4. the final action button.

Avoid generic “Apakah Anda yakin?” when more precise operational copy can be used.

---

# 36. Notifications and Feedback

Use:

- toast for lightweight success;
- inline banners for operational warnings;
- modal only for actions requiring focused confirmation;
- notification center only for meaningful events.

Do not over-notify.

---

# 37. Accessibility

Target professional accessibility standards.

Requirements:

- keyboard navigation;
- visible focus states;
- semantic headings;
- labels for all form fields;
- sufficient color contrast;
- status not represented by color alone;
- minimum comfortable touch targets;
- screen-reader-friendly icon buttons;
- sensible tab order;
- accessible dialogs/drawers.

---

# 38. Localization

Primary language: Indonesian.

Dates:

- use familiar Indonesian display formats;
- keep backend canonical timestamp handling untouched.

Numbers:

- use Indonesian-friendly display formatting;
- preserve exact values internally.

Currency:

- display Rupiah with consistent formatting where future finance/sales modules require it.

---

# 39. Motion

Motion should be restrained.

Allowed examples:

- sidebar collapse;
- drawer opening;
- modal transitions;
- subtle button feedback;
- tab/selection movement;
- skeleton transition.

Avoid:

- long page animations;
- bouncing UI;
- excessive parallax;
- animation that slows data entry.

Recommended transition duration: ~120–220 ms.

---

# 40. Dark Mode

Dark mode is optional and may be deferred.

Do not let dark mode delay the primary light-mode operational design.

The dark sidebar can remain part of the default visual identity even when main content uses light surfaces.

---

# 41. Role-Aware UX

Do not hardcode visual behavior to one assumed role taxonomy.

Use capability-aware UI.

Examples:

- if user cannot create adjustment, hide/disable create action appropriately;
- if user cannot approve, approval actions should not be presented as actionable;
- if user lacks admin scope, administrative areas should not appear.

Backend remains authoritative.

---

# 42. Design Deliverables Expected from Google Stitch

Google Stitch should ideally produce:

## Design System
- color tokens;
- typography;
- spacing;
- buttons;
- inputs;
- badges;
- cards;
- tables;
- dialogs;
- navigation;
- responsive behavior.

## Core Screens
At minimum:

1. Login
2. Context Selection
3. Dashboard
4. User & Access Management
5. Audit Log
6. Approval Inbox
7. Product Master List
8. Product Detail
9. Inventory Stock
10. Stock Ledger
11. Stock Adjustment List
12. Stock Adjustment Form
13. Stock Opname
14. Warehouse Transfer List
15. Warehouse Transfer Detail

## Responsive examples
At least:

- one desktop dashboard;
- one desktop table-heavy screen;
- one tablet screen;
- one mobile operational screen.

---

# 43. Google Stitch Master Instruction

Use the following as a concise instruction together with this file:

> Design a complete modern Operations Web UI/UX for TB Putra Sumber Rejeki based strictly on `desain.md`. The product is a professional retail, warehouse, inventory, and distribution management system for a building-materials business. Create a premium but practical ERP-style interface: deep forest/graphite navigation, warm neutral surfaces, strong typography, compact professional data tables, clear operational status, excellent forms, and restrained motion. Prioritize usability, information density, accessibility, and long-duration operator use. Do not invent business rules, do not simplify locked workflows, do not implement public ecommerce, and do not expose internal stock/cost/margin publicly. First establish the design system and application shell, then generate the listed core screens with consistent desktop/tablet/mobile behavior.

---

# 44. Design Review Checklist

Before a design is accepted, verify:

- [ ] Looks like a professional business system, not a generic template.
- [ ] Sidebar/topbar system is consistent.
- [ ] Active company/branch context is understandable.
- [ ] Login has clear TB Putra SR identity.
- [ ] Dense data remains readable.
- [ ] Numeric inventory values are easy to compare.
- [ ] Statuses use text + color.
- [ ] Approval flows are visually explicit.
- [ ] Transfer workflow is understandable.
- [ ] Discrepancies are visually prominent.
- [ ] Dangerous actions are clearly distinguished.
- [ ] Forms have proper grouping.
- [ ] Tables support real operational use.
- [ ] Responsive design is credible.
- [ ] Mobile layouts do not merely shrink desktop tables.
- [ ] Loading/empty/error/forbidden states exist.
- [ ] Accessibility is respected.
- [ ] No business rule is invented.
- [ ] No authorization rule is weakened.
- [ ] Public web remains outside current implementation scope.
- [ ] Visual language can scale later to Purchasing, POS, Cash, and Reports.

---

# 45. Implementation Priority After Design Approval

Recommended frontend implementation order after Google Stitch designs are approved:

1. Design tokens / theme
2. Application shell
3. Navigation / context switcher
4. Login
5. Shared table system
6. Shared form system
7. Dashboard
8. Product Master
9. Inventory Stock
10. Stock Ledger
11. Adjustment
12. Opname
13. Transfer
14. Approval
15. Admin / Audit
16. New business modules as their workflows become locked

Do not redesign every screen independently.

The approved design system should become the reusable foundation for all future modules.

---

# 46. Final Design Position

The current TB Putra SR frontend should be treated as a **functional baseline**, not the final visual design.

The target is:

> **A modern, premium, highly usable operational system that feels purpose-built for TB Putra Sumber Rejeki, while preserving the rigor of the locked backend, inventory, approval, and security architecture.**

This document defines the visual and UX direction only.

Locked technical/business documents remain authoritative whenever a conflict occurs.
