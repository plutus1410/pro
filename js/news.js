/* ============================================================
   PLUTUS — "Latest In News" sidebar (self-contained add-on)
   ------------------------------------------------------------
   Shows at most 10 headlines for the stock being viewed, in this order:
     1) up to 5 about the COMPANY (first);
     2) up to 5 about its INDUSTRY / sector (after the company ones).
   Headlines that help an investor understand the business (results,
   deals, demand, regulation, outlook) are preferred over price chatter,
   then newest first. If one side has fewer than 5, the other side fills
   the gap (still 10 at most, company headlines always listed first).
   v5: headlines come from Bing News RSS (free, no API key) through the
   same Cloudflare Worker. Each headline gets a thumbnail:
     1) the picture supplied by the feed itself, else
     2) the article's own og:image, fetched by the Worker (?og=...).
   The company name / industry (used only to build the search words)
   still come from the Yahoo profile lookup already used by the site.
   It reads the stock from the page address (#/s/SYMBOL).
   ============================================================ */
(function () {
  'use strict';
  const CFG = window.APP_CONFIG || {};
  const PER_SIDE = 5;           // target headlines about the company, and the same number about its industry
  const TOTAL = PER_SIDE * 2;   // never more than 10 headlines in total
  const FETCH_COUNT = 15;       // asked of Bing per query (Bing returns about 10-14), then sorted by time and trimmed
  const CACHE_MS = 10 * 60e3;   // browser-side cache per query
  const YH = 'https://query2.finance.yahoo.com';
  const BING = 'https://www.bing.com/news/search';
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const workerBase = () => (CFG.WORKER_URL || '').replace(/\/+$/, '');

  /* ---------- where is the company listed? (used to keep industry news local) ---------- */
  const MARKETS = {
    NS: 'India', BO: 'India', L: 'United Kingdom', T: 'Japan', HK: 'Hong Kong', DE: 'Germany', F: 'Germany', TO: 'Canada', V: 'Canada',
    AX: 'Australia', PA: 'France', MI: 'Italy', MC: 'Spain', AS: 'Netherlands', SW: 'Switzerland', ST: 'Sweden', SS: 'China', SZ: 'China',
    KS: 'South Korea', TW: 'Taiwan', SI: 'Singapore', SA: 'Brazil', JO: 'South Africa'
  };
  const listingCountry = (sym) => { const i = sym.lastIndexOf('.'); return i < 0 ? '' : (MARKETS[sym.slice(i + 1).toUpperCase()] || ''); }; // '' = US / unknown
  const isIndia = (sym) => /\.(NS|BO)$/i.test(sym);
  const baseTicker = (sym) => sym.replace(/\.[A-Za-z]+$/, '');
  const marketOf = (sym) => (isIndia(sym) ? 'en-IN' : 'en-US');

  /* ---------- data ---------- */
  // Fetch through the Worker (or the public CORS proxies if no Worker is set); text = true for RSS/XML
  async function getData(url, text) {
    const key = 'plutus:news:' + (text ? 't:' : 'j:') + url;
    try { const c = JSON.parse(sessionStorage.getItem(key)); if (c && Date.now() - c.t < CACHE_MS) return c.d; } catch (e) { /* ignore */ }
    // after a network-type error (TypeError), ask for a fresh copy: older Workers broke CORS on every edge-cache hit
    const bust = (u, on) => (on ? u + (u.includes('?') ? '&' : '?') + '_pb=' + Date.now().toString(36) : u);
    const routes = CFG.WORKER_URL
      ? [(fresh) => workerBase() + '/?url=' + encodeURIComponent(bust(url, fresh))]
      : (CFG.PUBLIC_PROXIES || []).map((p) => () => p + encodeURIComponent(url));
    let lastErr = new Error('No data route configured');
    // busy (429) / 5xx / timeouts / network blips: up to 3 tries with growing, jittered waits (Retry-After honoured)
    for (const route of routes) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const r = route(attempt > 0 && lastErr instanceof TypeError);
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), CFG.REQUEST_TIMEOUT_MS || 15000);
        let wait = 0;
        try {
          const res = await fetch(r, { signal: ctrl.signal });
          if (!res.ok) { const er = new Error('HTTP ' + res.status); er.retry = res.status === 429 || res.status >= 500; er.after = parseFloat(res.headers.get('Retry-After')) || 0; throw er; }
          const d = text ? await res.text() : await res.json();
          try { sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), d })); } catch (e) { /* quota */ }
          return d;
        } catch (e) {
          lastErr = e;
          if (!(e.retry || e.name === 'AbortError' || e instanceof TypeError || e instanceof SyntaxError) || attempt === 2) break;
          wait = e.after > 0 ? Math.min(e.after * 1000, 10000) : 900 * 2 ** attempt + Math.random() * 500;
        } finally { clearTimeout(timer); }
        await sleep(wait);
      }
    }
    // everything failed: an older copy from this tab is better than "News is unavailable"
    try { const c = JSON.parse(sessionStorage.getItem(key)); if (c && c.d) return c.d; } catch (e) { /* ignore */ }
    throw lastErr;
  }

  const normTitle = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  /* ---------- relevance checks ----------
     A news search matches words ANYWHERE in an article, so a market round-up that merely mentions the
     company (or a different company with a similar name) can slip in. Every headline is therefore checked
     before it is shown:
       - company news: the TITLE must name the company (full name, short name or ticker);
       - industry news: the TITLE must contain a keyword of the industry. */
  const GENERIC = new Set(['limited', 'ltd', 'inc', 'incorporated', 'corporation', 'corp', 'plc', 'company', 'co', 'pvt', 'private', 'llc', 'ag', 'nv', 'sa', 'the', 'of', 'and']);
  const TAIL = new Set(['india', 'indian', 'industries', 'industry', 'group', 'holdings', 'international', 'global', 'enterprises', 'services', 'technologies', 'technology', 'ltd', 'limited']);
  // first words shared by many unrelated companies: never accept these alone
  const BIG_PREFIX = new Set(['tata', 'bajaj', 'reliance', 'adani', 'mahindra', 'birla', 'aditya', 'larsen', 'hdfc', 'icici', 'axis', 'state', 'bank', 'hindustan', 'godrej', 'jindal', 'bharat', 'indian', 'national', 'general', 'united', 'american', 'first', 'great', 'new', 'jio', 'sun', 'power', 'oil', 'gas', 'coal', 'steel', 'life', 'max', 'kotak', 'punjab', 'canara', 'union', 'central', 'south', 'north', 'east', 'west', 'asian', 'indus', 'shree', 'sri', 'jai']);
  function companyAliases(name, sym) {
    const words = normTitle(name).split(' ').filter((w) => w && !GENERIC.has(w));
    const out = new Set();
    if (words.length) {
      out.add(words.join(' '));
      const w2 = words.slice(); while (w2.length > 1 && TAIL.has(w2[w2.length - 1])) w2.pop(); // "Hyundai Motor India" -> "Hyundai Motor"
      out.add(w2.join(' '));
      if (words.length > 1) out.add(words.slice(0, 2).join(' '));
      if (words[0].length >= 5 && !BIG_PREFIX.has(words[0])) out.add(words[0]);            // "Hyundai" is distinctive; "Tata" is not
    }
    const core = words.join(' ');
    // ambiguous: a very short name, or an acronym that is also the ticker (EPL, SRF, ITC, NHPC …)
    const ambiguous = core.replace(/\s+/g, '').length <= 4 || (words.length === 1 && core.toUpperCase() === baseTicker(sym).toUpperCase());
    const full = ambiguous && core ? [core + ' ltd', core + ' limited'] : [];
    return { names: Array.from(out).filter((a) => a.length >= 3 || (ambiguous && a.length >= 2)), ticker: baseTicker(sym), ambiguous, full, industry: [] };
  }
  function isAboutCompany(title, al, desc) {
    const t = ' ' + normTitle(title);
    const named = al.names.some((a) => t.includes(' ' + a)) ||
      (al.ticker.length >= 3 && new RegExp('(^|[^A-Za-z0-9])' + al.ticker.replace(/[^A-Za-z0-9]/g, '') + '($|[^A-Za-z0-9])').test(String(title))); // ticker: exact upper-case word
    if (!named) return false;
    if (OFF_TOPIC_RE.test(title) && !STOCK_CTX_RE.test(title)) return false;        // sport, films, celebrities …
    if (!al.ambiguous) return true;
    // v29: a short / acronym name ("EPL", "ITC", "SRF", "PI") is also a football league, a film, a TV show …
    // Accept it only when the headline (or its summary) is clearly about the listed company.
    const ctx = String(title) + ' ' + String(desc || '');
    if (OFF_TOPIC_RE.test(ctx)) return false;                                           // "EPL" + football anywhere → not ours
    return STRONG_CTX_RE.test(ctx) || al.full.some((f) => normTitle(ctx).includes(f)) || (al.industry.length && al.industry.some((k) => (' ' + normTitle(ctx) + ' ').includes(' ' + k + ' ')));
  }
  // for short / acronym names only unmistakable listed-company words count
  const STRONG_CTX_RE = /\b(shares?|stocks?|share price|nse|bse|ltd|limited|crore|market cap|q[1-4] (?:results|profit|net)|fy ?\d{2}|dividend|promoter|target price|brokerage|block deal|sebi)\b|₹|\brs\.? ?\d/i;
  // words that show a headline is about a listed company (shares, results, orders, money)
  const STOCK_CTX_RE = /\b(shares?|stocks?|nse|bse|sensex|nifty|ltd|limited|market cap|results?|earnings|q[1-4]|fy ?\d{2}|quarter|profit|revenue|ebitda|margin|dividend|buyback|bonus|split|order|contract|acquisition|merger|stake|promoter|block deal|ipo|qip|rating|target price|brokerage|crore|cr\b|rs\.?|₹|investors?|shareholders?|board|ceo|cfo|md\b|plant|capacity|capex|sebi)\b/i;
  // topics that are never about a company's business
  const OFF_TOPIC_RE = /\b(premier league|football|soccer|cricket|ipl|match(?:es)?|goal(?:s|keeper)?|striker|midfielder|defender|transfer window|fixtures?|kick-?off|champions league|la liga|serie a|bundesliga|world cup|tournament|innings|wicket|movie|film|box office|trailer|actor|actress|bollywood|hollywood|web series|ott release|song|album|horoscope|zodiac|recipe|wedding)\b|\bvs\.?\s/i;
  const IND_WEAK = new Set(['manufacturers', 'manufacturing', 'services', 'service', 'general', 'specialty', 'diversified', 'regional', 'equipment', 'products', 'other', 'and', 'the', 'application', 'infrastructure', 'distribution', 'management', 'defensive', 'cyclical']);
  const IND_SYN = { auto: ['auto', 'car', 'cars', 'vehicle', 'vehicles', 'ev', 'evs', 'automobile', 'automaker', 'automakers', 'suv'], banks: ['bank', 'banks', 'banking', 'lender', 'lenders'], bank: ['bank', 'banks', 'banking', 'lender', 'lenders'], drug: ['drug', 'drugs', 'pharma', 'pharmaceutical', 'pharmaceuticals', 'medicine'], oil: ['oil', 'crude', 'petroleum', 'refinery', 'refining', 'fuel'], telecom: ['telecom', 'telecommunications', 'mobile', '5g', 'spectrum', 'broadband'], software: ['software', 'saas', 'tech', 'cloud'], information: ['software', 'tech', 'technology', 'digital', 'it services'], semiconductors: ['chip', 'chips', 'semiconductor', 'semiconductors'], insurance: ['insurance', 'insurer', 'insurers'], steel: ['steel'], utilities: ['power', 'electricity', 'utility', 'utilities'], airlines: ['airline', 'airlines', 'flight', 'flights', 'aviation'], tobacco: ['tobacco', 'cigarette', 'cigarettes'], beverages: ['beverage', 'beverages', 'drinks'], cement: ['cement'] };
  function industryKeywords(label) {
    const words = normTitle(label).split(' ').filter((w) => w.length > 1 && !IND_WEAK.has(w));
    const kw = new Set();
    words.forEach((w) => { (IND_SYN[w] || [w, w.replace(/(ies|es|s)$/, '')]).forEach((k) => k.length > 1 && kw.add(k)); });
    return Array.from(kw);
  }
  const isAboutIndustry = (title, kws) => !kws.length || kws.some((k) => (' ' + normTitle(title) + ' ').includes(' ' + k + ' ') || (k.length >= 5 && (' ' + normTitle(title)).includes(' ' + k)));

  // Bing wraps every link: bing.com/news/apiclick.aspx?...&url=<publisher link>. Unwrap to the real article address.
  function realLink(l) {
    try {
      const u = new URL(l);
      if (/(^|\.)bing\.com$/i.test(u.hostname)) {
        const t = u.searchParams.get('url');
        if (t && /^https?:\/\//i.test(t)) return t;
      }
    } catch (e) { /* keep as is */ }
    return l;
  }
  function fixImg(s) {
    s = String(s || '').trim();
    if (!s) return '';
    if (s.startsWith('//')) s = 'https:' + s;
    else if (s.startsWith('/')) s = 'https://www.bing.com' + s;
    return /^https?:\/\//i.test(s) ? s.replace(/^http:\/\//i, 'https://') : '';
  }
  // Bing News RSS -> [{ id, title, link, publisher, time, img }]
  function parseNews(xml) {
    if (!xml || xml.indexOf('<item') < 0) return [];
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (doc.querySelector('parsererror')) return [];
    return Array.from(doc.querySelectorAll('item')).map((it) => {
      const txt = (name, local) => {
        const e = it.getElementsByTagName(name)[0] || (local && it.getElementsByTagNameNS('*', local)[0]);
        return e ? (e.textContent || '').trim() : '';
      };
      const enc = it.getElementsByTagName('enclosure')[0];
      const link = realLink(txt('link'));
      const pub = Date.parse(txt('pubDate'));
      return {
        id: link, title: txt('title'), link, desc: txt('description').replace(/<[^>]+>/g, ' ').slice(0, 400),
        publisher: txt('News:Source', 'Source'),
        time: isFinite(pub) ? pub : 0,
        img: fixImg(txt('News:Image', 'Image') || (enc && enc.getAttribute('url')))
      };
    }).filter((n) => n.title && /^https?:\/\//i.test(n.link));
  }
  // Merge lists, drop duplicates (same link or same headline), newest first
  function mergeNews(lists, exclude) {
    const seen = new Set((exclude || []).flatMap((x) => [x.id, normTitle(x.title)]));
    const out = [];
    for (const it of lists.flat().sort((a, b) => b.time - a.time)) {
      const k = normTitle(it.title);
      if (seen.has(it.id) || seen.has(k)) continue;
      seen.add(it.id); seen.add(k); out.push(it);
    }
    return out;
  }
  const searchNews = (q, sym) =>
    getData(`${BING}?q=${encodeURIComponent(q)}&format=rss&setmkt=${marketOf(sym)}&count=${FETCH_COUNT}&qft=${encodeURIComponent('sortbydate="1"')}`, true).then(parseNews);

  // v20: the screener page the dashboard already loaded (no extra request); Yahoo's profile only if it isn't available
  const profileOf = (sym) => (window.PlutusApp && window.PlutusApp.screenerProfile ? window.PlutusApp.screenerProfile(sym) : Promise.reject(new Error('n/a')))
    .then((p) => { if (!p || !p.name) throw new Error('no screener profile'); return p; })
    .catch(() => yahooProfileOf(sym));
  const yahooProfileOf = (sym) => getData(`${YH}/v10/finance/quoteSummary/${encodeURIComponent(sym)}?modules=price,assetProfile`).then((r) => {
    const s = (r && r.quoteSummary && r.quoteSummary.result && r.quoteSummary.result[0]) || {};
    const pr = s.price || {}, ap = s.assetProfile || {};
    return { name: pr.longName || pr.shortName || '', industry: ap.industry || '', sector: ap.sector || '' };
  });

  // ---- search words ----
  const stripLegal = (n) => String(n || '').replace(/\b(limited|ltd|incorporated|inc|corporation|corp|plc|company|co|pvt|private|llc|ag|nv)\b\.?/gi, ' ').replace(/[.,]+/g, ' ').replace(/\s+/g, ' ').trim();
  // v29: an ambiguous short name is searched with its legal suffix ("EPL Ltd") and sport / film words excluded
  const NEG = '-football -"premier league" -cricket -match -film -movie';
  const companyQuery = (name, sym, amb) => {
    const n = stripLegal(name);
    if (!n) return tickerQuery(sym);
    return amb ? `("${n} Ltd" OR "${n} Limited" OR "${n} shares") ${NEG}` : `"${n}" ${isIndia(sym) ? 'shares' : 'stock'}`;
  };
  // the events a shareholder cares about
  const eventsQuery = (name, sym, amb) => {
    const n = stripLegal(name) || baseTicker(sym);
    return `"${amb ? n + ' Ltd' : n}" (results OR profit OR dividend OR order OR acquisition OR stake OR promoter OR rating OR guidance OR board)${amb ? ' ' + NEG : ''}`;
  };
  const tickerQuery = (sym) => `"${baseTicker(sym)}" ${isIndia(sym) ? 'NSE share price' : 'stock'}`;
  // "Banks - Regional" -> "Banks Regional industry India"
  const industryQuery = (industry, country) => `${industry.replace(/[&\-\u2013\u2014/,]+/g, ' ').replace(/\s+/g, ' ').trim()} industry${country ? ' ' + country : ''}`;

  /* ---------- thumbnails ---------- */
  // Ask the Worker for the article's own picture (og:image). Cached in the browser; "" = none found.
  async function ogImage(link) {
    if (!workerBase()) return '';
    const key = 'plutus:og:' + link;
    try { const c = JSON.parse(sessionStorage.getItem(key)); if (c && typeof c.d === 'string') return c.d; } catch (e) { /* ignore */ }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch(workerBase() + '/?og=' + encodeURIComponent(link), { signal: ctrl.signal });
      if (!res.ok) return '';
      const d = await res.json();
      const img = fixImg(d && d.image);
      try { sessionStorage.setItem(key, JSON.stringify({ d: img })); } catch (e) { /* quota */ }
      return img;
    } catch (e) { return ''; } finally { clearTimeout(timer); }
  }
  const thumbHTML = (src) => `<span class="ni-img"><img src="${esc(src)}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"></span>`;
  // After the list is drawn, add pictures to the rows that came without one
  function backfillThumbs(items) {
    const mySeq = seq;
    items.filter((n) => !n.img && !n.imgTried).forEach(async (n) => {
      n.imgTried = true;
      const img = await ogImage(n.link);
      if (!img || mySeq !== seq) return;
      n.img = img;
      const a = Array.from(document.querySelectorAll('#newsBody a.news-item')).find((el) => el.dataset.id === n.id);
      if (a && !a.querySelector('.ni-img')) a.insertAdjacentHTML('beforeend', thumbHTML(img));
    });
  }

  /* ---------- investor usefulness ----------
     Headlines that explain the business (results, deals, demand, regulation, outlook) rank above
     generic price chatter. Within the same score, the newest headline wins. */
  // v29: what a shareholder acts on, strongest first; generic price chatter and multi-stock lists sink
  const TIER1_RE = /\b(results?|earnings|q[1-4]|quarterly|net profit|profit (?:rises|falls|jumps|drops|up|down)|revenue|ebitda|margins?|guidance|outlook|dividend|record date|buyback|bonus|stock split|rights issue|qip|fund ?rais\w*|acquisition|acquires?|merger|demerger|amalgamation|stake|promoter|pledge|block deal|bulk deal|order (?:win|book|worth|from)|bags?|wins? (?:order|contract)|contract|capex|expansion|new plant|capacity|resign\w*|appoint\w*|ceo|cfo|managing director|rating|upgrade|downgrade|target price|sebi|rbi|penalty|probe|raid|tax demand|litigation|default|insolvency|delist\w*)\b/i;
  const TIER2_RE = /\b(launch\w*|investment|invests?|strategy|plan|demand|exports?|imports?|tariffs?|regulat\w*|polic(?:y|ies)|market share|supply|partnership|joint venture|jv|mou|tie-?up)\b/i;
  const NOISE_RE = /\b(share price today|stock price today|live updates?|live blog|stocks? to (?:buy|watch|sell)|buy or sell|top gainers|top losers|gainers and losers|sensex today|nifty today|market (?:live|today|wrap|close)|\d+ stocks|these stocks|multibagger|penny stocks?|horoscope)\b/i;
  const usefulness = (n) => (TIER1_RE.test(n.title) ? 4 : TIER2_RE.test(n.title) ? 2 : 0) - (NOISE_RE.test(n.title) ? 5 : 0)
    - (Date.now() - n.time > 45 * 864e5 ? 2 : 0);                                     // older than ~6 weeks: less useful
  const bestOf = (list, n) => list.filter((x) => usefulness(x) > -4).sort((a, b) => usefulness(b) - usefulness(a) || b.time - a.time).slice(0, Math.max(0, n)).sort((a, b) => b.time - a.time);


  /* ---------- v66: company events and exchange filings ----------
     Every filing and headline is sorted into the event a shareholder acts on (takeover, bonus, split, big order,
     regulatory action, credit rating …). Filings and corporate actions come from NSE / BSE through the Worker (?corp=). */
  // [key, label, must match, must NOT match]. Checked in this order, so an authority's order or penalty is
  // "Regulatory" before it can ever be read as a business "Big order".
  const AUTH = 'sebi|rbi\\b|epfo|esic|provident fund|pf (?:dues|violations?|authorit\\w*)|gst\\w*|cgst|sgst|igst|dggi|customs|excise|income[- ]tax|it department|tax (?:authorit\\w*|department|officer)|commissioner|assessing officer|enforcement directorate|\\bed\\b|cbi\\b|serious fraud|sfio|mca\\b|registrar of companies|\\broc\\b|nclt|nclat|drt\\b|itat|cestat|tribunal|high court|supreme court|district court|court|ngt\\b|green tribunal|pollution control board|\\bpcb\\b|cpcb|fssai|cdsco|usfda|us fda|\\bfda\\b|ema\\b|mhra|dgca|trai\\b|cci\\b|competition commission|irdai|pfrda|nhb\\b|stock exchanges?|\\bnse\\b|\\bbse\\b|labour (?:department|commissioner)|municipal|state government|central government|ministry|regulator\\w*|authorit(?:y|ies)';
  const PENAL = 'penalt\\w*|fined?\\b|fines\\b|show[- ]cause|demand notice|demand order|tax demand|(?:show[- ]cause|demand|tax|gst|legal|recovery|penalty|attachment|winding[- ]up|insolvency) notices?|summons|violat\\w*|non[- ]compliance|contravention|lapse\\w*|default\\w*|irregularit\\w*|fraud\\w*|probe\\w*|investigat\\w*|raid\\w*|search(?:es)? (?:by|at|operation\\w*)|seiz\\w*|attach(?:ment|ed)\\b|ban(?:s|ned)?|banning|debar\\w*|cancel\\w* (?:licen[cs]e|registration)|warning letter|import alert|form 483|(?:483|inspection) observations?|adjudicat\\w*|levied|impos(?:es|ed|ition)|actions?\\(?s?\\)? initiated|orders? passed|environmental compensation|recovery (?:order|proceedings)|litigation|lawsuit|sued|petition|arbitral award against|refund order|assessment order|compounding';
  const REG_RE = new RegExp(`\\b(?:${PENAL})\\b|\\b(?:${AUTH})\\b[^.]{0,60}\\b(?:order|notice|action|demand|directs?|direction|ruling|rules?|verdict|judg\\w*|hearing|case|letter|inspection|audit|clearance denied|suspen\\w*)\\b|\\b(?:order|notice|action|demand)\\b[^.]{0,40}\\b(?:by|from|of|under)\\s+(?:the\\s+)?(?:${AUTH})\\b`, 'i');
  const BROKER = /\b(buy|sell|hold|accumulate|reduce|overweight|underweight|neutral|outperform|underperform|target price|price target|brokerage|jefferies|morgan stanley|goldman|citi\w*|nomura|clsa|macquarie|bernstein|ubs|hsbc|jp ?morgan|motilal|kotak institutional|icici securities|emkay|nuvama|investec)\b/i;
  const EVENTS = [
    ['reg', 'Regulatory', REG_RE, /\b(?:no|nil) (?:penalty|demand|notice)|\bwithout any penalty\b/i],
    ['rating', 'Credit rating', /\b(credit rating|crisil|icra\b|care ratings|careedge|care edge|india ratings|ind-ra|brickwork|acuit[eé]|infomerics|rating (?:reaffirm\w*|upgrad\w*|downgrad\w*|revis\w*|assign\w*|withdraw\w*)|reaffirm\w* (?:the |its )?(?:credit )?rating|outlook (?:revised|changed) to (?:stable|positive|negative))\b/i, BROKER],
    ['take', 'Takeover / M&A', /\b(take-?over|open offer|acqui(?:res?|red|ring|sition)\b|merger|merges? with|amalgamat\w*|de-?merger|scheme of arrangement|substantial acquisition|slump sale|divest\w*|stake sale|sells? (?:its |entire |majority )?stake|buys? (?:a |majority |controlling )?stake)/i, /\b(land acquisition|talent acquisition|customer acquisition|user acquisition|acquisition cost|acquire[sd]? (?:land|customers|users|talent|skills|a plot)|spectrum)\b/i],
    ['bonus', 'Bonus', /\b(bonus (?:issue|shares?|ratio|equity)|\d+\s*:\s*\d+ bonus|bonus of \d|issue of bonus|record date for bonus)\b/i, /\b(employee|staff|performance|festive|diwali|annual|retention|joining|signing)\s+bonus\b/i],
    ['split', 'Split', /\b(stock split|share split|split (?:of|in) (?:the )?(?:equity )?shares?|sub-?division of (?:equity )?shares?|face value split|splits? (?:its )?shares?)\b/i],
    ['buyback', 'Buyback', /\bbuy-?back\b/i],
    ['div', 'Dividend', /\b(dividend)\b/i, /\bdividend (?:distribution tax|stripping)\b/i],
    ['order', 'Big order', /\b(orders? (?:win|wins|worth|valued|inflows?|received|from)|(?:wins?|won|bags?|bagged|secures?|secured|lands?|landed)\b[^.]{0,40}\b(?:orders?|contracts?|projects?|deals?)\b|bags?|bagged|bagging|wins? (?:an? )?(?:new |fresh |large |big |major )?(?:orders?|contracts?|deals?|projects?)|secures? (?:an? )?(?:new |fresh |large |major )?(?:orders?|contracts?|deals?|projects?)|lands? (?:an? )?(?:order|contract|deal)|letter of (?:award|intent|acceptance)|\bloa\b|award(?:ed)? (?:of )?(?:an? )?(?:contract|order|work|project)|receipt of (?:an? )?(?:new )?(?:order|contract|work order|purchase order)|purchase orders?|work orders?|contract (?:worth|valued|from|for)|deal worth|l1 bidder|lowest bidder)\b/i, null, 'order'],
    ['fund', 'Fund raise', /\b(qip|qualified institutions? placement|rights issue|preferential (?:issue|allotment)|ncds?|non-convertible debentures?|fund ?rais\w*|raises? (?:rs|₹|\$|inr)?\s?[\d,.]+\s*(?:crore|cr|bn|billion|million|mn)|raise funds|warrants)\b/i, /\b(award|scholarship|charity|donat\w*)\b/i],
    ['results', 'Results', /\b(financial results|quarterly results|q[1-4] (?:results|profit|net|earnings|revenue)|results for the (?:quarter|year)|(?:un)?audited (?:standalone|consolidated|financial)|net profit (?:rises|falls|jumps|drops|up|down|grows|declines))\b/i],
    ['stake', 'Promoter / stake', /\b(promoters? (?:sell|sells|sold|buy|buys|bought|raise|raises|cut|cuts|pledge\w*|stake|holding|offload\w*)|pledge\w*|block deals?|bulk deals?|sast|insider trading|stake (?:hike|cut|increase|decrease))\b/i],
    ['mgmt', 'Management', /\b(resign\w*|appoint\w*|cessation|re-?appoint\w*|steps? down|chief executive|ceo|cfo|coo|managing director|key managerial|whole[- ]time director)\b/i, /\b(auditor|scrutini[sz]er|registrar|rta|secretarial audit|cost auditor|internal auditor|appointment of (?:an? )?(?:agency|consultant|merchant banker|lead manager))\b/i]
  ];
  // a "Big order" must read like a business win and be worth something: never an authority's order, and not a few lakh
  function bigOrder(txt, skipReg) {
    if ((!skipReg && REG_RE.test(txt)) || /\b(court|tribunal|authorit\w*|department|commissioner|regulator\w*|government order|stay order|gag order)\b/i.test(txt)) return false;
    const lakh = /\b[\d,.]+\s*(?:lakh|lac)s?\b/i.test(txt), big = /\b[\d,.]+\s*(?:crore|cr|bn|billion|million|mn)\b/i.test(txt);
    return !(lakh && !big);
  }
  const ROUTINE_RE = /\b(trading window|newspaper (?:publication|advertisement)|publication of|loss of share certificates?|duplicate share|issue of duplicate|regulation 74|74 ?\(5\)|compliance certificate|certificate under regulation|analysts?(?: ?\/ ?institutional investors?)? meet|investor meet|schedule of (?:analyst|investor)|conference call (?:intimation|schedule)|clarification|esops?|esos|employee stock|change in rta|iepf|regulation 31|investor complaints|shareholding pattern|postal ballot|record date for (?:interest|payment of interest)|interest payment|redemption of (?:commercial paper|cp)|commercial paper|loss of certificate|updates? on (?:esop|allotment of equity shares under esop)|structured digital database|sdd compliance)\b/i;
  const PENAL_RE = new RegExp(`\\b(?:${PENAL})\\b`, 'i');
  const ENFORCER_RE = /\b(tax|gst\w*|cgst|dggi|customs|excise|epfo|esic|provident fund|pf\b|court|tribunal|nclt|nclat|itat|cestat|sebi|rbi|commissioner|enforcement directorate|\bed\b|cbi|sfio|fda|regulator\w*|ngt|pollution|competition commission|\bcci\b|stay|labour)\b/i;
  const isBusinessOrder = (txt) => EVENTS[7][2].test(txt) && bigOrder(txt, true) && !PENAL_RE.test(txt) && !ENFORCER_RE.test(txt) && /\b[\d,.]+\s*(?:crore|cr|bn|billion|million|mn)\b/i.test(txt);
  const eventOf = (txt) => {
    if (isBusinessOrder(txt)) return { k: 'order', label: 'Big order' };
    const e = EVENTS.find(([, , yes, no, extra]) => yes.test(txt) && !(no && no.test(txt)) && !(extra === 'order' && !bigOrder(txt)));
    return e ? { k: e[0], label: e[1] } : null;
  };
  const ACT_TAG = (s) => (/bonus/i.test(s) ? ['bonus', 'Bonus'] : /split|sub-?division/i.test(s) ? ['split', 'Split'] : /buy-?back/i.test(s) ? ['buyback', 'Buyback'] : /rights/i.test(s) ? ['fund', 'Rights issue'] : /dividend/i.test(s) ? ['div', 'Dividend'] : /amalgamat|demerger|scheme/i.test(s) ? ['take', 'Scheme'] : ['div', 'Corporate action']);
  async function fetchCorp(sym, bse) {
    if (!workerBase()) throw new Error('no worker');
    const key = 'plutus:corp:' + sym;
    try { const c = JSON.parse(sessionStorage.getItem(key)); if (c && Date.now() - c.t < CACHE_MS) return c.d; } catch (e) { /* ignore */ }
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const r = await fetch(`${workerBase()}/?corp=${encodeURIComponent(baseTicker(sym))}${bse ? '&bse=' + bse : ''}`, { signal: ctrl.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      try { sessionStorage.setItem(key, JSON.stringify({ t: Date.now(), d })); } catch (e) { /* quota */ }
      return d;
    } finally { clearTimeout(timer); }
  }
  // headlines about takeovers, orders, ratings, regulators … (a third company search)
  const eventNewsQuery = (name, sym, amb) => {
    const n = stripLegal(name) || baseTicker(sym);
    return `"${amb ? n + ' Ltd' : n}" (takeover OR "open offer" OR acquisition OR merger OR bonus OR "stock split" OR buyback OR "bags order" OR "order worth" OR SEBI OR penalty OR raid OR CRISIL OR ICRA OR "credit rating" OR downgrade)${amb ? ' ' + NEG : ''}`;
  };

  /* ---------- display ---------- */
  function ago(ms) {
    if (!ms) return '';
    const s = Math.max(0, (Date.now() - ms) / 1000);
    if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    if (s < 7 * 86400) return Math.round(s / 86400) + ' d ago';
    return new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
  }
  const fmtDay = (ms) => (ms ? new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '');
  const itemHTML = (n) => `<li><a class="news-item" data-id="${esc(n.id)}" href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">
      <span class="ni-txt"><span class="ni-title">${esc(n.title)}</span>
        <span class="ni-meta">${n.ev ? `<span class="ni-tag ni-ev ni-ev-${n.ev.k}">${esc(n.ev.label)}</span>` : n.filing ? '<span class="ni-tag ni-tag-co">Announcement</span>' : `<span class="ni-tag ni-tag-${n.kind}">${n.kind === 'co' ? 'Company' : 'Industry'}</span>`}${n.filing ? `<span class="ni-pub">${esc(n.filing)} filing</span>` : n.publisher ? `<span class="ni-pub">${esc(n.publisher)}</span>` : ''}${n.time ? `<span class="ni-time">${esc(ago(n.time))}</span>` : ''}</span></span>
      ${n.img ? thumbHTML(n.img) : ''}
    </a></li>`;
  const actHTML = (a) => { const [k, label] = ACT_TAG(a.subject), up = a.t > Date.now() - 864e5;
    return `<li class="na-row"><span class="ni-tag ni-ev ni-ev-${k}">${esc(label)}</span><span class="na-txt">${esc(a.subject)}</span><span class="na-date">${up ? '<b class="na-up">Upcoming</b> · ' : ''}ex-date ${esc(fmtDay(a.t))}</span></li>`; };
  const skelItems = (n) => Array.from({ length: Math.max(0, n) }, () => '<li class="news-skel"><span></span><span></span></li>').join('');
  // v66: the sidebar keeps everything it found; the chips choose what is shown
  const S = { acts: [], events: [], filings: [], routine: 0, heads: [], filter: 'all', showRoutine: false, allRoutine: [], note: '', retry: false, filingsLink: '' };
  function render(items, pending, note, retry) { // loading state / headlines-only fallback (kept for older callers)
    S.heads = items; S.note = note || ''; S.retry = !!retry;
    if (pending) { const body = $('#newsBody'); if (body) body.innerHTML = `<ul class="news-list">${skelItems(pending)}</ul>`; return; }
    draw();
  }
  function draw() {
    const body = $('#newsBody'); if (!body) return;
    const f = S.filter, fil = S.showRoutine ? S.filings.concat(S.allRoutine).sort((a, b) => b.time - a.time) : S.filings;
    const inEv = new Set(S.events.map((x) => x.id));
    const annAll = fil.filter((x) => !inEv.has(x.id));
    const n = { events: S.events.length + S.acts.length, filings: S.filings.length, news: S.heads.length };
    const chip = (k, label, c) => `<button type="button" class="nf-chip${f === k ? ' on' : ''}" data-nf="${k}" aria-pressed="${f === k}">${label}${c != null ? `<span>${c}</span>` : ''}</button>`;
    const sec = (title, inner, extra) => (inner ? `<h3 class="nb-h">${title}${extra || ''}</h3>${inner}` : '');
    const ul = (arr, fn) => (arr.length ? `<ul class="news-list">${arr.map(fn).join('')}</ul>` : '');
    const acts = S.acts.length ? `<ul class="na-list">${S.acts.map(actHTML).join('')}</ul>` : '';
    const more = S.filingsLink ? ` <a class="nb-all" href="${esc(S.filingsLink)}" target="_blank" rel="noopener noreferrer">All ↗</a>` : '';
    let html = `<div class="nf-chips" role="group" aria-label="Show">${chip('all', 'All')}${chip('events', 'Events', n.events)}${chip('filings', 'Filings', n.filings)}${chip('news', 'News', n.news)}</div>`;
    if (f === 'all') html += sec('Corporate actions', acts) + sec('Key events', ul(S.events.slice(0, 8), itemHTML)) + sec('Announcements', ul(annAll.slice(0, 6), itemHTML), more) + sec('Headlines', ul(S.heads, itemHTML));
    else if (f === 'events') html += sec('Corporate actions', acts) + sec('Key events', ul(S.events, itemHTML)) || '';
    else if (f === 'filings') html += sec('Company announcements', ul(fil.slice(0, 40), itemHTML), more) + (S.routine ? `<button type="button" class="nb-routine" data-routine="1">${S.showRoutine ? 'Hide' : 'Show'} routine filings (${S.routine})</button>` : '');
    else html += sec('Headlines', ul(S.heads, itemHTML));
    const empty = { events: 'No takeovers, bonus issues, splits, big orders, regulatory actions or rating changes in the last 3 months.', filings: S.filingsErr ? 'Exchange filings couldn’t be loaded right now.' : 'No company announcements in the last 3 months.', news: 'No recent headlines found.' };
    if (f !== 'all' && !/news-item|na-row/.test(html)) html += `<p class="news-empty">${esc(empty[f])}</p>`;
    if (f === 'all' && S.note) html += `<p class="news-empty">${esc(S.note)}</p>`;
    if (S.retry && (f === 'all' || f === 'news')) html += '<button type="button" class="news-retry" data-retry="1">Try again</button>';
    body.innerHTML = html;
    const cnt = $('#newsCount'); if (cnt) { const t = S.events.length + S.heads.length; cnt.textContent = t ? String(t) : ''; syncRailH(); }
    backfillThumbs(S.heads.concat(S.events.filter((x) => !x.filing)));
  }
  function setSub(text) { const el = $('#newsSub'); if (el) el.textContent = text || ''; }

  /* ---------- controller ---------- */
  let seq = 0, current = '';
  async function load(sym) {
    const my = ++seq; current = sym;
    Object.assign(S, { acts: [], events: [], filings: [], routine: 0, allRoutine: [], heads: [], showRoutine: false, filter: 'all', note: '', retry: false });
    if (!$('#newsBody')) return;
    if (!/\.(NS|BO)$/i.test(sym)) { render([], 0); setSub(''); return; }   // v20: Indian stocks only
    const country = listingCountry(sym);
    setSub(sym);
    render([], TOTAL);
    // the company name (from the Yahoo profile) makes a much better news search than the ticker
    const p = await profileOf(sym).catch(() => ({ name: '', industry: '', sector: '' }));
    if (my !== seq) return;
    const coName = p.name || sym;
    const label = p.industry || p.sector;
    setSub(coName);
    const alias = companyAliases(p.name, sym);
    alias.industry = label ? industryKeywords(label).filter((k) => k.length >= 4) : [];
    const recent = (n) => !n.time || Date.now() - n.time < 120 * 864e5;               // nothing older than ~4 months
    const onCo = (list) => list.filter((n) => recent(n) && isAboutCompany(n.title, alias, n.desc));
    const onInd = (list, lbl) => { const k = industryKeywords(lbl); return list.filter((n) => recent(n) && !OFF_TOPIC_RE.test(n.title) && isAboutIndustry(n.title, k)); };

    // company headlines (a candidate pool, trimmed below)
    const companyTask = (async () => {
      let list = [], failed = false;
      // two searches side by side: the company itself, and the company + the events shareholders care about
      const [a, b, c] = await Promise.allSettled([searchNews(companyQuery(p.name, sym, alias.ambiguous), sym), searchNews(eventsQuery(p.name, sym, alias.ambiguous), sym), searchNews(eventNewsQuery(p.name, sym, alias.ambiguous), sym)]);
      if (a.status === 'rejected' && b.status === 'rejected' && c.status === 'rejected') failed = true;
      list = mergeNews([a, b, c].map((r) => (r.status === 'fulfilled' ? onCo(r.value) : [])));
      if (list.length < PER_SIDE + 3) { // thin coverage: top up with a ticker search
        try { list = mergeNews([list, onCo(await searchNews(tickerQuery(sym), sym))]); failed = false; } catch (e) { /* keep what we have */ }
      }
      return { list, failed };
    })();

    // industry / sector headlines (a candidate pool, trimmed below)
    const industryTask = (async () => {
      if (!label) return { list: [], failed: false, shown: '', none: true };
      let lists = [], failed = false, shown = label;
      try { lists.push(onInd(await searchNews(industryQuery(label, country), sym), label)); } catch (e) { failed = true; }
      if (!lists.flat().length && p.industry && p.sector) { // nothing for the exact industry: widen to the sector
        try { lists = [onInd(await searchNews(industryQuery(p.sector, country), sym), p.sector)]; shown = p.sector; failed = false; } catch (e) { /* keep failed flag */ }
      }
      return { list: mergeNews(lists), failed, shown };
    })();

    // v66: exchange filings and corporate actions, side by side with the news searches
    const corpTask = fetchCorp(sym, p.bse).catch(() => null);
    const [co, ind, corp] = await Promise.all([companyTask, industryTask, corpTask]);
    if (my !== seq) return;

    // filings: drop routine ones (kept behind a switch), tag each with its event
    const ann = (corp && corp.ann) || [], src = corp ? corp.src : '';
    const filings = [], routine = [];
    ann.forEach((a) => {
      const txt = `${a.title} ${a.cat}`, item = { id: 'f:' + a.t + ':' + a.title.slice(0, 40), title: a.title, link: a.url || `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(baseTicker(sym))}`, time: a.t, filing: src, ev: eventOf(txt) };
      (ROUTINE_RE.test(txt) && !(item.ev && /^(take|reg|rating|bonus|split|buyback|order)$/.test(item.ev.k)) ? routine : filings).push(item);
    });
    // headlines that are company events move out of "Headlines" into "Key events"
    const BIG = /^(take|reg|rating|bonus|split|buyback|order|fund|stake)$/;
    const coEv = co.list.map((x) => ({ ...x, kind: 'co', ev: eventOf(x.title) })).filter((x) => x.ev && BIG.test(x.ev.k));
    const evIds = new Set(coEv.map((x) => x.id));
    co.list = co.list.filter((x) => !evIds.has(x.id));
    // key events: filings first (the primary source), then news; one per event type per day
    // the same event reported by a filing and by the press (or twice in a few days) is shown once, the filing preferred
    const events = [];
    filings.filter((x) => x.ev).concat(coEv).forEach((x) => {
      if (events.some((y) => y.ev.k === x.ev.k && Math.abs(y.time - x.time) < 4 * 864e5)) return;
      events.push(x);
    });
    events.sort((a, b) => b.time - a.time);
    // corporate actions in the last year and anything coming up
    const acts = ((corp && corp.acts) || []).filter((a) => a.t && a.t > Date.now() - 365 * 864e5).sort((a, b) => b.t - a.t).slice(0, 6);
    Object.assign(S, { acts, events: events.slice(0, 20), filings, routine: routine.length, allRoutine: routine, showRoutine: false, filingsErr: !corp,
      filingsLink: src === 'BSE' && p.bse ? `https://www.bseindia.com/stock-share-price/x/${encodeURIComponent(baseTicker(sym).toLowerCase())}/${p.bse}/corp-announcements/` : `https://www.nseindia.com/get-quotes/equity?symbol=${encodeURIComponent(baseTicker(sym))}` });

    // up to 5 each; if one side is short, the other fills the gap (never more than 10 in total)
    const indPool = mergeNews([ind.list], co.list);
    let coN = Math.min(PER_SIDE, co.list.length);
    let indN = Math.min(PER_SIDE, indPool.length);
    if (coN < PER_SIDE) indN = Math.min(indPool.length, TOTAL - coN);
    else if (indN < PER_SIDE) coN = Math.min(co.list.length, TOTAL - indN);
    const coItems = bestOf(co.list, coN).map((x) => ({ ...x, kind: 'co' }));
    const indItems = bestOf(indPool, indN).map((x) => ({ ...x, kind: 'ind' }));
    const all = coItems.concat(indItems).slice(0, TOTAL); // company headlines first, then industry

    if (indItems.length) setSub(`${coName} + ${ind.shown} industry${country ? ' \u00b7 ' + country : ''}`);
    const failed = co.failed || ind.failed;
    let note = '';
    if (!all.length) note = failed ? 'News is unavailable right now.' : 'No recent headlines found.';
    else if (ind.none) note = 'Industry information isn\u2019t available, so only company headlines are shown.';
    else if (failed && all.length < TOTAL) note = 'Some headlines couldn\u2019t be loaded.';
    render(all, 0, note, failed && all.length < TOTAL);
  }

  /* ---------- collapse (wide screens only) ----------
     On desktop / laptop widths the news is a sidebar. It starts COLLAPSED to a slim rail so the dashboard gets
     nearly the whole screen; the rail (or the » button in the header) opens / closes it. The choice holds while
     moving between stocks, and every new visit starts collapsed again. Below that width the news simply sits under
     the content and these controls are hidden by css/news.css. */
  const CHEV_L = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 6l-6 6 6 6"/></svg>';
  const CHEV_R = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 6l6 6-6 6"/></svg>';
  let collapsed = true;
  const wideNews = () => !!(window.matchMedia && window.matchMedia('(min-width: 1280px)').matches);
  // v16: the box's height is animated too (rail height <-> full height), together with the column width
  function syncRailH() {
    const side = $('#newsSide'), rail = $('#newsRail'); if (!side || !rail) return;
    if (collapsed && wideNews()) side.style.height = rail.offsetHeight + 'px'; else if (!side.dataset.anim) side.style.height = '';
  }
  function setCollapsed(on, focus) {
    const was = collapsed; collapsed = on;
    const view = $('#viewDash'), rail = $('#newsRail'), btn = $('#newsCollapse'), side = $('#newsSide');
    const animate = side && rail && was !== on && wideNews() && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const from = animate ? side.getBoundingClientRect().height : 0;
    if (view) view.classList.toggle('news-collapsed', on);
    if (rail) rail.setAttribute('aria-expanded', on ? 'false' : 'true');
    if (btn) btn.setAttribute('aria-expanded', on ? 'false' : 'true');
    if (animate) {
      let to;
      if (on) to = rail.offsetHeight;
      else { side.style.height = ''; to = side.getBoundingClientRect().height; }
      side.dataset.anim = '1';
      side.style.height = from + 'px';
      void side.offsetHeight;                       // start from the current height
      side.style.height = to + 'px';
      clearTimeout(setCollapsed.tm);
      setCollapsed.tm = setTimeout(() => { delete side.dataset.anim; syncRailH(); }, 560);
    } else syncRailH();
    if (focus) { const t = on ? rail : btn; if (t) t.focus({ preventScroll: true }); }
  }
  if (window.matchMedia) { const mq = window.matchMedia('(min-width: 1280px)'); (mq.addEventListener ? mq.addEventListener('change', syncRailH) : mq.addListener(syncRailH)); }

  /* ---------- mount + routing ---------- */
  function mount() {
    const view = $('#viewDash');
    if (!view || $('#newsSide')) return;
    view.classList.add('has-news');
    view.insertAdjacentHTML('beforeend', `<aside class="news" id="newsSide" aria-label="Latest in news">
        <button type="button" class="news-rail" id="newsRail" aria-controls="newsSide" aria-expanded="false" aria-label="Show latest news" title="Show latest news">
          <span class="nr-ico">${CHEV_L}</span><span class="news-dot" aria-hidden="true"></span><span class="nr-label">Latest In News</span><span class="nr-count" id="newsCount"></span>
        </button>
        <div class="news-head"><span class="news-dot" aria-hidden="true"></span><h2>Latest In News</h2>
          <button type="button" class="news-collapse" id="newsCollapse" aria-controls="newsSide" aria-expanded="false" aria-label="Hide news" title="Hide news">${CHEV_R}</button></div>
        <p class="news-sub" id="newsSub"></p>
        <div class="news-body" id="newsBody"></div>
      </aside>`);
    setCollapsed(collapsed);
    $('#newsRail').addEventListener('click', () => setCollapsed(false, true));
    $('#newsCollapse').addEventListener('click', () => setCollapsed(true, true));
    $('#newsSide').addEventListener('click', (e) => {
      if (e.target.closest('[data-retry]') && current) { load(current); return; }
      const c = e.target.closest('[data-nf]'); if (c) { S.filter = c.dataset.nf; draw(); return; }
      if (e.target.closest('[data-routine]')) { S.showRoutine = !S.showRoutine; draw(); }
    });
    // broken thumbnails: just remove the picture
    $('#newsSide').addEventListener('error', (e) => { if (e.target instanceof HTMLImageElement) { const w = e.target.closest('.ni-img'); if (w) w.remove(); } }, true);
  }
  function route() {
    const m = location.hash.match(/^#\/s\/(.+)$/);
    if (!m) { seq++; current = ''; return; }
    load(decodeURIComponent(m[1]).toUpperCase());
  }
  function init() { mount(); window.addEventListener('hashchange', route); route(); }
  // v68: the sidebar as plain text for Talk to Plutus (the live voice guide gets it as facts, newest first)
  window.PlutusNews = {
    brief(max) {
      const line = (n) => `- ${fmtDay(n.time)}: ${n.ev ? '[' + n.ev.label + '] ' : n.filing ? '[' + n.filing + ' filing] ' : ''}${n.title}${n.publisher && !n.filing ? ' (' + n.publisher + ')' : ''}`;
      const ev = new Set(S.events.map((x) => x.id));
      const out = S.acts.map((a) => `- ${fmtDay(a.t)}: [Corporate action] ${a.subject}${a.t > Date.now() ? ' (upcoming, ex-date)' : ' (ex-date)'}`)
        .concat(S.events.slice(0, 10).map(line), S.filings.filter((x) => !ev.has(x.id)).slice(0, 8).map(line), S.heads.slice(0, 8).map(line));
      return out.join('\n').slice(0, max || 2500);
    }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
