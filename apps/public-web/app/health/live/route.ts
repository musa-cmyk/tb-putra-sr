import { healthyResponse } from '../health-response';

export function GET(): Response {
  return healthyResponse();
}
