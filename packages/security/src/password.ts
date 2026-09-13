import argon2 from 'argon2';

const VERSION = 'v1';
const OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 65_536,
  timeCost: 3,
  parallelism: 1,
  hashLength: 32,
} as const;

export async function hashPassword(
  password: string,
  pepper: string,
  pepperId: string,
): Promise<string> {
  if (password.length < 12) throw new Error('Password must contain at least 12 characters');
  const encoded = await argon2.hash(`${password}\u0000${pepper}`, OPTIONS);
  return `$tbpsr$${VERSION}$${pepperId}$${encoded}`;
}

export async function verifyPassword(
  stored: string,
  password: string,
  peppers: Readonly<Record<string, string>>,
): Promise<boolean> {
  const match = /^\$tbpsr\$(v\d+)\$([^$]+)\$(\$argon2id\$.+)$/.exec(stored);
  if (!match || match[1] !== VERSION || !match[2] || !match[3]) return false;
  const pepper = peppers[match[2]];
  if (!pepper) return false;
  try {
    return await argon2.verify(match[3], `${password}\u0000${pepper}`);
  } catch {
    return false;
  }
}
