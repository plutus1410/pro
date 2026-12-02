/* ============================================================
   PLUTUS — sectors (v70)
   The screener data carries each company's NSE "basic industry" (e.g. "Private Sector Bank", "Cement & Cement Products")
   but not its sector. This maps every basic industry to the NSE sector it belongs to (the 22 sectors of NSE's industry
   classification), so the screener can filter and show by sector, and the stress test finds each holding's sector index.
   window.PlutusSectors.of(industry) → sector name ('' when unknown); .list → all sector names.
   ============================================================ */
(function (root) {
  'use strict';
  const S = {
    'Financial Services': ['Private Sector Bank', 'Public Sector Bank', 'Other Bank', 'Non Banking Financial Company (NBFC)', 'Housing Finance Company', 'Microfinance Institutions',
      'Asset Management Company', 'Life Insurance', 'General Insurance', 'Stockbroking & Allied', 'Depositories, Clearing Houses and Other Intermediaries', 'Exchange and Data Platform',
      'Financial Institution', 'Financial Products Distributor', 'Financial Technology (Fintech)', 'Holding Company', 'Investment Company', 'Other Financial Services', 'Ratings', 'Insurance Distributors'],
    'Information Technology': ['Computers - Software & Consulting', 'IT Enabled Services', 'Software Products', 'Business Process Outsourcing (BPO)/ Knowledge Process Outsourcing (KPO)', 'Computers Hardware & Equipments', 'Data Processing Services'],
    'Healthcare': ['Pharmaceuticals', 'Biotechnology', 'Hospital', 'Healthcare Service Provider', 'Healthcare Research, Analytics & Technology', 'Medical Equipment & Supplies', 'Healthcare Supplies'],
    'Fast Moving Consumer Goods': ['Diversified FMCG', 'Personal Care', 'Packaged Foods', 'Other Food Products', 'Edible Oil', 'Tea & Coffee', 'Other Beverages', 'Breweries & Distilleries',
      'Cigarettes & Tobacco Products', 'Sugar', 'Animal Feed', 'Other Agricultural Products', 'Dairy Products', 'Household Products', 'Stationary', 'Meat Products including Poultry', 'Seafood'],
    'Automobile and Auto Components': ['2/3 Wheelers', 'Passenger Cars & Utility Vehicles', 'Commercial Vehicles', 'Tractors', 'Auto Components & Equipments', 'Tyres & Rubber Products', 'Auto Dealer'],
    'Capital Goods': ['Heavy Electrical Equipment', 'Other Electrical Equipment', 'Cables - Electricals', 'Compressors, Pumps & Diesel Engines', 'Industrial Products', 'Other Industrial Products',
      'Abrasives & Bearings', 'Castings & Forgings', 'Aerospace & Defense', 'Railway Wagons', 'Ship Building & Allied Services', 'Construction Vehicles', 'Plastic Products - Industrial',
      'Electrodes & Refractories', 'Industrial Gases', 'Other Construction Materials', 'Electronic Components', 'Industrial Minerals'],
    'Metals & Mining': ['Iron & Steel', 'Iron & Steel Products', 'Aluminium', 'Copper', 'Zinc', 'Diversified Metals', 'Ferro & Silica Manganese', 'Pig Iron', 'Precious Metals'],
    'Oil Gas & Consumable Fuels': ['Refineries & Marketing', 'Oil Exploration & Production', 'Oil Storage & Transportation', 'Gas Transmission/Marketing', 'LPG/CNG/PNG/LNG Supplier', 'Trading - Gas', 'Coal', 'Lubricants', 'Oil Equipment & Services'],
    'Power': ['Power Generation', 'Integrated Power Utilities', 'Power - Transmission', 'Power Distribution', 'Power Trading'],
    'Construction': ['Civil Construction', 'Construction'],
    'Construction Materials': ['Cement & Cement Products', 'Ceramics', 'Granites & Marbles'],
    'Chemicals': ['Specialty Chemicals', 'Commodity Chemicals', 'Petrochemicals', 'Carbon Black', 'Fertilizers', 'Pesticides & Agrochemicals', 'Explosives', 'Dyes And Pigments', 'Paints'],
    'Consumer Durables': ['Consumer Electronics', 'Household Appliances', 'Footwear', 'Gems, Jewellery And Watches', 'Furniture, Home Furnishing', 'Plywood Boards/ Laminates', 'Sanitary Ware', 'Cookware & Kitchenware', 'Leather And Leather Products'],
    'Consumer Services': ['E-Retail/ E-Commerce', 'Internet & Catalogue Retail', 'Diversified Retail', 'Speciality Retail', 'Restaurants', 'Hotels & Resorts', 'Tour, Travel Related Services', 'E-Learning', 'Education', 'Wellness', 'Amusement Parks/ Other Recreation'],
    'Realty': ['Residential, Commercial Projects', 'Real Estate Investment Trusts (REITs)', 'Real Estate related services'],
    'Services': ['Airline', 'Airport & Airport services', 'Port & Port services', 'Shipping', 'Logistics Solution Provider', 'Diversified Commercial Services', 'Trading & Distributors', 'Trading - Minerals',
      'Road Transport', 'Road Assets–Toll, Annuity, Hybrid-Annuity', 'Transport Related Services', 'Dredging', 'Consulting Services', 'Trading - Metals'],
    'Telecommunication': ['Telecom - Cellular & Fixed line services', 'Telecom - Equipment & Accessories', 'Telecom - Infrastructure', 'Other Telecom Services'],
    'Media Entertainment & Publication': ['Media & Entertainment', 'Film Production, Distribution & Exhibition', 'TV Broadcasting & Software Production', 'Digital Entertainment', 'Printing & Publication', 'Advertising & Media Agencies'],
    'Textiles': ['Other Textile Products', 'Garments & Apparels', 'Other Textiles', 'Cotton & Blended Yarn', 'Jute & Jute Products'],
    'Forest Materials': ['Paper & Paper Products', 'Forest Products'],
    'Diversified': ['Diversified']
  };
  const BY = new Map();
  Object.entries(S).forEach(([sec, inds]) => inds.forEach((i) => BY.set(i.toLowerCase(), sec)));
  // anything not listed: a few keyword rules, then nothing
  const RULES = [[/bank|financ|insur|nbfc|broking|asset management|capital market/, 'Financial Services'], [/software|it services|computer/, 'Information Technology'],
    [/pharma|hospital|health|medical|diagnost/, 'Healthcare'], [/food|beverage|fmcg|tobacco|personal care|agri/, 'Fast Moving Consumer Goods'], [/auto|vehicle|tyre|wheeler/, 'Automobile and Auto Components'],
    [/steel|alumin|copper|zinc|metal|mining/, 'Metals & Mining'], [/oil|gas|petrol|refiner|coal/, 'Oil Gas & Consumable Fuels'], [/power|electricity/, 'Power'], [/cement/, 'Construction Materials'],
    [/chemical|fertili|pesticide|paint/, 'Chemicals'], [/real estate|realty|housing project/, 'Realty'], [/telecom/, 'Telecommunication'], [/media|entertain|broadcast|film/, 'Media Entertainment & Publication'],
    [/textile|yarn|apparel|garment/, 'Textiles'], [/retail|hotel|restaurant|travel|e-commerce/, 'Consumer Services'], [/electrical|engineering|industrial|defen[cs]e|equipment/, 'Capital Goods'],
    [/construction|infra/, 'Construction'], [/logistic|shipping|port|airline|airport/, 'Services']];
  function of(industry) {
    const k = String(industry || '').trim().toLowerCase();
    if (!k) return '';
    if (BY.has(k)) return BY.get(k);
    const r = RULES.find(([re]) => re.test(k));
    return r ? r[1] : '';
  }
  // companies whose screener page gave no industry (the classification block was missing when the data was built)
  const SYM = { ABBOTINDIA: 'Pharmaceuticals', BAJAJHFL: 'Housing Finance Company', BANDHANBNK: 'Private Sector Bank', BHARATCOAL: 'Coal', BDL: 'Aerospace & Defense',
    BHARTIHEXA: 'Telecom - Cellular & Fixed line services', CANFINHOME: 'Housing Finance Company', CANHLIFE: 'Life Insurance', CASTROLIND: 'Lubricants', CUB: 'Private Sector Bank',
    DATAPATTNS: 'Aerospace & Defense', GRSE: 'Ship Building & Allied Services', GILLETTE: 'Personal Care', POWERINDIA: 'Heavy Electrical Equipment', HOMEFIRST: 'Housing Finance Company',
    HONAUT: 'Industrial Products', ICICIGI: 'General Insurance', IRFC: 'Financial Institution', KARURVYSYA: 'Private Sector Bank', LGEINDIA: 'Household Appliances',
    MSUMI: 'Auto Components & Equipments', NSLNISP: 'Iron & Steel', NETWEB: 'Computers Hardware & Equipments', PAGEIND: 'Garments & Apparels', SBICARD: 'Non Banking Financial Company (NBFC)',
    SBILIFE: 'Life Insurance', SCHNEIDER: 'Heavy Electrical Equipment', ENRIN: 'Heavy Electrical Equipment', STARHEALTH: 'General Insurance', THANGAMAYL: 'Gems, Jewellery And Watches' };
  // fill a data row in place: { s, sec, ind } → sector and industry always set when known
  function fill(r) {
    if (!r) return r;
    if (!r.ind) { const k = String(r.s || '').replace(/\.(NS|BO)$/i, '').toUpperCase(); if (SYM[k]) r.ind = SYM[k]; }
    if (!r.sec) r.sec = of(r.ind);
    return r;
  }
  const api = { of, fill, list: Object.keys(S).sort() };
  root.PlutusSectors = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
