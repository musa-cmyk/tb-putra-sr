import {
  hoursSchema,
  openingStatus,
  safePublicText,
  whatsappDestination,
} from './public-policy.js';
import { publicMapUrl } from './publication.schemas.js';

export interface PublicBranchRow {
  code: string;
  name: string;
  phone: string | null;
  address_json: unknown;
  public_whatsapp: string | null;
  public_map_url: string | null;
  business_hours_json: unknown;
}
export function projectPublicBranch(row: PublicBranchRow) {
  const address =
    row.address_json && typeof row.address_json === 'object' && !Array.isArray(row.address_json)
      ? (row.address_json as Record<string, unknown>)
      : {};
  const parsed = hoursSchema.safeParse(row.business_hours_json),
    text = safePublicText;
  return {
    code: row.code,
    name: row.name,
    address: {
      line1: text(address.line1, 240),
      line2: text(address.line2, 240),
      city: text(address.city, 120),
      province: text(address.province, 120),
      postal_code: text(address.postal_code, 16),
    },
    phone: text(row.phone, 32),
    whatsapp: whatsappDestination(row.public_whatsapp),
    map_url: publicMapUrl.safeParse(row.public_map_url).success ? row.public_map_url : null,
    business_hours: parsed.success ? parsed.data : null,
    opening_status: openingStatus(row.business_hours_json),
  };
}
