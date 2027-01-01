import { mapPoint } from './map-point.js';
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
    text = safePublicText,
    mapUrl = publicMapUrl.safeParse(row.public_map_url).success ? row.public_map_url : null;
  // Village and district are part of the address; the public contract carries them in line2.
  const area = [address.line2, address.village, address.district]
    .map((part) => text(part, 240))
    .filter(Boolean)
    .join(', ');
  return {
    code: row.code,
    name: row.name,
    address: {
      line1: text(address.line1, 240),
      line2: area || null,
      city: text(address.city, 120),
      province: text(address.province, 120),
      postal_code: text(address.postal_code, 16),
    },
    phone: text(row.phone, 32),
    whatsapp: whatsappDestination(row.public_whatsapp),
    map_url: mapUrl,
    map_point: mapPoint(mapUrl),
    business_hours: parsed.success ? parsed.data : null,
    opening_status: openingStatus(row.business_hours_json),
  };
}
