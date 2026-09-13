import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { getDomain } from 'tldts';

export class HostnameValidationError extends Error {}

export function normalizeHostname(input: string, environment: string): string {
  const candidate = input.endsWith('.') ? input.slice(0, -1) : input;
  if (
    !candidate ||
    candidate.includes('://') ||
    candidate.includes('/') ||
    candidate.includes('@')
  ) {
    throw new HostnameValidationError('Invalid hostname');
  }
  const ascii = domainToASCII(candidate).toLowerCase();
  if (!ascii || ascii.length > 253 || ascii.includes(':') || ascii.includes('*') || isIP(ascii)) {
    throw new HostnameValidationError('Invalid hostname');
  }
  if (
    !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(
      ascii,
    )
  ) {
    throw new HostnameValidationError('Invalid hostname');
  }
  if (environment === 'production' && (ascii === 'localhost' || !getDomain(ascii))) {
    throw new HostnameValidationError('Production hostname must have a registrable domain');
  }
  return ascii;
}
