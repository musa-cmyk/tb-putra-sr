const HEALTH_HEADERS = {
  'cache-control': 'no-store',
  'content-type': 'application/json; charset=utf-8',
} as const;

export function healthyResponse(): Response {
  return new Response('{"status":"ok"}', {
    status: 200,
    headers: HEALTH_HEADERS,
  });
}
