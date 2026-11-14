import type { SalesManualEvaluation } from './sales-manual-price.service.js';

// Hanya field yang berubah karena penerapan dihilangkan. Nominal, identitas baris,
// authority, alasan, lampiran, sumber harga, alokasi dan profil tetap dibandingkan.
export function manualConfirmMaterial(snapshot: SalesManualEvaluation) {
  const calculation = Object.fromEntries(
    Object.entries(snapshot.calculation).filter(
      ([key]) => key !== 'observed_order_version' && key !== 'calculation_fingerprint',
    ),
  );
  return {
    schema_version: snapshot.schema_version,
    classification: snapshot.classification,
    company_id: snapshot.company_id,
    order_id: snapshot.order_id,
    order_at: snapshot.order_at,
    context: snapshot.context,
    maker: snapshot.maker,
    authority: snapshot.authority,
    calculation,
    approval_required: snapshot.approval_required,
    totals: snapshot.totals,
    profile: snapshot.profile,
    lines: snapshot.lines.map((line) => ({
      line_id: line.line_id,
      line_no: line.line_no,
      facts: {
        id: line.current.id,
        line_no: line.current.line_no,
        sku_id: line.current.sku_id,
        unit_id: line.current.unit_id,
        stock_location_id: line.current.stock_location_id,
        qty: line.current.qty,
        qty_base: line.current.qty_base,
        conversion_to_base: line.current.conversion_to_base,
      },
      original: line.original,
      proposed_price: line.proposed_price,
      calculation: line.calculation,
      allowance: line.allowance,
      price_net: line.price_net,
      evidence: line.evidence
        ? {
            company_id: line.evidence.company_id,
            order_id: line.evidence.order_id,
            line_id: line.evidence.line_id,
            reason: line.evidence.reason,
            note: line.evidence.note,
            attachments: line.evidence.attachments,
          }
        : null,
    })),
  };
}
