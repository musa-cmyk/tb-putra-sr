import { notFound } from 'next/navigation';

export default function PublicBoundaryPage(): never {
  // Public catalog rendering is deliberately outside F0-A. Until that slice is
  // authorized, every public page is fail-closed and exposes no tenant data.
  notFound();
}
