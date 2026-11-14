import { z } from 'zod';
import { AppError } from '../../common/contracts.js';
import { inquiryUrl, safePublicText, whatsappDestination } from './public-policy.js';
import type { projectPublicBranch } from './branch-projection.js';

export type PublicSettings = Record<string, Record<string, unknown>>;
export function projectPublicSite(
  host: string,
  settings: PublicSettings,
  branches: Array<ReturnType<typeof projectPublicBranch>>,
) {
  const profile = settings['public_site.profile'] ?? {},
    hero = settings['public_site.hero'] ?? {},
    contact = settings['public_site.contact'] ?? {},
    name = safePublicText(profile.name, 160);
  if (!name) throw AppError.validation('profile.name', 'REQUIRED', 'Nama situs wajib diisi');
  return {
    name,
    tagline: safePublicText(profile.tagline, 200),
    about: safePublicText(profile.about, 4000),
    canonical_url: `https://${host}/`,
    seo: {
      title: safePublicText(profile.seo_title, 160),
      description: safePublicText(profile.seo_description, 320),
    },
    logo_url: null,
    hero: {
      title: safePublicText(hero.title, 160),
      body: safePublicText(hero.body, 500),
    },
    navigation: [
      { label: 'Beranda', href: '/' },
      { label: 'Produk', href: '/produk' },
      { label: 'Tentang', href: '/tentang' },
      { label: 'Lokasi', href: '/lokasi' },
      { label: 'Kontak', href: '/kontak' },
    ],
    contact: {
      phone: safePublicText(contact.phone, 32),
      email: z.email().safeParse(contact.email).success ? (contact.email as string) : null,
      whatsapp: whatsappDestination(contact.whatsapp),
      inquiry_url: inquiryUrl(contact.whatsapp, `Halo ${name}, saya ingin bertanya.`),
    },
    opening_status: branches.some((row) => row.opening_status === 'OPEN')
      ? 'OPEN'
      : branches.length && branches.every((row) => row.opening_status === 'CLOSED')
        ? 'CLOSED'
        : 'CONTACT_STORE',
    promotion: null,
    analytics: null,
  };
}
