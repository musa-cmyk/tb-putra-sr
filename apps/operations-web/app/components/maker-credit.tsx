import { maker } from '../lib/maker';

/** MAKER-01: a quiet credit line. The website appears once it is filled in. */
export function MakerCredit({ en, details = maker }: { en: boolean; details?: typeof maker }) {
  const external = { target: '_blank', rel: 'noopener noreferrer' };
  return (
    <p className="maker-credit">
      <span>
        {en ? 'Built by ' : 'Dibuat oleh '}
        <a href={details.github} {...external}>
          {details.name}
        </a>
      </span>
      {details.website ? (
        <a href={details.website} {...external}>
          Ruang Digital
        </a>
      ) : null}
    </p>
  );
}
