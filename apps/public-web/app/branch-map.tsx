import type { PublicBranch } from './catalog-api';

const TILE = 256;
const ZOOM = 16;
/** Half of the largest map the stylesheet can show (.branch-map), in CSS pixels. */
const HALF = { width: 320, height: 150 };

type Point = NonNullable<PublicBranch['map_point']>;

/** OpenStreetMap tiles around a point, each with its distance from the middle of the map. */
export function mapTiles({ latitude, longitude }: Point) {
  const world = 2 ** ZOOM;
  const x = ((longitude + 180) / 360) * world;
  const y = ((1 - Math.asinh(Math.tan((latitude * Math.PI) / 180)) / Math.PI) / 2) * world;
  const range = (centre: number, half: number) => {
    const first = Math.floor(centre - half / TILE);
    const last = Math.floor(centre + half / TILE);
    return Array.from({ length: last - first + 1 }, (_, index) => first + index);
  };
  return range(y, HALF.height).flatMap((row) =>
    range(x, HALF.width).map((column) => ({
      src: `https://tile.openstreetmap.org/${ZOOM}/${(column + world) % world}/${row}.png`,
      left: Math.round((column - x) * TILE),
      top: Math.round((row - y) * TILE),
    })),
  );
}

/**
 * PUB-MAP-01: picture of the map around the shop. Plain images: no map script, no key, and nothing
 * is loaded before the visitor scrolls near it. Without the images the marker, the address above it
 * and the Maps link still stand.
 */
export function BranchMap({ branch }: { branch: PublicBranch }) {
  const link = branch.map_url && (
    <a className="button secondary" href={branch.map_url} target="_blank" rel="noopener noreferrer">
      Buka di Maps <span className="sr-only">lokasi {branch.name} (membuka tab baru)</span>
    </a>
  );
  if (!branch.map_point) return link || null;
  return (
    <figure className="branch-map">
      <div aria-hidden="true">
        {mapTiles(branch.map_point).map(({ src, left, top }) => (
          <img
            key={src}
            src={src}
            alt=""
            width={TILE}
            height={TILE}
            loading="lazy"
            decoding="async"
            style={{ marginLeft: left, marginTop: top }}
          />
        ))}
        <span className="map-marker" />
      </div>
      {link}
      <figcaption>
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
          © OpenStreetMap contributors
        </a>
      </figcaption>
    </figure>
  );
}
