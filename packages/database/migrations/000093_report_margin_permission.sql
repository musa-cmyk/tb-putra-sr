-- COST-01 (Owner decision 2026-11-26: weighted average cost; gross profit = net sales - COGS taken
-- from the inventory ledger value at issue; unknown cost is shown as unknown, never zero) closes
-- BR-06.11 and BR-12.12 for the sales report. PRD §Sales: "Cost dan aksi finance mengikuti
-- permission", so cost, gross profit and margin are shown only with this permission. Catalog only:
-- no production grant (the Owner assigns it to roles).
INSERT INTO permissions(id,code,module,action,description,sensitive) VALUES
('5a1e0000-0000-4000-8000-000000000945','report.margin.read','report','margin.read','Lihat modal (HPP), laba kotor, dan margin di laporan penjualan',true)
ON CONFLICT(code) DO NOTHING;
