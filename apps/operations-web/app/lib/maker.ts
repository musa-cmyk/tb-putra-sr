// MAKER-01 (Owner 2026-12-23): who built this system. Shown on the login page, in the menu and on
// the catalogue. Keep this file identical in operations-web and public-web (a test checks it).
export const maker: { name: string; github: string; whatsapp: string; website: string } = {
  name: 'musa-cmyk',
  github: 'https://github.com/musa-cmyk',
  /** International digits only, for example 628xxxxxxxxxx. Empty: not shown. */
  whatsapp: '6283804370092',
  /** Full https:// address of Ruang Digital (temporary address for now). Empty: not shown. */
  website: 'https://ruang-digital-eta.vercel.app',
};
