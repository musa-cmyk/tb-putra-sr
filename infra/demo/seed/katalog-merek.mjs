// CATALOG-BRAND-01 (Owner request 2026-12-29): brands and branded goods for the public catalog of
// the online demo. SAMPLE DATA: these are brands commonly sold by Indonesian building-material
// stores, not the store's confirmed assortment; the Owner hides what is not sold. No price, stock,
// logo or packaging photo is included.

/** Categories the first sample catalog did not have. */
export const EXTRA_CATEGORIES = [
  ['KERAMIK', 'Keramik & Granit'],
  ['SANITASI', 'Kloset & Kran'],
  ['ALAT', 'Alat Tukang'],
  ['GYPSUM', 'Gypsum & Plafon'],
  ['LEM', 'Lem & Perekat'],
];
export const EXTRA_UNITS = [
  ['DUS', 'Dus', 'COUNT', 0],
  ['UNIT', 'Unit', 'COUNT', 0],
];

// brand code, brand name, [product code, product name, category code, unit code][]
export const BRANDS = [
  // Cat
  [
    'DULUX',
    'Dulux',
    [
      ['DLX-CTY5', 'Cat tembok Dulux Catylac Interior 5 kg', 'CAT', 'PAIL'],
      ['DLX-WSH25', 'Cat luar Dulux Weathershield 2,5 liter', 'CAT', 'PAIL'],
      ['DLX-PNT25', 'Cat tembok Dulux Pentalite 2,5 liter', 'CAT', 'PAIL'],
    ],
  ],
  [
    'NIPPON',
    'Nippon Paint',
    [
      ['NPN-VNL5', 'Cat tembok Nippon Paint Vinilex 5 kg', 'CAT', 'PAIL'],
      ['NPN-WTB25', 'Cat luar Nippon Paint Weatherbond 2,5 liter', 'CAT', 'PAIL'],
    ],
  ],
  [
    'AVIAN',
    'Avian',
    [
      ['AVN-AVT5', 'Cat tembok Avian Avitex 5 kg', 'CAT', 'PAIL'],
      ['AVN-KYB1', 'Cat kayu & besi Avian 1 kg', 'CAT', 'KLG'],
    ],
  ],
  ['NODROP', 'No Drop', [['NDR-04', 'Pelapis antibocor No Drop 4 kg', 'CAT', 'PAIL']]],
  ['AQUAPROOF', 'Aquaproof', [['AQP-04', 'Pelapis antibocor Aquaproof 4 kg', 'CAT', 'PAIL']]],
  [
    'MOWILEX',
    'Mowilex',
    [
      ['MWX-EML25', 'Cat tembok Mowilex Emulsion 2,5 liter', 'CAT', 'PAIL'],
      ['MWX-WDS1', 'Pelapis kayu Mowilex Woodstain 1 liter', 'CAT', 'KLG'],
    ],
  ],
  ['JOTUN', 'Jotun', [['JTN-JTS25', 'Cat luar Jotun Jotashield 2,5 liter', 'CAT', 'PAIL']]],
  ['PROPAN', 'Propan', [['PRP-ULT1', 'Pelapis kayu Propan Ultran 1 liter', 'CAT', 'KLG']]],
  // Semen dan mortar
  ['GRESIK', 'Semen Gresik', [['GRS-PCC40', 'Semen Gresik 40 kg', 'SEMEN', 'SAK']]],
  [
    'TIGARODA',
    'Tiga Roda',
    [
      ['TGR-PCC40', 'Semen Tiga Roda 40 kg', 'SEMEN', 'SAK'],
      ['TGR-PCC50', 'Semen Tiga Roda 50 kg', 'SEMEN', 'SAK'],
    ],
  ],
  ['DYNAMIX', 'Dynamix', [['DYN-SBG40', 'Semen Dynamix 40 kg', 'SEMEN', 'SAK']]],
  [
    'MORTARUTAMA',
    'Mortar Utama',
    [
      ['MTU-PRK40', 'Perekat bata ringan Mortar Utama 40 kg', 'SEMEN', 'SAK'],
      ['MTU-PLS40', 'Mortar plester Mortar Utama 40 kg', 'SEMEN', 'SAK'],
    ],
  ],
  // Pipa
  [
    'RUCIKA',
    'Rucika',
    [
      ['RCK-AW05', 'Pipa PVC Rucika AW 1/2 inci (4 m)', 'PIPA', 'BTG'],
      ['RCK-AW075', 'Pipa PVC Rucika AW 3/4 inci (4 m)', 'PIPA', 'BTG'],
      ['RCK-D3', 'Pipa PVC Rucika D 3 inci (4 m)', 'PIPA', 'BTG'],
    ],
  ],
  [
    'WAVIN',
    'Wavin',
    [
      ['WVN-AW05', 'Pipa PVC Wavin AW 1/2 inci (4 m)', 'PIPA', 'BTG'],
      ['WVN-D4', 'Pipa PVC Wavin D 4 inci (4 m)', 'PIPA', 'BTG'],
    ],
  ],
  // Listrik
  [
    'PHILIPS',
    'Philips',
    [
      ['PHL-LED8', 'Lampu LED Philips 8 watt', 'LISTRIK', 'PCS'],
      ['PHL-LED12', 'Lampu LED Philips 12 watt', 'LISTRIK', 'PCS'],
    ],
  ],
  [
    'PANASONIC',
    'Panasonic',
    [
      ['PNS-SKL1', 'Saklar tunggal Panasonic', 'LISTRIK', 'PCS'],
      ['PNS-STK1', 'Stopkontak Panasonic', 'LISTRIK', 'PCS'],
    ],
  ],
  [
    'BROCO',
    'Broco',
    [
      ['BRC-STK1', 'Stopkontak Broco', 'LISTRIK', 'PCS'],
      ['BRC-FTL1', 'Fitting lampu Broco', 'LISTRIK', 'PCS'],
    ],
  ],
  ['SUPREME', 'Supreme', [['SPR-NYM215', 'Kabel NYM Supreme 2x1,5 mm (50 m)', 'LISTRIK', 'ROL']]],
  ['ETERNA', 'Eterna', [['ETR-NYM215', 'Kabel NYM Eterna 2x1,5 mm (50 m)', 'LISTRIK', 'ROL']]],
  // Keramik
  ['ROMAN', 'Roman', [['RMN-LT40', 'Keramik lantai Roman 40x40 cm', 'KERAMIK', 'DUS']]],
  ['MULIA', 'Mulia', [['MLA-LT40', 'Keramik lantai Mulia 40x40 cm', 'KERAMIK', 'DUS']]],
  ['PLATINUM', 'Platinum', [['PLT-LT40', 'Keramik lantai Platinum 40x40 cm', 'KERAMIK', 'DUS']]],
  // Kloset dan kran
  [
    'TOTO',
    'TOTO',
    [
      ['TTO-KDK', 'Kloset duduk TOTO', 'SANITASI', 'UNIT'],
      ['TTO-KJK', 'Kloset jongkok TOTO', 'SANITASI', 'UNIT'],
    ],
  ],
  ['ONDA', 'Onda', [['OND-KRN05', 'Kran air Onda 1/2 inci', 'SANITASI', 'PCS']]],
  // Alat tukang
  [
    'TEKIRO',
    'Tekiro',
    [
      ['TKR-TNG8', 'Tang kombinasi Tekiro 8 inci', 'ALAT', 'PCS'],
      ['TKR-OBG', 'Obeng Tekiro', 'ALAT', 'PCS'],
    ],
  ],
  ['KENMASTER', 'Kenmaster', [['KNM-MTR5', 'Meteran Kenmaster 5 m', 'ALAT', 'PCS']]],
  // Gypsum
  ['JAYABOARD', 'Jayaboard', [['JYB-09', 'Papan gypsum Jayaboard 9 mm', 'GYPSUM', 'LBR']]],
  ['KNAUF', 'Knauf', [['KNF-09', 'Papan gypsum Knauf 9 mm', 'GYPSUM', 'LBR']]],
  ['APLUS', 'Aplus', [['APL-KMP20', 'Kompon gypsum Aplus 20 kg', 'GYPSUM', 'SAK']]],
  // Lem
  ['FOX', 'Fox', [['FOX-PTH', 'Lem kayu putih Fox', 'LEM', 'PCS']]],
  ['DEXTONE', 'Dextone', [['DXT-EPX', 'Lem epoxy Dextone', 'LEM', 'PCS']]],
];

/** Shown on every sample page, so no visitor takes the list for a promise of the store. */
export const SAMPLE_NOTE =
  'Data contoh untuk uji coba katalog. Tanyakan dulu ke toko apakah barang ini tersedia.';
