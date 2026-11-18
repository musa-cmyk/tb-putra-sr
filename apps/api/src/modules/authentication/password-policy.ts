import { AppError } from '../../common/contracts.js';

// DEMO-B1 (Owner decision 2026-11-18): rules for any password a person types to be stored.
// The 12-character minimum matches packages/security hashPassword; the rest are cheap checks
// that stop the most common weak choices without inventing a complexity policy.
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 1024;

export function assertAcceptablePassword(field: string, password: string, username: string): void {
  if (password.length < PASSWORD_MIN_LENGTH)
    throw AppError.validation(field, 'TOO_SHORT', 'Password must contain at least 12 characters');
  if (password.length > PASSWORD_MAX_LENGTH)
    throw AppError.validation(field, 'TOO_LONG', 'Password is too long');
  if (password.trim() !== password)
    throw AppError.validation(
      field,
      'SURROUNDING_SPACE',
      'Password must not start or end with a space',
    );
  const lowered = password.toLowerCase();
  if (lowered.includes(username.trim().toLowerCase()))
    throw AppError.validation(field, 'CONTAINS_USERNAME', 'Password must not contain the username');
  if (new Set(password).size < 4)
    throw AppError.validation(field, 'TOO_SIMPLE', 'Password is too easy to guess');
}
