// Only canonical identifiers are suitable for UI diagnostics; never format raw error objects.
export function withErrorTrace(
  message: string,
  error: { code?: unknown; requestId?: unknown; status?: unknown },
) {
  const code =
    typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code)
      ? `[${error.code}]`
      : '';
  const requestId =
    typeof error.requestId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(error.requestId)
      ? `request_id=${error.requestId}`
      : '';
  const status =
    typeof error.status === 'number' &&
    Number.isInteger(error.status) &&
    error.status >= 100 &&
    error.status <= 599
      ? `HTTP ${error.status}`
      : '';
  return [message, code, status, requestId].filter(Boolean).join(' ');
}
