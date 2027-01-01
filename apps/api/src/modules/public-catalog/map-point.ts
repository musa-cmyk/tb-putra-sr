export interface MapPoint {
  latitude: number;
  longitude: number;
}

/**
 * PUB-MAP-01: the exact place named by a branch's map link, read from the link itself (no request
 * to the map provider). Short links (maps.app.goo.gl) and a mere viewport ("/@lat,lng,17z") carry
 * no exact place, so they give null and the catalog shows the link without a map picture.
 */
export function mapPoint(link: string | null): MapPoint | null {
  if (!link || !URL.canParse(link)) return null;
  const url = new URL(link);
  const query = (...names: string[]) => names.map((name) => url.searchParams.get(name) ?? '');
  const number = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
  const pair = new RegExp(`^${number},\\s*${number}$`, 'u');
  const found =
    url.hostname === 'www.openstreetmap.org'
      ? pair.exec(query('mlat', 'mlon').join(','))
      : // A copied Google Maps address holds the pin as "!3d<lat>!4d<lng>"; the last one is the place.
        ([...url.pathname.matchAll(new RegExp(`!3d${number}!4d${number}`, 'gu'))].at(-1) ??
        query('query', 'q')
          .map((value) => pair.exec(value.trim()))
          .find(Boolean));
  if (!found) return null;
  const latitude = Number(found[1]);
  const longitude = Number(found[2]);
  // Beyond 85 degrees the web map has no tiles.
  return Math.abs(latitude) <= 85 && Math.abs(longitude) <= 180 ? { latitude, longitude } : null;
}
