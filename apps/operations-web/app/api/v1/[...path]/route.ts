import { embeddedApiRoute } from '../../../lib/embedded-route';

// DEMO-ONLINE-2: embedded API for the Vercel staging demo (see app/lib/embedded-route.ts).
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export const GET = embeddedApiRoute;
export const HEAD = embeddedApiRoute;
export const POST = embeddedApiRoute;
export const PUT = embeddedApiRoute;
export const PATCH = embeddedApiRoute;
export const DELETE = embeddedApiRoute;
export const OPTIONS = embeddedApiRoute;
