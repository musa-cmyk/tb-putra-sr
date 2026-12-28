// UI-ICON-01: one small line-icon set for the menu and the home tiles. Drawn on a 24px grid with
// a 1.75 stroke in currentColor, so every icon follows the text colour and theme. Icons are
// decorative: the text label beside them is what screen readers announce.

const paths = {
  home: 'M3 11.5 12 4l9 7.5M5.5 9.5V20h13V9.5M10 20v-5.5h4V20',
  cashier: 'M4 10h16l-1 10H5L4 10ZM8 10V6h8v4M9 14h6M12 6V3.5',
  orders: 'M6 3.5h12v17l-3-2-3 2-3-2-3 2v-17ZM9 8.5h6M9 12h6M9 15.5h3',
  tag: 'M3.5 12.5V4h8.5l8.5 8.5-8.5 8.5-8.5-8.5ZM8 8.5h.01',
  truck:
    'M2.5 6.5h11v10h-11v-10ZM13.5 10h4l3 3.5v3h-7M6.5 19a1.75 1.75 0 1 0 0-.01M17 19a1.75 1.75 0 1 0 0-.01',
  returns: 'M9 14 4.5 9.5 9 5M4.5 9.5h9.5a5.5 5.5 0 0 1 0 11H10',
  cash: 'M3 7h18v10H3V7ZM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM6 10v4M18 10v4',
  payment: 'M3 6.5h18v11H3v-11ZM3 10h18M7 14.5h4',
  qr: 'M4 4h6v6H4V4ZM14 4h6v6h-6V4ZM4 14h6v6H4v-6ZM14 14h2.5v2.5H14V14ZM18 18h2v2h-2v-2ZM18 14h2M14 19.5h1.5',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7.5V12l3 2',
  boxes: 'M3.5 13h7.5v7.5H3.5V13ZM13 13h7.5v7.5H13V13ZM8.25 3.5h7.5V11h-7.5V3.5Z',
  ledger: 'M5 4h12.5A1.5 1.5 0 0 1 19 5.5V20H6.5A1.5 1.5 0 0 1 5 18.5V4ZM5 17h14M9 8h6M9 11.5h6',
  bookmark: 'M6.5 3.5h11V21L12 17l-5.5 4V3.5Z',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  clipboard: 'M8.5 4.5H6v16h12v-16h-2.5M9 3h6v3H9V3ZM9 13l2 2 4-4.5',
  transfer: 'M4 8.5h14.5M15 5l3.5 3.5L15 12M20 15.5H5.5M9 12l-3.5 3.5L9 19',
  pin: 'M12 21s-6.5-5.6-6.5-11a6.5 6.5 0 0 1 13 0c0 5.4-6.5 11-6.5 11ZM12 12.25a2.25 2.25 0 1 0 0-4.5 2.25 2.25 0 0 0 0 4.5Z',
  cart: 'M3 4h2.5l2.2 11h10.8l2-8H6.6M9.5 20a1.25 1.25 0 1 0 0-.01M17 20a1.25 1.25 0 1 0 0-.01',
  receive: 'M12 3.5v10M8 9.5l4 4 4-4M4 14.5v5h16v-5',
  package:
    'M12 3 20.5 7.5v9L12 21l-8.5-4.5v-9L12 3ZM3.5 7.5 12 12l8.5-4.5M12 12v9M7.75 5.25l8.5 4.5',
  users:
    'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18.5 14a6.5 6.5 0 0 1 3 6',
  priceList:
    'M4 5h10M4 10h10M4 15h6M17.5 13.5v7M15.5 15.5h3a1.25 1.25 0 0 0 0-2.5h-2a1.25 1.25 0 0 1 0-2.5h3',
  percent:
    'M18.5 5.5l-13 13M7 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM17 19.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  approve: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM8 12.25l2.75 2.75L16 9.5',
  chart: 'M4 20h16M6.5 20v-6M11 20V9M15.5 20v-8M20 4l-6 5-4-2.5L4 11',
  report: 'M6 3.5h8.5L19 8v12.5H6v-17ZM14 3.5V8h5M9 17v-3M12 17v-5M15 17v-2',
  audit: 'M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6L12 3ZM12 8.5V12l2.25 1.5',
  key: 'M8 15.5a4.5 4.5 0 1 1 3.9-6.75H21v3h-2v2.5h-3v-2.5h-4.1A4.5 4.5 0 0 1 8 15.5ZM8 12.25h.01',
  building: 'M4.5 21V4h10v17M14.5 9.5h5V21M2.5 21h19M8 7.5h3M8 11h3M8 14.5h3M8 18h3',
  badge: 'M5 4.5h14v16H5v-16ZM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM8 17.5a4 4 0 0 1 8 0',
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  wallet: 'M4 6.5h14.5V9H20v10H4V6.5ZM4 6.5 15.5 3.5V6.5M16 14h.01',
  bank: 'M3 9.5 12 4l9 5.5M4.5 9.5h15M6 12v5.5M10 12v5.5M14 12v5.5M18 12v5.5M3.5 20.5h17',
  restock:
    'M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3M18 3v3.7h-3.7M6 21v-3.7h3.7M14.5 9.5l-5 5M9.75 9.75h.01M14.25 14.25h.01',
  map: 'M3.5 6.5 9 4l6 2.5L20.5 4v13.5L15 20l-6-2.5L3.5 20V6.5ZM9 4v13.5M15 6.5V20',
  counter: 'M3.5 10h17v10h-17V10ZM6 10V6.5h12V10M8 14.5h3M14.5 14.5h1.5',
  hash: 'M9 4 7 20M17 4l-2 16M4.5 9h16M3.5 15h16',
  power: 'M12 3.5V11M7 6.3a7.5 7.5 0 1 0 10 0',
  upload: 'M12 15V4M7.5 8.5 12 4l4.5 4.5M4 15v5h16v-5',
  database:
    'M12 9c4.1 0 7.5-1.3 7.5-3S16.1 3 12 3 4.5 4.3 4.5 6 7.9 9 12 9ZM4.5 6v12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3V6M4.5 12c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3',
  globe:
    'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3c2.5 2.5 3.75 5.5 3.75 9S14.5 18.5 12 21c-2.5-2.5-3.75-5.5-3.75-9S9.5 5.5 12 3Z',
  storefront:
    'M4 9.5 5.5 4h13L20 9.5M4 9.5c0 1.4 1.1 2.5 2.67 2.5s2.66-1.1 2.66-2.5c0 1.4 1.2 2.5 2.67 2.5s2.67-1.1 2.67-2.5c0 1.4 1.1 2.5 2.66 2.5S20 10.9 20 9.5M4 9.5h16M5.5 12v8.5h13V12M10 20.5v-5h4v5',
  image:
    'M4 5h16v14H4V5ZM4 16l4.5-4.5 4 4 2.5-2.5L20 18M15.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  compass: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5Z',
  shield: 'M12 3 4.5 6v5.5c0 4.5 3.2 8 7.5 9.5 4.3-1.5 7.5-5 7.5-9.5V6L12 3ZM9 12l2 2 4-4',
  search: 'M10.5 17.5a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM15.5 15.5 20.5 20.5',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4',
  bell: 'M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15L6 16.5ZM10 20.5a2 2 0 0 0 4 0',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z',
  back: 'M19 12H5M11 6l-6 6 6 6',
  next: 'M5 12h14M13 6l6 6-6 6',
  open: 'M9.5 5.5 16 12l-6.5 6.5',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 3.5v4h-4',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  edit: 'M4 20h4L19.5 8.5l-4-4L4 16v4ZM13 7l4 4',
  trash: 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10.5 10.5v6M13.5 10.5v6',
  print: 'M7 9V3.5h10V9M7 17H4V9h16v8h-3M7 14h10v6.5H7V14Z',
  download: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M4 16v4h16v-4',
  copy: 'M9 9h11v11H9V9ZM15 9V4H4v11h5',
  stop: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM5.7 5.7l12.6 12.6',
} as const;

export type IconName = keyof typeof paths;
export const iconNames = Object.keys(paths) as IconName[];

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="ui-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={paths[name]} />
    </svg>
  );
}
