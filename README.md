## PLUTUS — Your AI Stock Analysis Companion

A futuristic dashboard (light mode by default, dark mode one tap away) that turns Yahoo Finance data into plain-English, gamified insights. **Facts only — no buy/sell/hold calls.** Fully responsive for desktop, tablet and mobile.

### Dashboard sections (in order)
- **About the Company** — business summary (justified, with Read more), sector, industry, HQ, website
- **Health Scan** — 0–100 score ring, six power stats
- **Key Numbers** — 12 KPI cards in 3 clickable categories of 4, full width (Growth & Profit, Value & Returns, Safety & Cash) with tap/hover explanations
- **Trajectory** — price (1Y/5Y), P/E history and Yearly/Quarterly business charts
- **Shareholding Pattern** — a crowd of 100 people (1 person = 1% of shares; a circle on phones) coloured by holder type, the change since the previous filing, and the biggest institutional and mutual-fund holders (Yahoo Finance)
- **Peer Arena** — companies from the **same industry**, medals, head-to-head chart and comparison table
- **Strengths & Weaknesses** — plain-English facts, including "VS INDUSTRY" items

The home page's **Try** chips are 3 Indian (Reliance, TCS, HDFC Bank) and 3 US (Apple, Microsoft, NVIDIA) companies. Search favours Indian listings (NSE, then BSE), marked with an IN tag, and matches on the **company name** (not the ticker).

### What changed in v134 — fund search, stress test on phones, screener spacing
- **Add a mutual fund** now searches a list of every live scheme in the browser, so it finds funds even with typos ("paarg parikh"), missing spaces ("midcap", "paragparikh"), short forms (PPFAS, ABSL, ICICI Pru, dir / reg / gr) and old names (Axis Bluechip → Axis Large Cap, Reliance → Nippon India, IDFC → Bandhan, Franklin Prima → Franklin India Mid Cap). Direct · Growth plans come first unless you type "regular" or "IDCW".
- The list lives in `data/risk/mf-schemes.json` and is refreshed by the **Build stress test data** workflow (`scripts/build_mf_index.py`). Until that file exists, the page builds the list once from mfapi.in through the Worker and keeps it for a week.
- Stress test on phones: Import CSV · Add a mutual fund · Sample portfolio no longer overlap; they're a row of three buttons.
- Screener: more space above **Show more** under the ready-made screens (it was touching the cards on phones).

### What changed in v133 — desktop answers like the phone
- **Why desktop differed:** on a phone the browser asks for the microphone with a big pop-up, so the live guide (Gemini Live) starts and answers at once, out loud. On a desktop the mic prompt is small, often blocked or never answered, so the live line failed (or waited up to 45 s) and typed questions went to the older document-only answer path instead — a different, slower answer.
- **Now:** if there's no microphone (blocked, none plugged in, or the prompt not answered), the live conversation still goes ahead without it (`allowNoMic` in `js/talk.js`): typed questions go to the same live guide, which answers out loud, exactly as on the phone. The panel says "Ready — type below". Typing while the mic prompt is still waiting stops the wait at once (`skipMic()`), and a question typed while the line is still opening waits for it (up to 20 s) instead of going to the older path.
- Cache `plutus-v166`, assets `?v=166`.

### What changed in v132 — the burst of noise after the voice
- Measured on the live Worker: the welcome clip ("Hi, how can I help?", 1.37 s) ended with about 0.2 s of clipped, full-scale noise after the last word — Gemini's text-to-speech sometimes adds this, and the live voice can too. That was the strange sound once Plutus stopped talking.
- **Worker (/speak answers and the welcome clips):** `trimPcm()` now cuts any full-scale, hiss-like burst (peak ≥ 30,500 with a high zero-crossing rate) off the end before trimming silence and fading. Cached welcome clips move to `live-clip/v6/`. **Needs the Worker redeployed.**
- **Live voice (`js/talk.js`):** each audio chunk is checked in 20 ms windows and any such burst is silenced (`quietBursts()`); speech never reaches full scale with that much hiss, so it is untouched.
- Cache `plutus-v165`, assets `?v=165`.

### What changed in v131 — no noise after the voice finishes
- **Live voice (Talk to Plutus):** everything the guide says now plays through one gain node that fades out over the last 30 ms of each answer (`fadeOutEnd()` in `js/talk.js`), so the last stretch no longer stops mid-wave with a click or burst. The audio decoder also carries a spare byte from one chunk to the next: a chunk with an odd number of bytes used to shift every later sample by one byte, which plays as loud noise.
- **Spoken answers and the welcome (Worker /speak and /live-clip):** each clip now has a 15 ms fade at both ends (`trimPcm()`), and the cached welcome clips move to `live-clip/v5/`. **Needs the Worker redeployed.**
- Cache `plutus-v164`, assets `?v=164`.

### What changed in v130
- "from the company’s filings" removed from the page: the statement headers now read "Consolidated figures in ₹ crore", the Business Model footnote reads "… reported figures", the shareholding note "source: screener.in." and the Efficiency & Returns source "screener.in".
- Cache `plutus-v163`, assets `?v=163`.

### What changed in v129 — the voice no longer reads its own instructions
- Ask Plutus's opening words ("Hi, how can I help?") and spoken answers were made with the speaking style written in front of the words ("Say this warmly and clearly, at a natural unhurried pace … as a well-educated Indian speaker would:"). The newer Gemini TTS models (gemini-3.8-flash-tts and lite) speak every word they are given, so visitors heard that instruction as the opening line.
- Now the words to speak are the only text sent; the style goes in `systemInstruction` (`ttsBodies()` in `worker/worker.js`), and a model that refuses that gets the plain words alone. Only the 2.5 preview TTS models, which treat a leading instruction as direction, still get it in the text. Same change in `scripts/live_clips.py` (the welcome-clip GitHub Action).
- The Worker's cached welcome clips move to `live-clip/v4/`, so the old clips with the instruction spoken are never served again. **Needs the Worker redeployed.**
- Cache `plutus-v162`, assets `?v=162`.

### What changed in v128 — Ask Plutus reads the stock page
- **Ask Plutus now answers from everything on the stock page**, not only the annual report and con calls. Each question is matched against passages built fresh from the page (`PlutusApp.pageFacts()` in `js/app.js`): every Key Numbers card (value, note, industry median, what it means), every Business Metrics card (value, period, change, source quote), each Efficiency & Returns ratio year by year, every line of the Profit & Loss / Balance Sheet / Cash Flows tables, shareholding, peers, strengths & weaknesses, trajectory and the business model. Up to 4 matching page passages go first, then the report and con-call passages (16 in all).
- The Worker's answer rules treat "Stock page" passages as valid sources ("the stock page"), and the "excerpts don't explain this" reply is used only when nothing, page included, covers the question. **Needs the Worker redeployed** for this rule (without it, page passages are still sent but the old wording may appear).
- Talk to Plutus (live voice) gets the page's Key Numbers, Business Metrics and Efficiency & Returns in its brief.
- Sources under an answer say "This stock page" for page passages. Question box: "Ask about this stock, its annual report or con calls…".
- Cache `plutus-v161`, assets `?v=161`.

### What changed in v127
- **Statement tables stay even:** screener.in puts a line's explanation in a hidden tooltip inside the label (e.g. "CFO/EBITDA" + "Share of operating profit converting into cash: CFO (before tax) / Operating Profit"). Plutus was reading both as the label, so the long label widened the first column and pushed the years out of line. Now the label is just "CFO/EBITDA", with an (i) that shows screener's explanation on hover / tap.
- The line-item column has a fixed width (220 px; 150 px on phones) in all three tables, so the years line up from table to table and a long label wraps instead of stretching the column.
- Lines screener adds under a statement (Free Cash Flow, CFO/EBITDA) are shown in muted italics, as screener shows them.
- Cache `plutus-v160`, assets `?v=160`.

### What changed in v126 — statements laid out like screener.in
- The Income Statement / Balance Sheet / Cash Flow panels (v125) are replaced, for every company with screener.in data, by **Profit & Loss, Balance Sheet and Cash Flows tables laid out the way screener.in shows them**: every year as a column (FY15 onwards, plus TTM, and the latest half-year balance sheet where screener has it), screener's own line items and wording, its totals in bold, the line-item column fixed while the years scroll sideways (latest years in view first), negatives in brackets.
- **"+" on a line opens its breakdown** (e.g. Sales, Expenses, Other Income, Borrowings, Fixed Assets, Cash from Operating Activity), fetched from screener.in through the Worker on demand and cached; "×" closes it. **Needs the Worker redeployed** (any line's breakdown is now allowed).
- Values are screener.in's own cell text — nothing recalculated. Companies without screener.in data keep the reported income statement as before.
- Cache `plutus-v159`, assets `?v=159`.

### What changed in v125
- **Balance Sheet and Cash Flow Statement under the Income Statement** (Business Model section), in the same fold-out style.
  - Balance sheet: the latest one screener.in publishes (the half-year one, e.g. Sep 2026, when it exists, labelled as such) — share capital, reserves, shareholders' equity, deposits (banks), borrowings, other liabilities (with trade payables and minority interest), total; fixed assets, CWIP, investments, other assets (with inventories, trade receivables, cash, loans & advances), total assets; each as % of the total.
  - Cash flow: the latest year — operating, investing (with capex, fixed assets sold, investments net), financing, net cash flow, and free cash flow (operating − capex); each as % of operating cash flow.
  - Every line is screener.in's published figure (from the filings) or its own breakdown; the only sums are equity (capital + reserves), net investments and free cash flow. Negatives in brackets. Breakdown lines are indented; zero lines are hidden.
- Cache `plutus-v158`, assets `?v=158`.

### What changed in v124 — figures match screener.in
Checked on TCS against screener.in (consolidated):
- **Key Numbers ROE and ROCE now show screener.in's published figures** (TCS: ROE 51.8%, ROCE 63.0%). Before, Plutus recalculated them (profit ÷ year-end equity; EBIT ÷ (total assets − current liabilities) with Yahoo's current liabilities) and showed 46.1% and 55.6%. They also disagreed with the ROCE in Plutus's own Efficiency chart. Industry medians use the same published figures for every peer.
- **P/E is screener.in's Stock P/E** (market cap ÷ its TTM profit), moved with the live price (TCS: 17.4×, not 18.4×).
- **Efficiency & Returns: the yearly ROE and ROA lines (added in v121) are removed for non-financial companies.** screener.in doesn't publish them year by year, and no single formula reproduced its ROE across companies. Banks and lenders keep ROE year by year, exactly as screener.in publishes it.
- Debtor days, cash conversion cycle, working capital days and ROCE in that chart were already screener.in's own; the TCS inventory and payable days the live site showed (from Yahoo) were the mismatch, fixed in v122 ("not meaningful for a services company", as screener.in leaves them blank).
- Cache `plutus-v157`, assets `?v=157`.

### What changed in v123 — gross margin only where it can be measured
- Indian companies don't publish a gross profit line, so Yahoo's "gross profit" for them is Yahoo's own estimate. It is no longer used for any company that has screener.in data.
- **Companies that make or trade goods:** gross margin = sales − cost of materials (raw materials consumed + goods bought for resale ± change in stock), from screener.in's breakdown of the filed expenses, for every year. One definition, no picking to match Yahoo.
- **Service companies (material cost under 5% of sales: IT, telecom, platforms) and banks / lenders: no gross margin at all** — not in the Profit Margins chart, the yearly table or the cost breakdown. Their costs can't be split into "direct" and "other" accurately.
- Knock-on effects, by design: the Piotroski F-Score is out of 8 when gross margin isn't available (the card already shows "x / 8"), and the Beneish M-Score isn't shown for those companies (its formula needs gross margin).
- Cache `plutus-v156`, assets `?v=156`.

### What changed in v122 — accuracy check of v118–v121
Checked against screener.in's own published figures for ITC, Maruti, Asian Paints, Sun Pharma, Titan and L&T (12 years each):
debtor, inventory and payable days worked out by Plutus matched screener's to the day in all 216 values but one (off by 1 day, rounding); capex matched Yahoo's to the crore.
Fixed from the check:
- **ROE now uses the shareholders' profit** (screener's "Profit for EPS", after the minority's share), not the group's total profit. Before, ROE was overstated where minorities are large: L&T 18.3% → 15.5%, Reliance 11.0% → 9.2% (screener shows 15.9% and 8.9% on its TTM basis). ROA keeps the total profit over total assets.
- **Service companies (material cost under 5% of sales: IT, telecom, platforms) show "not meaningful" for inventory and payable days**, as screener does, instead of a figure measured against staff pay; their cash conversion cycle is screener's own.
- The Profit Margins chart now says what gross margin means (sales minus direct costs: raw materials, and for service companies staff costs too).
- Cache `plutus-v155`, assets `?v=155`. **Needs the Worker redeployed** (one more breakdown allowed).

### What changed in v121
- **Efficiency & Returns: 10+ years for every ratio, for every company.** Before, a ratio screener.in leaves blank fell back to Yahoo's 4–5 years: inventory days and days payable for service companies (TCS, Infosys, HCLTech, Bharti, Paytm…), or only 2 years for Wipro. Now receivables, inventory and payables come from screener's balance-sheet breakdown (Other Assets / Other Liabilities) for every year, and a ratio screener doesn't cover is calculated from those (inventory and payables measured against the same direct costs as gross margin). The cash conversion cycle is rebuilt from the parts shown, so it always adds up. Each chart says where its figures come from.
- **ROE % and ROA % added** to the drop-down (net profit ÷ average equity / average total assets). Banks and other lenders see only ROE and ROA there (working-capital days and ROCE don't apply to a lender); ROE uses screener's published figure.
- Labels are FY15…FY26 in this chart, like the others. **Needs the Worker redeployed** (two more breakdowns allowed).
- Cache `plutus-v154`, assets `?v=154`.

### What changed in v120
- **Sarvam removed; the natural voice is now Google Gemini text-to-speech.** `/speak` uses the same `GEMINI_API_KEY`(s) as the live conversation, trying each key and the Gemini TTS models in turn (the same models the live welcome clips already use), and returns a WAV. Default voice **Charon**, the live guide's own voice, so typed answers and the live conversation sound the same; ⚙ offers 9 Gemini voices. When every key's TTS quota is used up the Worker tells pages to use the device voice for an hour. `SARVAM_API_KEY` and the `SARVAM_*` variables are no longer read: delete them in Cloudflare. **Needs the Worker redeployed.**
- Cache `plutus-v153`, assets `?v=153`.

### What changed in v119
- **Ask Plutus no longer sits on "Connecting…" on desktops.** The live conversation waits for the browser's microphone permission; on a desktop that prompt is a small box by the address bar (or only a mic icon) and is easy to miss, so the panel waited for ever. Now, after 3.5 s it says to click "Allow" (or to type instead), and after 45 s with no answer it stops waiting and explains how to allow the mic. Typing questions works throughout.
- **₹ instead of a backtick in answers.** Many annual reports print the rupee sign in a font that comes out of the PDF as "`" ("` 89,913 Crores"); answers, sources and the spoken text now show and say ₹.
- **Natural voice out of credit:** when Sarvam answers 402 (no credit left), the Worker remembers it for 6 h and tells pages to use the device voice straight away instead of trying (and failing) on every answer. Needs the Worker redeployed.
- Cache `plutus-v152`, assets `?v=152`.

### What changed in v118
- **Renamed and merged tickers now open the right company.** `js/companies.js` has one shared list (`PLUTUS_RENAMES`) of 33 NSE tickers that changed name, symbol or merged away (e.g. ICICIPRULI → ICICILIFE, LTIM → LTM, AKZOINDIA → JSWDULUX, GUJGASLTD → GUJENERGY, NOVARTIND → EVONILE, TATAMOTORS → TMPV, HDFC → HDFCBANK). An old link (`#/s/ICICIPRULI.NS`) is redirected and a short note explains the change; Compare, typed tickers in the stress test and broker-export imports are switched too. Works for `.NS` and `.BO`; bare US symbols are never touched.
- **Search list updated:** ICICI Prudential Life is now ICICI Life Insurance (ICICILIFE); added LTM (LTIMindtree), JSW Dulux, Gujarat Energy, Siemens Energy India (ENRIN) and Vedanta Aluminium Metal (VAML). Old names still find them.
- **Gross margin and free cash flow now cover every year the P&L covers (FY15 onwards), not just the last 4.** Yahoo has only 4 years of these two lines; screener.in's breakdown of Expenses (material / employee cost) and of investing cash flow (fixed assets purchased) has them all. The Worker serves that breakdown (`/api/company/<id>/schedules/`, only the two parents used, cached 24 h). Gross profit = sales − direct costs, where "direct costs" is whichever of material cost or material + employee cost matches Yahoo's own gross profit in the years both have (a manufacturer's raw materials; an IT company's staff), used for the whole history so there's no step in the chart. Capex = fixed assets purchased, so FCF = operating cash flow − capex (this matches Yahoo's capex exactly). If the breakdown can't be read (or within 6 s), the page uses Yahoo's 4 years as before. Banks are skipped. **Needs the Worker redeployed.**
- **Key Numbers search also finds the cards already on the page** (the 24 default cards and ones you added), under "On the page" with a "Show card" tag. Picking one opens its tab and highlights the card, e.g. "altman" → Altman Z-Score in Quality & Risk.
- **No dome outline on the home page:** the old horizon arc behind the search box (it showed for a moment when you came back to the home page) is removed.
- Cache `plutus-v151`, assets `?v=151`.

### What changed in v117 — Tata Motors shows data again
- Tata Motors no longer trades as `TATAMOTORS`. After its demerger, NSE renamed it **`TMPV`** (Tata Motors Passenger Vehicles, incl. JLR) on 24 Oct 2025, and the commercial-vehicle business listed separately as **`TMCV`** ("Tata Motors Limited") on 12 Nov 2025. The old ticker has no data any more.
- Old links (`#/s/TATAMOTORS.NS`, `.BO`) now open the TMPV page, and compare links with the old ticker are switched to TMPV.
- The "Indian autos" compare preset uses TMPV instead of the dead ticker; logos are set for both TMPV and TMCV.
- Search already lists both: "tata motors" finds TMPV and TMCV.
- Assets `?v=150`, cache `plutus-v150`.

### What changed in v116 — plutusai address
- The API Worker now also accepts **https://plutusai.vercel.app**, **https://plutusai.netlify.app** and **https://plutusai.pages.dev**, so the site works on whichever of these you publish to. **Redeploy the Worker.**
- `.vercelignore` (new) keeps `worker/`, `scripts/`, `tests/`, `.github/` and the docs off the Vercel site.
- Vercel setup: vercel.com → sign in with GitHub → **Add New → Project** → import `plutus1410/pro` → project name `plutusai` → Framework preset **Other**, no build command, output directory left empty → **Deploy**.
- Assets `?v=149`, cache `plutus-v149`.

### What changed in v115 — a second, instant address on Cloudflare
- The site can now also be published at **https://plutus.plutus1410.workers.dev**, straight from this repo. GitHub Pages keeps working as before.
- `wrangler.jsonc` (new) publishes the repo as a static site named `plutus`. `.assetsignore` (new) keeps `worker/`, `scripts/`, `tests/`, `.github/` and the docs off the public site.
- The API Worker now also accepts requests from the new address (`ALLOWED_ORIGINS` in `worker/worker.js`). **Redeploy the Worker.**
- One-time setup in Cloudflare: **Workers & Pages → Create application → From Git repository → Connect GitHub** → pick `plutus1410/pro` → project name `plutus` → build command blank, deploy command `npx wrangler deploy` → Deploy. Every push then redeploys it.
- Assets `?v=148`, cache `plutus-v148`.

### What changed in v114 — business metrics: a balanced amount
- v113 went all in (36 passages, 20–40 metrics). v114 settles in the middle:

  | | v95 | v113 | **v114** |
  |---|---|---|---|
  | Passages read | 14 | 36 | **24**: 10 presentation · 10 annual report · 4 con call, then the best of the rest |
  | Metrics asked for | 5–10 | 20–40 | **12–20**, the ones that best show how the business is doing |
  | Most kept | 10 | 48 | **24** |
  | Cards shown before "Show all" | all | 12 | **8** |
  | AI answer budget | 4,000 | 8,000 | **5,000** tokens (Gemini 6,000) |

- v113's smarter choice of passages stays. The business sections of the annual report (MD&A, Directors' Report, highlights) are preferred over the accounts, and the wider word list stays too.
- The request is about a third smaller than v113's, so it is quicker and more likely to fit the free AI tiers.
- Lists are made again with these rules: saved lists are now marked `k3:`; the edge cache is `kpis4`, and browser copies `plutus.bm.v4`.
- Assets `?v=147`, cache `plutus-v147`. **Redeploy the Worker.**

### What changed in v113 — many more business metrics
- **More of the documents are read.** Up to 36 passages of about 1,700 characters each, sent to the Worker (it now accepts 40). Before: 14 passages of 1,400.
  - Each kind of document gets a fair share first: up to 14 from the investor presentation, 14 from the annual report and 8 from con calls. The best of the rest fill the remaining places. A company with only an annual report gets all 36 from it.
  - Passages are weighted by the part of the report they come from:
    - the business review sections score higher: Management Discussion & Analysis ×2.2, Directors' Report ×1.6, the opening pages (highlights, chairman's letter) ×1.3;
    - the accounts score lower: notes, cash flow, balance sheet and auditor's report ×0.15; governance and AGM notice ×0.2; BRSR ×0.5.
  - The count of numbers in a passage is capped at 20, so tables of zeros no longer win.
  - More words mark a passage as a metrics passage: clients, top-10 share, segment and geography mix, capex, working-capital days, R&D pipeline, beds, premium, credit cost, guidance and more.
- **The AI is asked for every distinct metric (aiming for 20–40)**, not 5–10:
  - operating KPIs, people, mix and client concentration;
  - segment-level revenue and margins;
  - efficiency and capital use;
  - stated guidance and targets.
  - Company-wide totals (revenue, profit, EPS, overall margin) stay out, as they are shown elsewhere. It has a larger answer budget (8,000–9,000 tokens), and the Worker keeps up to 48 metrics (was 10). Every figure is still checked against the quoted line.
- **On the page:** the first 12 metric cards, then "Show all N metrics →" and "Show fewer ←". The note under the cards says how many were found.
- **Existing metric lists are replaced:** each company's metrics are made again with the new rules the next time someone opens it. Saved lists are now marked `k2:`; the edge cache is `kpis3`, and browser copies `plutus.bm.v3`. The first visit takes a little longer, because the AI reads much more. The longer request may not fit Groq's free-tier limit; when it doesn't, the Worker moves on to the next provider (Gemini) by itself.
- Assets `?v=146`, cache `plutus-v146`. **Redeploy the Worker.**

### What changed in v112 — one corner radius, and a design check of every page
- **Corner radius: one scale, used everywhere** (in `css/style.css`; there were 17 different values before):
  - `--r-xs` 4px: chart bars, tags, ticks;
  - `--r-sm` 8px: buttons, inputs, menu rows, small chips;
  - `--r-md` 12px: cards, tiles, dropdowns, popovers;
  - `--r-lg` 16px: dialogs, panels, hero blocks, phone sheets;
  - pills (999px) and circles (50%) are unchanged.
  - Every `border-radius` in every CSS file now uses these. Company-page cards (4px) and Stress-test and Screener cards (12–22px) now match, and the floating section-tab bar gets card corners.
- **Design check** of Home, a company page, the Screener, the Stress test and Compare, on desktop and phone, in light and dark mode, measured in the browser:
  - **Colour contrast: zero failures now** (from up to 12 per page).
    - The light grey text colour `--dim` was 2.9:1 in light mode and 3.1:1 in dark mode. It is now 4.6:1 and 5.6:1.
    - The light-mode amber `--warn` and green `--good` text were deepened to 4.6:1 and 4.8:1.
    - Gold text in light mode (the small headings, the "Value" tags) uses a deeper gold, `--accent-2-text`. Gold icons are unchanged.
    - The stress-zone headline ("Elevated") is mixed a little towards black in light mode; the gauge keeps its colours.
  - **Text sizes: one scale.** 11 · 12 · 13 · 14 · 15 · 16 · 18 · 20 · 22 px, then display sizes. Nothing is smaller than 11px (there was text at 9–10.5px). The in-between sizes (11.5, 12.5, 13.5, 14.5, 17, 19…) were rounded onto the scale. The navbar keeps its 12.5px.
  - **Tap targets on touch screens:**
    - text links, ⓘ icons and × buttons get larger invisible tap areas, about 40–48px;
    - toggles, segment buttons, chips and sliders are at least 32–36px tall;
    - mouse users see no change.
  - **Keyboard focus:** one visible focus ring site-wide as a fallback for any control that didn't draw its own.
  - One font family, no sideways scrolling, and the one-line footer still fits on desktop and tablet.
- New file `css/polish.css` (loaded last): the site-wide focus, touch and contrast rules. Assets `?v=145`, cache `plutus-v145`.

### What changed in v111 — slower logo build, smooth page changes
- **Loading screen:** the logo builds more slowly:
  - the disc;
  - then the three domes, about 0.45 s apart;
  - then the name, about 2.7 s in all.
  - The screen stays until the whole build has played, plus a short pause on the finished logo, about 3.2 s from when it appears. It is timed from the moment the splash shows (not from when the page was requested), so a slow connection can't cut the animation short.
  - It shows when the site is opened or reloaded on the home page.
- **Page changes:** moving between Home, a company page, the Screener, the Stress test and Compare now fades the new page in (0.38 s). It's opacity only, so fixed bars such as the Stress test's run bar don't jump. It's off for visitors who ask their device for reduced motion.
- Assets `?v=144`, cache `plutus-v144`.

### What changed in v110 — logo loading screen, typing during voice, one panel size
- **Loading screen:** the Dome logo builds itself. The navy disc appears, then the three domes rise from the base line one at a time: outer (the price), middle (the numbers), the bright core (the full story). Then the name "Plutus" fades in. It takes about 1.6 s and only shows on the home page. With reduced motion turned on, the finished logo shows straight away.
- **Ask Plutus: type during a voice conversation.** The text box stays visible while voice is on, with the placeholder "Or type your question — Plutus answers out loud…". A typed question stops whatever Plutus is saying, goes into the same live conversation, and is answered out loud. Before, you had to press End first. The mic and language buttons step aside while voice is on.
- **Ask Plutus is the same size everywhere:** centred and full-size on the Screener and Stress test, like on company pages. It used to dock as a narrow panel at the side on desktop and a shorter sheet on phones.
- Assets `?v=143`, cache `plutus-v143`.

### What changed in v109 — visitor tracking without sign-in
- **The Google sign-in from v108 is gone.** No sign-in screen, no account menu, no avatar; the site opens straight away as before v108. The Worker no longer asks for a session anywhere.
- **Visitors are counted anonymously instead.**
  - The first time a browser opens PLUTUS it makes a random visitor ID (kept in that browser).
  - **Page views** go to the Worker (`POST /t`) in small batches with that ID: home, company pages, Screener, Stress test and Compare.
  - **Actions** go the same way:
    - a screen run, with its query;
    - a stress test run (number of holdings only);
    - Ask Plutus by voice or typing (the page only, not the question).
  - The Worker adds the country, city and device type from the connection.
  - **No name, email or IP address is kept.**
- **Visitor dashboard: `admin.html`** (open `https://plutus1410.github.io/pro/admin.html`; it isn't linked from the site).
  - It asks once for the admin key, keeps it in that browser, and "Lock" removes it.
  - It shows:
    - visitors, new visitors and visits;
    - visitors per day;
    - countries, cities and devices;
    - what visitors use; the most opened companies; the screens run;
    - every visitor by random ID (searchable, with Download CSV) and the latest activity.
- The navbar is back to the v107 layout. The ☰ side menu is on phones only, with no account block.
- New file `js/track.js`. Removed: `js/auth.js`, `css/auth.css`. Assets `?v=142`, cache `plutus-v142`.

#### Setup (5 minutes, one time)
1. **Database:** in Cloudflare → Storage & Databases → D1 → **Create**, named `plutus`. Then go to Worker → Settings → Bindings → Add → **D1 database**, with variable name **`DB`**. The tables make themselves on the first visit.
2. **Dashboard key:** in Worker → Settings → Variables and Secrets, add **`ADMIN_KEY`** as a **Secret**: a long random string of at least 12 characters (e.g. 30+ from a password manager). It is the password for `admin.html`. Never put it in the repo.
3. **Deploy** `worker/worker.js` and push the site.
- **Clean-up:** if you already added v108's `GOOGLE_CLIENT_ID`, `SESSION_SECRET` or `ADMIN_EMAILS`, you can delete them; they're no longer used.

### What changed in v108 — Google sign-in and visitor tracking (replaced in v109: no sign-in)
- **Sign-in required for everything.** Visitors see a "Sign in to continue" screen with Google's "Continue with Google" button. After they sign in, the Worker checks Google's token (signature, client ID, issuer, expiry, verified email) and returns a 30-day PLUTUS session, which the browser sends with every Worker call.
  - The AI endpoints (Ask Plutus, report answers, business metrics, speech, voice) refuse any call without a session.
  - The data proxy refuses browser calls without a session but still serves the GitHub Actions jobs, which send no `Origin`.
- **What is recorded**, in a Cloudflare D1 database:
  - name, email and photo;
  - city, country and device (from Cloudflare);
  - pages opened: home, company pages, Screener, Stress test, Compare;
  - screens run (with the query), stress tests run (number of holdings only), and Ask Plutus by voice or typing (the page only, not the question).
  - The sign-in screen says all of this under "What Plutus records".
- **Account menu:** the avatar in the top bar, or in the side menu on phones. It has Sign out, **Delete my data** (tap twice; removes every row), and **Visitor dashboard** for admins.
- **Visitor dashboard (`admin.html`)**, for the emails in `ADMIN_EMAILS` only:
  - totals; visitors per day;
  - countries, cities and devices;
  - what visitors use; the most opened companies; the screens run;
  - every visitor (searchable, with **Download CSV**) and the latest activity.
- **If the Worker can't be reached,** the site still opens (nothing is recorded) rather than locking everyone out.
- New files: `js/auth.js`, `css/auth.css`, `admin.html`, `js/admin.js`, `css/admin.css`. Assets `?v=141`, cache `plutus-v141`.

#### Setup (about 15 minutes, one time)
1. **Google client ID.** In Google Cloud Console → APIs & Services:
   - **OAuth consent screen:** set the app name to Plutus, add your support email, and set the user type to External. **Publish the app** so anyone can sign in; it only asks for name, email and photo, so no verification review is needed.
   - **Credentials → Create credentials → OAuth client ID → Web application.**
     - **Authorized JavaScript origins:** `https://plutus1410.github.io`
     - No redirect URIs are needed.
   - Copy the client ID (`….apps.googleusercontent.com`).
2. **Database.** In Cloudflare → Storage & Databases → D1 → **Create**, named `plutus`. Then open your Worker → **Settings → Bindings → Add → D1 database**, with variable name **`DB`** and the `plutus` database. The tables are created by themselves on first sign-in.
3. **Worker settings.** In Worker → Settings → Variables and Secrets:
   - `GOOGLE_CLIENT_ID` = the client ID (it isn't secret; a plain variable is fine);
   - `SESSION_SECRET` = a long random string, as a **Secret** (e.g. 40+ random characters from a password manager);
   - `ADMIN_EMAILS` = your Google email (several can be separated by commas).
4. **Deploy** the new `worker/worker.js`, push the site, then open the site and sign in. Your avatar's menu shows **Visitor dashboard**.
- **To switch sign-in off again:** set `AUTH_REQUIRED` = `0` (or delete `GOOGLE_CLIENT_ID`). The site works as before.
- **If you change `SESSION_SECRET`,** everyone has to sign in again.
- **Keep secrets out of the repo:** `SESSION_SECRET` (like `GITHUB_TOKEN` and the API keys) lives only in Cloudflare secrets.

### What changed in v107 — Ask Plutus knows the Monte Carlo section
- Checked Ask Plutus on the Screener and the Stress test (desktop and phone, voice and typed): all tools work.
- Stress test: Ask Plutus can now point at the new Monte Carlo section (`mc` added to the Worker's list of sections) and reads which Monte Carlo settings are chosen, along with its eight numbers. **Redeploy the Worker.**
- Assets `?v=140`, cache `plutus-v140`.

### What changed in v106 — Show more centred
- Screener: "Show more →" / "Show less ←" sits in the centre under the cards.
- Assets `?v=139`, cache `plutus-v139`.

### What changed in v105 — voice fixed, Monte Carlo back, shorter Screener card list
- **Ask Plutus voice fixed.** Google shut down the voice model it used (`gemini-3.1-flash-live-preview`, retired from 17 Nov 2026). The Worker now uses **`gemini-3.8-live`**:
  - every tool is marked `BLOCKING`, because 3.8 Live no longer waits for a tool's answer by default and would talk over it;
  - no thinking setting is sent, because 3.8 Live rejects one;
  - an old `LIVE_MODEL` secret that names a retired model is ignored;
  - the welcome clip ("Hi, how can I help?") is now recorded with `gemini-3.8-flash-tts`, falling back to `gemini-3.8-flash-lite-tts` and then `gemini-2.5-flash-preview-tts`, because `gemini-3.1-flash-tts-preview` was retired too.
  - The voice is still Charon. **Redeploy the Worker.**
- **Stress test: Monte Carlo simulation**, a new dashboard section after "Downside risk":
  - **What it simulates:** 5,000 possible futures of today's portfolio over 3 months, 1 year or 3 years.
  - **How futures are made:** "Real history" pastes together 10-day stretches of the portfolio's own past since 2004; "Fat tails" draws Student-t days at the volatility of the last 3 years.
  - **Growth:** "With past growth" keeps the past average gain; "No growth" removes it, leaving only the ups and downs.
  - **Eight numbers:** middle outcome; bad case and good case (1 in 20); average of the worst 5%; chance of ending lower; chance of ending past your loss limit; chance of falling past the limit at any point along the way; deepest fall on the way.
  - **Two charts:** a band chart of the portfolio's value over time, with your limit line, and a histogram of where the futures end.
  - **Stable:** the random numbers start from the portfolio itself, so the same portfolio always gives the same result.
  - New engine function `mcPaths` in `js/stress-engine.js`.
- **Screener:** only the first 4 ready-made screens show; "Show more →" opens the rest and "Show less ←" closes them again.
- Assets `?v=138`, cache `plutus-v138`.

### What changed in v104 — navbar hover on home, bigger links, distinct section tabs
- Home page: Screener, Stress test and Compare now turn black on hover (a more specific home rule was blocking it).
- Navbar links are a little bigger (11px → 12.5px).
- Stock page (and Stress test tabs, which share the style): the section tabs below the navbar ("About the Company", "Business Model" … "Strengths & Weaknesses") are now normal Title Case text, 13.5px, no letter-spacing, bold when active. The navbar keeps its bold spaced capitals, so the two rows look different.
- Assets `?v=137`, cache `plutus-v137`.

### What changed in v103 — quieter navbar links
- Screener, Stress test and Compare are grey and turn black on hover (white in dark mode). The page you are on stays black so you can still tell where you are.
- The underline effect is gone on every page.
- Icons only on the home page; every other page shows the names, also on tablets (which used to show icons only).
- Assets `?v=136`, cache `plutus-v136`.

### What changed in v102 — search and Median switch in the side menu on phones
- On phones the top bar is just the logo and the menu button. The "Search another company" box and the "Compare with industry median" switch moved to the top of the side menu (on the pages where they appear). Picking a company closes the menu.
- The elements are moved, not copied, so they work exactly as before; on wider screens they go back to the top bar.
- Replaces v101's round search button.
- Assets `?v=135`, cache `plutus-v135`.

### What changed in v101 — "Plutus" beside the logo on phones
- Phones now show the name next to the Dome icon on every page, like desktop (22px, same proportions).
- On a stock page there is no room for a full search box as well, so on phones it becomes a round search button; tapping it opens the search across the whole bar.
- Assets `?v=134`, cache `plutus-v134`.

### What changed in v100 — phones: side menu and a new home layout
- **Navbar on phones:** the Plutus logo on the left, a menu button on the right. Screener, Stress test, Compare and the light / dark switch moved into a side menu that slides in from the right. It is closed by default and closes on a tap outside, the × button, Esc or picking a link. Same on every page. Tablets and desktop are unchanged.
- **Home on phones:** "Search a company." / "Get the full story." on two lines, the longer line sized to 90% of the screen width (measured in the phone's own font). Then the search box, the chips, and the market strip (no longer pinned to the bottom).
- New file `js/menu.js`. Assets `?v=133`, cache `plutus-v133`.

### What changed in v99 — bigger navbar logo
- The navbar logo is about 30% bigger (name 26px, icon about 31px), keeping the Groww proportions from v98. Tablet and phone: 24px.
- Assets `?v=132`, cache `plutus-v132`.

### What changed in v98 — navbar logo in Groww's proportions
- The Dome icon is now about 1.65× the height of the capital letters, with a gap of a quarter of the icon, like the Groww logo.
- The name is "Plutus" in title case with normal letter spacing (was "P L U T U S" spaced out), so it runs about 2.5× the icon's width.
- Assets `?v=131`, cache `plutus-v131`.

### What changed in v97 — no logo above the home headline
- Removed the Dome logo that sat above "Search a company. Get the full story." on the home page.
- Assets `?v=130`, cache `plutus-v130`.

### What changed in v96 — new logo: the Dome ("Layers")
- Three domes, one inside the other, pushed to the right. They are the three layers PLUTUS peels back on a company: the big outer dome is what everyone sees (the share price), the middle one is the numbers underneath, and the small bright core is the full story (con calls, risks, what drives the business). Pushed right: moving forward.
- Colours follow the theme: **light mode** navy ink with gold (`#15213B`, `#B07A14`, `#E9C77A`, `#FBF9F4`); **dark mode** royal blue (`#2447C4`, `#0F1F66`, `#9DB8FF`, `#FFFFFF`). Set in `css/style.css` as `--dome-*`.
- Replaced in the top bar, the home page, the install pop-up, the favicon (the SVG favicon also switches with the device's dark mode), the app icons and the apple-touch icon.
- Assets `?v=129`, cache `plutus-v129`.

### What changed in v95 — business metrics stay the same on every visit
- **Why they changed:** the metrics are picked by an AI model, and the copy the Worker kept was stored per Cloudflare data centre. A visit that reached a different data centre (or a new device, or after 14 days) asked the AI again and got a slightly different set.
- **Now:** the first set made for a company is saved for good in the repo as `data/kpis/<SYMBOL>.json`. Every later visit, on any device, shows that same set. It is only made again when the company's documents change (new annual report, presentation or con call).
- If two visitors make a set at the same moment, both end up with the one saved first.
- To redo a company's metrics, delete its file in `data/kpis/`.
- **Setup:** the Worker's existing `GITHUB_TOKEN` secret needs **Contents: Read and write** on the repo (it already has Actions access for reports). Without it the metrics still work but are only kept per data centre, as before.
- Assets `?v=128`, cache `plutus-v128`. **Redeploy the Worker.**

### What changed in v94 — smaller home headline
- "Search a company. Get the full story." is smaller: **40px** on desktop (was 54px), about 17px on phones (was about 19px). It still stays on one line.
- No Worker change in this step. Assets `?v=127`, cache `plutus-v127`.

### What changed in v93 — welcome: "Hi, how can I help?"
- Talk to Plutus now opens with **"Hi, how can I help?"** on every page (stock pages, the Screener and the Stress test). Hindi: "नमस्ते, मैं कैसे मदद करूँ?". It still stops the moment you start talking (v92).
- The new recording is stored as `live-clip/v3` and requested with `&v=3`, so older welcomes won't play from any cache.
- **Deploy the Worker** (`worker/worker.js`). Assets `?v=126`, cache `plutus-v126`.

### What changed in v92 — a very short welcome that stops when you talk (Worker change)
- **Shorter welcome** when Talk to Plutus starts:
  - a stock: "Hi, I'm Plutus. Ask away.";
  - the Screener: "Hi, I'm Plutus. What should I screen for?";
  - the Stress test: "Hi, I'm Plutus. Ask about your stress test.";
  - Hindi versions are just as short.
- **Talking over the welcome stops it straight away.** The welcome is a recording played by the browser, so the AI couldn't hear it to stop. The page now listens from the first moment: a clear voice for about 0.2 s ends the welcome. Background noise and the welcome's own sound (after echo cancellation) don't count, and the welcome plays to the end if nobody speaks.
- **Nothing said during the welcome is lost.** The microphone opens as soon as you allow it. Anything you say before the connection is ready (up to 8 seconds) is kept and sent first.
- The Worker stores the new welcome recordings under a new name (`live-clip/v2`), and the page asks for them with `&v=2`, so the old, longer ones won't play from any cache.
- **Deploy the Worker** (`worker/worker.js`) for the shorter welcomes. Assets `?v=125`, cache `plutus-v125`.

### What changed in v91 — no per-visitor caps on Ask Plutus (Worker change)
- **Removed** (now 0, meaning no cap):
  - live voice ("Talk to Plutus"): the **3 an hour** and **10 a day** per visitor;
  - typed chat on the Screener and Stress test: the **120 messages a day** per visitor;
  - preparing a new company's documents: the **6 an hour** per visitor.
- **Kept, to protect the free AI quotas for everyone:**
  - at most **3 live voice conversations at once** across the site (a 4th person sees "busy");
  - each live conversation lasts up to **8 minutes**;
  - typed questions on stock pages: **8 a minute** per visitor (anti-spam);
  - preparing documents: **40 companies an hour** across the site, and 20 minutes before the same company is prepared again;
  - the natural-voice read-aloud allowance: **150,000 characters a day** across the site.
- **To bring a cap back without editing code,** add a variable in Cloudflare (Worker → Settings → Variables): `LIVE_HOURLY`, `LIVE_DAILY`, `PAGE_CHAT_DAILY` or `PREPARE_PER_HOUR_PER_IP`, set to a number.
- **Deploy the Worker** (`worker/worker.js`) for this to take effect. Assets `?v=124`, cache `plutus-v124`.

### What changed in v90 — smaller top-bar links
- The top-bar links (**SCREENER · STRESS TEST · COMPARE**) are smaller: the text went from 12.5px to **11px** and the icons from 17px to **15px**. The bigger PLUTUS name (18px) stays. Tablets and phones keep their icon-only links at the same size.
- No Worker change. Assets `?v=123`, cache `plutus-v123`.

### What changed in v89 — bigger PLUTUS in the top bar
- The **PLUTUS** name in the top bar went from 15px to **18px** (17px on tablets), and its coin from 22px to 26px. The logo now clearly leads the smaller uppercase links (SCREENER · STRESS TEST · COMPARE), which keep their size. Phones still show the coin only.
- No Worker change. Assets `?v=122`, cache `plutus-v122`.

### What changed in v88 — blue underline in dark mode
- In **dark mode** the underline under the hovered or current top-bar link is now **blue**, matching the blue icons. Light mode keeps gold icons with a gold underline.
- No Worker change. Assets `?v=121`, cache `plutus-v121`.

### What changed in v87 — blue nav icons in dark mode
- In **dark mode** the top-bar icons (Screener, Stress test, Compare) are **blue**, the site's dark-mode accent. Light mode keeps the gold icons. The underline on hover and the current page stays gold in both modes.
- No Worker change. Assets `?v=120`, cache `plutus-v120`.

### What changed in v86 — top-bar links: gold icons, bold uppercase
- On every page the top-bar links (**SCREENER · STRESS TEST · COMPARE**) now have a **gold icon** and a **bold, letter-spaced uppercase** label.
- Hovering a link, or being on its page, draws a **gold underline** under it, in place of the grey box.
- Dark mode uses a warm gold for the icons and underline, matching light mode.
- Home page: the links stay centred. Other pages: on the left, next to the logo. Tablets and phones: gold icons only, with the underline under the current page.
- No Worker change. Assets `?v=119`, cache `plutus-v119`.

### What changed in v85 — Compare page centred
- The Compare page's heading block is **centred**, like the Screener and Stress test pages: "Side by side", "Compare stocks", the line under it, the company chips with the "Add another company…" box, and the "Try" chips.
- **Fix:** on the Compare page, negative numbers showed as red "-0.61%". They're now in brackets with no red, e.g. "(0.61%)", with a small coloured ▲/▼ arrow for the direction. This covers the price change and the 1-year return on the cards, and the percentage lines in the table.
- No Worker change. Assets `?v=118`, cache `plutus-v118`.

### What changed in v84 — one-line footer
- The footer is now **one line**: "NSE & BSE stocks · Data: screener.in, Yahoo Finance · Logos: Logo.dev · **Not investment advice** · Educational use only · Data may be delayed". The screener.in and Logo.dev credits stay as links.
- **Phones** get a shorter line so it still fits on one line: "Data: screener.in, Yahoo · Logos: Logo.dev · **Not investment advice**".
- No Worker change. Assets `?v=117`, cache `plutus-v117`.

### What changed in v83 — no Search link
- The **Search** link is removed from the top bar on **every** page. The bar shows **Screener · Stress test · Compare**: centred on the home page, on the left everywhere else. The logo takes you home, and inner pages keep their "Search another company…" box.
- No Worker change. Assets `?v=116`, cache `plutus-v116`.

### What changed in v82 — top bar tweaks
- **Stock pages:** the **Search** link is gone from the bar (the "Search another company…" box is right there). The bar shows Screener · Stress test · Compare.
- **Home page:** the links sit in the **middle** of the bar on desktop, tablet and phone. On every other page they sit on the left, next to the logo.
- No Worker change. Assets `?v=115`, cache `plutus-v115`.

### What changed in v81 — one top bar everywhere, one-line headline
- **The same top bar on every page** (home, stock pages, Screener, Stress test, Compare):
  - the PLUTUS logo, then plain text links (**Search · Screener · Stress test · Compare**), with the current page highlighted;
  - on inner pages, the "Search another company…" box and, on stock pages, the industry switch sit on the right, followed by the theme switch;
  - the old outlined SCREENER / STRESS TEST buttons, the tinted background and the blue-to-gold line are gone; the bar is the page colour with a faint line under it.
- **Tablets (up to 1180px) and phones:** the links become icons, and the names stay as tooltips and for screen readers. Phones skip the Search icon, because the logo goes home. Stock pages on phones hide the links to make room for the search box and the median switch.
- **Headline:** "Search a company. Get the full story." is on one line and scales to fit any screen. The line under it ("Fundamentals, risks and con-call notes…") is removed.
- No Worker change. Assets `?v=114`, cache `plutus-v114`.

### What changed in v80 — new home page
- **A light top bar, only on the home page:**
  - the PLUTUS logo on the left;
  - plain text links in the middle: **Search** (the page you're on), **Screener**, **Stress test** and **Compare**;
  - the theme switch on the right;
  - no outlined buttons, tinted background or coloured line. The other pages keep their bar.
- **A headline above the search box:** the Spark Coin, then **"Search a company. Get the full story."** (the second sentence in the blue gradient), then one line: "Fundamentals, risks and con-call notes for NSE and BSE companies."
- **One search box:**
  - the Search / Screen stocks / Stress test tabs, the home-page screen box, the stress-test box and their chips are gone;
  - Compare moved into the bar;
  - the "Try" chips stay;
  - press **/** anywhere on the home page to jump to the search box (a small "/" hint shows in the box).
- **Markets moved out of the bar:** the Nifty, Sensex, Bank Nifty, VIX and USD/INR ticker is now a slim strip scrolling along the bottom of the home page.
- **Phones:** the logo shows as the coin only, and the links are Screener, Stress test and Compare. The ticker strip stays at the bottom.
- No Worker change. Assets `?v=113`, cache `plutus-v113`.

### What changed in v78 — Stress test fixes
- **Portfolio value, Equal weights and Clear all** now sit **above** the holding tiles, with the tip line under them.
- **Ask Plutus on the Stress test:** while the run bar is on screen, an **Ask Plutus** button sits inside the bar, next to Run, and the floating button steps aside so it no longer covers the bar. Scroll down to the results and the floating button comes back. On phones the bar shows just the mic button and **Run test**.
- **Home page → Stress test** now opens the Stress test page on its start screen with the three cards (no more search box on the home page). The top-bar Stress test button and any return to the page also open on the start screen. "Continue with your saved portfolio" brings back your holdings and the last results.
- **Add stocks and funds starts with an empty list.** It no longer opens the saved portfolio. The saved one is put aside, not deleted: it stays on the start screen as "Continue with your saved portfolio" until you build a new one. **Import from your broker** works the same way, so the file replaces the list instead of mixing with it.
- No Worker change. Assets `?v=111`, cache `plutus-v111`.

### What changed in v77 — new logo: the Spark Coin (ocean gradient)
- **New mark everywhere the old orb was:**
  - the top bar, the big PLUTUS title on the home page and the install pop-up now show the **Spark Coin**: a coin in a royal-blue-to-navy gradient with a cream four-point spark;
  - in dark mode the gradient is a little lighter, with a soft glow, so it stands out on the dark background.
- **Icons:** new browser-tab icon (`icons/favicon.svg`, plus `favicon-48.png`) and new phone and app icons (`icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`). The app icons show a cream coin with a blue spark on the gradient tile. The icon links carry `?v=110` so browsers pick up the new ones.
- **Fix (from v76):** the Stress Test button in the top bar had lost its pill border, because a new Stress-test style shared its class name. That style now applies only inside the holdings screen.
- Phones that already installed Plutus as an app may keep the old home-screen icon until the app is removed and added again. That's how Android and iOS handle icon changes.
- No Worker change. Assets `?v=110`, cache `plutus-v110`.

### What changed in v76 — "Two steps, then we test" holdings screen
- After you pick a way to start, the Stress test heading changes to **"Two steps, then we test."** The heading is centred, with "← Other ways to start" centred under it.
- **Step 1 · What you own** — one card:
  - a single search row: search, ₹ value / Shares, the amount and **Add**;
  - Import CSV, Add a mutual fund and Sample portfolio as links;
  - each holding is a **tile** with its logo, name, symbol and the value (₹ with Indian commas, or shares / units);
  - you can edit the value and the weight % right in the tile, and × removes the holding;
  - mutual-fund tiles keep the "Test its stocks" switch;
  - Portfolio value, Equal weights and Clear all sit under the tiles.
- **Step 2 · How big a fall could you live with?** — four tiles (10% Careful, 20% Balanced, 30% Patient, 40% Long haul) plus a **Your own** box for any value from 5 to 90%. The chosen tile is highlighted.
- **Run bar** — Portfolio value, Holdings, Loss limit (with the ₹ amount it means) and **Run stress test**. It stays at the bottom of the screen while you edit. Ask Plutus moves up so it doesn't cover the bar.
- **Phones:** one tile per row, with the value under the name; the search row stacks; the run bar shows Value, Loss limit and Run.
- No Worker change. Assets `?v=109`, cache `plutus-v109`.

### What changed in v75 — Screener heading centred
- "Stock screener", "Find companies by the numbers" and the line under it are now centred on the Screener page (desktop and phone).
- Assets `?v=108`, cache `plutus-v108`.

### What changed in v74 — the new start screen shows for everyone
- In v73 the start screen appeared only when **no** holdings were saved, so anyone who had used the Stress test before still went straight to the old editor. Now it shows on **every** visit to the Stress test.
- If you have saved holdings, a **"Continue with your saved portfolio"** strip sits above the three cards (number of holdings and the first few names). Tap it to open your holdings.
- "← Other ways to start" is always there in the editor until results are shown.
- Shared links, "Stress test these" from the Screener and the home-page shortcuts still go straight to the editor or the results.
- Assets `?v=107`, cache `plutus-v107`.

### What changed in v73 — a new Stress test start screen
- **Three ways to start.** With no holdings yet, the Stress test opens on a centred headline and three large cards:
  - **Import from your broker** — choose the holdings CSV from Zerodha, Groww, Upstox, Angel One and others;
  - **Add stocks and funds** — opens the holdings editor with the search box ready;
  - **Try a sample portfolio** — loads the sample and runs the test straight away.
- **"What you'll find out"** — four short points under the cards: worst past crash (2008, COVID and 12 more), your breaking point, a year of possible futures (Monte Carlo) and what drives the loss. A one-line privacy note sits below.
- **The editor appears only when needed.** It opens after you pick a card, import a file or have saved holdings. "← Other ways to start" goes back while the list is empty, and **Clear all** returns to the start screen.
- Links from the home page, the Screener ("Stress test these") and shared links still open the editor or the results directly.
- **Phones:** the cards stack, with the icon on the left; the four points go in one column.
- No Worker change. Assets `?v=106`, cache `plutus-v106`.

### What changed in v72 — a cleaner Screener
- **One large text box.** The Screener now opens on a single, borderless box where you write the screen (e.g. "Return on equity > 20 AND Debt to equity < 0.5"). Under it sits one quiet row: **All fields**, the sector and industry pickers, **Save**, **Clear**, and a **Run ↵** button. Ctrl/⌘ + Enter still runs it.
- **Ready-made screens as cards.** Below the box, the presets are cards. Each card has:
  - a tag (Quality, Growth, Value, Momentum, Income, Safety …);
  - a one-line description;
  - a live count of how many Nifty 500 companies match right now.
  
  Tap a card to run it, then change the query as you like. Your saved screens show up as cards too, with a × to delete.
- **Results replace the cards.** Running a screen hides the cards and shows the results table. "← Ready-made screens" brings the cards back.
- **Phones:** the tools stack and the pickers go full width; Run is a full-width button; cards sit two to a row (one on very small screens).
- No Worker change. Assets `?v=105`, cache `plutus-v105`.

### What changed in v71 — Ask Plutus on the Screener and the Stress test
- **Ask Plutus button on both pages** (same live voice, Charon, Indian-English accent). Tapping it starts the live conversation; typed questions work too (and after a call ends). On desktop the panel docks to the bottom-right so the results stay visible; on phones it is a shorter sheet with **View** links.
- **Screener — build and run only.** Say or type what you want ("large-cap private banks with ROE above 15", "debt-free IT companies", "only show pharma", "make it ROE above 25") and Plutus writes the query, sets the sector / industry pickers, runs it and says how many companies matched. It never names, ranks or recommends companies. Everyday words get standard meanings (large caps = market cap above ₹1 lakh crore, debt-free = debt to equity below 0.1, quality = ROCE and ROE above 15, cheap = P/E below industry P/E …) and it says the numbers it used. If a query can't be read it fixes it itself.
- **Stress test — answer and control.** It explains your own results from everything on the dashboard (stress zone, VaR, drawdown, beta, concentration, liquidity, which holdings drive the loss), switches the ready scenarios ("what about the COVID crash?"), and sets the **Build your own scenario** sliders for any what-if ("crude up 50% and the rupee falls 10%"), then reads out the result, the drivers and the holdings hit hardest. It doesn't change your holdings. No buy / sell advice.
- **Separate limits:** stock pages, the Screener and the Stress test each get their own 3 live conversations an hour / 10 a day per visitor. Typed questions on these two pages: up to 120 a day per visitor (`PAGE_CHAT_DAILY`).
- **Worker:** `/live-token` takes `page` (stock / screen / stress) with its own fixed rules and tools; new `POST /page-chat` for typed questions (Gemini with the same rules; the page runs the functions); `/live-clip` also makes the Screener and Stress test welcomes; `/caps` is v14.
- **After you push:** redeploy `worker/worker.js`.
- Assets `?v=104`, cache `plutus-v104`.

### What changed in v70 — instant Talk to Plutus, exact con-call answers, screener returns & momentum, your own stress scenario
- **Talk to Plutus starts at once.** The welcome used to wait for the token, the connection and the model to speak it (3–4 seconds, because the welcome recordings had never been made). Now:
  - the Worker makes the welcome and "let me check" recordings itself the first time anyone asks (new `GET /live-clip`, Gemini text-to-speech, kept for 30 days) — no GitHub Action needed;
  - the recording, the Worker and the company brief are fetched as soon as a stock page opens, so the tap plays the welcome within a quarter second (a soft chime answers the tap if the recording isn't ready);
  - the token is asked for at the same moment as the microphone, and the mic opens as soon as the line is up — you can talk over the welcome;
  - the welcome is shorter: "Hi, I'm Plutus. What would you like to know about this company?"
- **Exact answers, no beating around the bush.** New `get_con_call` tool: "list the questions asked on the con call" now reads the whole transcript and gives every analyst question in order, with who asked and from which firm (also opening remarks and the full Q&A, for any quarter). New rules: the first sentence answers the question; lists are given in full, never summarised into themes or cut short.
- **Screener — new fields** (refreshed every weekday from 5 years of daily prices): Return 1 day / 1 week / 1, 3, 6 months / 1 year / YTD, Return 3 and 5 years CAGR, Price vs 50 / 200 DMA, RSI, Momentum score (0–100), Relative strength 6 months (vs Nifty), Volatility, Beta. **Sector and Industry pickers** (every Nifty 500 company now has its NSE sector). Five new ready-made screens (Momentum leaders, Long-term wealth creators, Quality on a dip, Low-volatility large caps, Oversold quality). Negative numbers in brackets.
- **Stress test — Build your own scenario:** sliders for the Nifty 50, mid & small caps, crude oil, dollar vs rupee, RBI interest rates and any one sector, with six starting points (Oil shock, Rupee slide, Rate hike cycle, Global sell-off, IT slowdown, Bull run). Live result: P&L, value after, vs Nifty, return to recover, what drives it, hit hardest and holds up best. Holdings now also get their sector betas from the new sector data.
- **After you push:** redeploy `worker/worker.js` (for `/live-clip`, `get_con_call` and the new rules). Then run Actions → **Build screener data** → mode **prices** once, so the new screener fields fill in straight away (otherwise they arrive with the next weekday run at 17:30 IST).
- New files: `js/sectors.js`, `js/concall.js`, `tests/concall.test.js`. Assets `?v=103`, cache `plutus-v103`.

### What changed in v69 — Ask Plutus opens straight into the live conversation, in a male voice
- **Starts by itself:** tapping **Ask Plutus** on a stock page starts the live conversation straight away (the mic opens and Plutus says hello). The "Talk to Plutus · LIVE" button restarts it after it ends; typed questions return when the call ends. Where Live isn't available, Ask Plutus opens the regular mic as before.
- **Male voice:** Talk to Plutus now speaks as **Charon**, a male voice, in English with an Indian accent (Hindi in Hindi), natural pace, warm tone. Still one voice for everyone, enforced by the Worker. **Redeploy `worker/worker.js`.**
- **Welcome clips:** they are now `audio/live/intro-Charon-en.m4a` / `intro-Charon-hi.m4a` (+ fillers). If you made the Kore clips, run Actions → **live-clips** once more; until then Plutus says the welcome itself. The old `*-Kore-*.m4a` files can be deleted.
- The live call now starts inside the tap itself (the company data is gathered while the mic opens), so browsers never block the mic or the sound.
- Assets `?v=102`, cache `plutus-v102`.

### What changed in v68 — Talk to Plutus: a live voice conversation
- **"Talk to Plutus · LIVE"** in the Ask Plutus panel: a real conversation instead of ask → wait → listen. Just talk; Plutus answers in about a second, and you can interrupt it mid-sentence. Built on Google's Gemini Live, the same design as Nishpaksh's voice guide (instant welcome clip, noise gate, seamless audio, watchdog that un-sticks a silent answer, 45 s quiet / 8 min limits), adapted to Plutus.
- **What Plutus-specific means here:**
  - **Big documents:** the annual report and con calls are not stuffed into the conversation. The guide calls `search_report` and the page answers with the best passages (the same search Ask Plutus uses); while documents are still being prepared it says so and answers from the screener figures.
  - **Exact numbers:** only the company data on the page and the passages count. Every figure the guide says is checked in the browser; one that is in none of its sources gets a ⚠ under the caption. Each answer shows **From:** (e.g. *Annual report FY26 + Q2 FY27 call*).
  - **Points at the page:** "show me the peers" scrolls to the Peer arena and outlines it (`show_section`: about, business results, key numbers, business model, business metrics, trajectory, shareholding, peers, strengths & weaknesses, news). On phones a **View** link tucks the panel away.
  - **No advice:** no buy / sell / hold, no price targets; losses are said in words ("fell 12 percent"), never "minus"; amounts in crore and lakh.
  - **Any language:** answers in the language you speak — English, Hindi, Hinglish or any other — and switches when you do.
  - **No logins:** 3 live conversations an hour and 10 a day per visitor, at most 3 running site-wide at once (all adjustable).
- **One voice for everyone:** Kore, speaking English with an Indian accent (Hindi in Hindi), at a natural pace and a warm tone. There is no voice picker; the Worker enforces it. It runs on Gemini's free tier.
- **Controls:** Mute, End, Skip intro.
- **Falls back cleanly:** no mic permission, the hourly limit, Live switched off or unavailable → a plain message, and the regular mic / typed Ask Plutus keeps working (typed questions are unchanged).
- **Worker:** new `POST /live-token` — checks the site origin, counts the visitor, builds the fixed rules + the page's facts, and mints a **one-use Gemini token** locked to the model, instruction and tools (the Gemini key never reaches the browser). `/caps` is v13 and reports `live`.
- **Recordings (optional, faster start):** `scripts/live_clips.py` + Actions workflow **live-clips** make `audio/live/intro-Kore-en.m4a` / `intro-Kore-hi.m4a` and three "let me check the report" fillers per language with Gemini TTS (8 small files; one run on the free quota). Until they exist, the guide says the welcome itself (a few seconds slower).
- **Setup (once):**
  1. Cloudflare → Worker → Settings → Variables: add secret **`GEMINI_API_KEY`** (from Google AI Studio; optional `GEMINI_API_KEY_2`…`_5` for more free quota). Keys live only in Cloudflare secrets, never in the repo.
  2. Optional: `LIVE_MODEL` (default `gemini-3.8-live`; a retired model name here is ignored), `LIVE_HOURLY`, `LIVE_DAILY`, `LIVE_CONCURRENT`, `LIVE_MAX_SECONDS`, `LIVE_ENABLED=0` to switch it off.
  3. **Redeploy `worker/worker.js`.** The button appears once `/caps` says `live: true`.
  4. Optional: GitHub → Settings → Secrets → Actions: `GEMINI_API_KEY`, then Actions → **live-clips** → Run workflow.
- New files: `js/talk.js`, `tests/talk.test.js` (`node tests/talk.test.js`), `audio/live/intro.json`, `scripts/live_clips.py`, `.github/workflows/live-clips.yml`.
- Assets `?v=101`, cache `plutus-v101`.

### What changed in v67 — Correct event labels in the news sidebar
- **Regulatory before "Big order":** any authority (EPFO, ESIC, GST / tax, customs, SEBI, RBI, courts, tribunals, NCLT, NGT, pollution boards, USFDA, CCI, stock exchanges …) or penalty wording (penalty, fine, violation, non-compliance, show-cause / demand notice, raid, probe, attachment, imposes, levied, "Action(s) initiated or orders passed") makes an item Regulatory — e.g. "receives EPFO order of ₹36.36 lakh for PF violations" is no longer a Big order.
- **Big order** must read like a business win (bags / wins / secures an order, contract, project; LoA; purchase or work order; L1 bidder) and be worth at least ₹1 crore — never a few lakh, never an authority's order. "Order book" is not an event.
- **Fewer false labels:** employee / Diwali / performance bonuses are not "Bonus"; land, talent or customer acquisition is not "Takeover"; brokerages' rating changes (buy / sell / target price) are not "Credit rating"; auditor and scrutiniser appointments are not "Management"; "Notice of AGM / board meeting" is not regulatory; "Bank" no longer matches "ban".
- Checked against 72 headlines and filing titles.
- Assets `?v=100`, cache `plutus-v100`.

### What changed in v66 — Company events and exchange announcements in "Latest In News"
- **Corporate actions:** bonus, split, dividend, buyback and rights issues from the exchange, with ex-dates; upcoming ones flagged.
- **Key events:** every exchange filing and headline is sorted into the event a shareholder acts on — Takeover / M&A, Bonus, Split, Buyback, Dividend, Big order, Regulatory (SEBI, RBI, tax, court, USFDA …), Credit rating (CRISIL, ICRA, CARE, India Ratings …), Fund raise, Results, Promoter / stake, Management — each with its own coloured label. The same event from a filing and the press is shown once (the filing preferred). A third news search looks for takeovers, open offers, bonus, splits, big orders, SEBI action and rating changes.
- **Announcements:** the company's filings from the last 3 months (linked to the PDF), with routine ones (trading window, newspaper notices, duplicate certificates, compliance certificates …) behind "Show routine filings". "All ↗" opens the exchange page.
- **Filters:** All · Events · Filings · News, with counts. Headlines (company + industry) are unchanged.
- **Worker:** new route `?corp=<NSE symbol>&bse=<BSE code>` — NSE corporate announcements and corporate actions (with the cookies NSE's home page sets), falling back to BSE's API; cached 30 min, last good copy kept 3 days. **Redeploy `worker/worker.js`.** If both exchanges refuse, key events still come from the news.
- The BSE scrip code is read from the screener.in page (`bseCode`).
- Assets `?v=99`, cache `plutus-v99`.

### What changed in v65 — Business Metrics fill each row
- **Business Metrics** are now one grid that fills each row before starting the next, instead of a separate block (and half-empty row) per business segment. The segment (Jio, Retail, O2C …) is a small label on each card.
- **Fix:** metric names no longer show a stray pill outline (a class-name clash with the v61 count badges, now `.bm-cnt`).
- Assets `?v=98`, cache `plutus-v98`.

### What changed in v64 — Business model cards open by default
- Income statement, "Its edge" and "What could hurt it" now start expanded (tap the heading to collapse). The other explanations stay behind "Show details".
- Assets `?v=97`, cache `plutus-v97`.

### What changed in v63 — Light by default, borderless ticker
- **Light mode by default:** every new visit opens in light mode. Switching to dark lasts for that browser tab only (sessionStorage `plutus.theme.v2`); the old saved choice (`plutus.theme.v1`) is cleared.
- **Home-page ticker:** no border or background; it runs from the left edge of the screen to the dark-mode switch and fades out softly on both sides.
- Assets `?v=96`, cache `plutus-v96`.

### What changed in v62 — vs Nifty 50, cleaner tables, responsive everywhere
- **Stress test → "vs Nifty 50" section:** crises where you fell less than the Nifty, downside and upside capture, months you beat it; growth of ₹100 against the Nifty (last 10 years), every past crisis side by side, and a You vs Nifty table (yearly return, volatility, 1-month VaR 99% and expected shortfall, max drawdown, worst crisis, beta) marked Better / Worse. New engine function `vsNifty`.
- **Table fix:** tables on the stress page no longer show a white first column on the beige page; "via fund" tags sit neatly under the name.
- **Responsive:** checked home, stock, screener, compare and stress pages at 320–1920 px. Screener / Stress test buttons turn icon-only under 900 px; on phones, stock pages keep the search box and a short "Median" switch in the top bar; the scenario picker wraps; Key Numbers stay two columns on the smallest phones; paragraphs are left-aligned (not justified) on phones.
- **Brackets, not red:** the income statement shows deductions in brackets in neutral colour; the price change under a company name shows a fall as ▼ (21.50) (0.61%) with only the arrow in red.
- Assets `?v=95`, cache `plutus-v95`.

### What changed in v61 — Crisp stress dashboard, quieter business model, ticker in the top bar
- **Stress test rebuilt as a dashboard.** A stress-zone gauge (Low / Moderate / Elevated / High / Severe, score 0–100 from worst-case loss vs your limit, 1-month VaR, beta, concentration, liquidity and today's volatility) heads six sections of metric cards and charts:
  - *Stress impact* — stressed P&L, stressed return, stressed value (NAV), return needed to recover, recovery period; pick any of 30 scenarios (or click a bar in the all-scenarios chart); crisis replay folded away.
  - *Downside risk* — historical VaR 95% and 99%, stressed VaR, expected shortfall (1 day / 10 days / 1 month), maximum drawdown; return histogram with VaR lines and a drawdown chart.
  - *Market & macro* — beta, downside beta, stressed volatility, and the impact of rates up 2%, rupee 10% weaker, crude up 25%, P/E down 20% and the market down 10%, with a sensitivity chart.
  - *Diversification* — top-5 exposure, HHI, average and stressed (crisis-day) correlation, correlation heatmap (normal / in crises), sector concentration, component VaR and marginal VaR by holding.
  - *Liquidity* — days to sell everything, half sold in, stressed cost of selling, liquidity-adjusted loss.
  - Every number has an "i" for its definition; "Show explanations" opens them all. Method and data checks are folded away.
- New engine functions: `betas`, `stressedVol`, `corrMatrix`, `componentVaR`, `peCompression`, `cagr`, `recovery`, `stressZone`. Monte Carlo and the long text sections are no longer shown.
- **Business model:** the one-line summary and item names only; "Show details" reveals the explanations. Income statement (with revenue and net margin in its header), edge and risks are collapsed cards.
- **Market ticker** moved into the top bar, in line with the dark-mode switch; pause button removed (it still pauses on hover).
- Assets `?v=94`, cache `plutus-v94`.

### What changed in v60 — Live market ticker on the home page
- **A strip that moves continuously across the top of the home page:** Nifty 50, Sensex, Nifty Bank, India VIX; S&P 500, Dow Jones, Nasdaq, FTSE 100, DAX, CAC 40, Nikkei 225, Hang Seng, Shanghai; gold, silver, Brent and WTI crude, natural gas, copper; and USD / INR.
- **Top gainer and top loser** of the day in the Nifty 500, with price and change; tap either to open the company.
- Each item shows the price, the change and the % change with a green up or red down arrow. Falls are in brackets (the arrow carries the colour, the numbers don't).
- Pauses on hover or with the pause button; refreshes every 2 minutes; still list instead of motion for reduced-motion settings; home page only.
- **Worker:** new route `?ticker=1` — one Yahoo quote call for the markets and five for the Nifty 500 (symbols from `data/screen/universe.json` on GitHub), shared by all visitors through a 2-minute cache. **Redeploy `worker/worker.js`**; until then the ticker shows the markets only (no gainer / loser).
- Assets `?v=93`, cache `plutus-v93`.

### What changed in v59 — Every holding of a fund is shown and used
- **All stocks used:** the 60-stock cap and the 97% cut-off are gone; up to 250 stocks per fund are matched and tested.
- **"Show all N holdings"** under each fund lists three groups: stocks tested; stocks that couldn't be matched to an NSE listing (greyed); cash, bonds and other assets (greyed) — each with its count and share of the fund.
- **Better classification:** Groww's own type label decides what is a stock, so companies with words like "cash", "deposit" or "futures" in their names are no longer mistaken for cash.
- **Results note** says how many of a fund's stocks were tested, and how many weren't matched or had no price history.
- Assets `?v=92`, cache `plutus-v92`.

### What changed in v58 — Mutual funds are tested through their stocks
- **Look-through:** an equity mutual fund is no longer one line. Plutus fetches the fund's latest published portfolio (from Groww, through the Worker), matches its stocks to NSE listings (screener.in names first, then Yahoo search) and tests the fund as those stocks — up to its 60 biggest, with cash, bonds and unmatched stocks spread across them in proportion.
- **Combined with your own stocks:** a stock you hold directly and through a fund becomes one line ("direct + via …"), so concentration, risk share and crisis losses reflect your true exposure.
- **Under each fund in your holdings:** a "Test its stocks" switch, the number of stocks and portfolio month, and "Show stocks" with each stock's weight in the fund.
- **Safe fallbacks:** a fund under 80% in stocks (hybrid, debt), or one whose portfolio can't be fetched or matched (under 60% of its stocks), is tested on its daily NAV as before. "Your mutual funds" in the results says which way each fund was tested.
- **Long tables** (risk contribution, crisis drivers, factor detail, data checks) show the first 15 holdings with "Show all".
- **Worker:** new route `?mfh=<AMFI code>&q=<scheme name>` (cached 12 h, last good copy kept 30 days). Groww's endpoints are unofficial and may change or be blocked; if they fail, funds fall back to NAV. **Redeploy `worker/worker.js` to Cloudflare** for this to work.
- Assets `?v=91`, cache `plutus-v91`.

### What changed in v57 — Key terms highlighted and a live crisis replay
- **Key terms stand out:** VaR, expected shortfall, stressed VaR, beta, volatility, drawdown, correlation, Monte Carlo, reverse stress test, factor model, sensitivity, risk contribution, P/E, EPS, credit losses, price impact, liquidity and more are shown as highlighted pills the first time they appear in each section; hover or tap any of them for a plain-English definition.
- **"Watch your portfolio live through a crisis":** an animated replay of your holdings' real day-by-day moves on today's ₹ value, against the Nifty 50 and your loss limit. Pick from the 8 worst crises, play / pause / replay, 1× / 2× / 4× speed. A live readout shows date, value, loss and phase; a badge pops when the loss limit is crossed; the low point is marked; a one-line summary appears at the end. Starts when scrolled into view; respects reduced-motion settings.
- **Key numbers count up** when the results appear.
- Assets `?v=90`, cache `plutus-v90`.

### What changed in v56 — Stress test rebuilt on the full stress-testing framework
- **Eight tests, one page, in order:** 01 Historical stress · 02 Hypothetical stress · 03 Factor sensitivity · 04 Business stress · 05 Monte Carlo · 06 Reverse stress test · 07 Liquidity stress · 08 Risk breakdown · 09 Data and method. The sticky bar jumps to each and follows the scroll.
- **Loss limit:** set the loss you can't accept (default 30%, saved in the browser). Every scenario beyond it is flagged; the summary says how many break it; the reverse stress test works back from it.
- **Results at a glance:** limit alert, risk-vs-market badge, six key numbers (portfolio value, worst-case loss, loss in a bad month = 30-day VaR, loss in a bad year = Monte Carlo 95% VaR, volatility, days to sell half), every scenario on one chart with the limit line, "What this means" and "What moves the worst crisis most" (information, not advice).
- **Historical:** 14 crises (added European debt crisis 2011, China crash 2015–16, Russia–Ukraine 2022, 2022 global rate hikes) with worst day, worst month, deepest fall and recovery time for each, plus holding and sector contributions.
- **Hypothetical:** 16 ready scenarios — market crashes (Nifty / midcap / smallcap), economic shocks (rates, rupee, crude, stagflation) and sector shocks (banking credit losses, IT spending, FMCG costs, auto demand, pharma, oil & gas, real estate, infrastructure) — plus a builder with midcap and smallcap sliders. Mid and small caps use SEBI's market-cap ranks.
- **Factor sensitivity:** the portfolio's beta to the market, size, sectors, rupee and crude, with ±10% effects; per-holding detail.
- **Business stress:** revenue, margin, interest-cost and P/E shocks (mild / moderate / severe) turned into stressed EPS and stressed price from screener.in financials; banks via credit losses.
- **Monte Carlo:** historical bootstrap and a fat-tailed Student-t simulation side by side — 1-year 95% / 99% VaR, expected shortfall, chance of a loss.
- **Reverse stress test:** five routes to your limit (market alone, broad crash, repeat of the worst crisis, one sector, business deterioration) and whether each has happened before.
- **Liquidity:** days to sell at normal and halved volume, the cost of selling (spread + square-root price impact) and a liquidity-adjusted worst case.
- **Risk breakdown:** key measures table, risk contribution by holding and by sector (shares of volatility), VaR three ways, stressed VaR, Kupiec check, crash-day diversification.
- **Design:** clear H1 → H2 → H3 hierarchy, a "Key finding" at the top of each section, key numbers in bold, key terms with hover / tap definitions, chart key, no minus signs (losses are labelled as losses; falls are written in words).
- **Data job:** `scripts/build_risk.py` now also fetches Nifty Midcap and Smallcap indices (several tickers tried). Re-run Actions → "Build stress test data" once.
- Assets `?v=89`, cache `plutus-v89`.

### What changed in v55 — Ask Plutus: the same, best answer every time
- **Waits for the annual report.** A question that names the annual report (even with the con call) is held until the report has loaded, instead of being answered from the con calls alone.
- **Fair share for both documents.** "Compare the report with the call" / "what the report says that the call didn't" questions get 16 passages split evenly between the annual report and the calls (was 9, with the calls taking at least 5). "List every / all…" questions also get 16, with up to 8 from one section (was 4).
- **Steadier answers (Worker).** Temperature 0 for every AI service, so the same passages give the same answer. Broad questions must come back thorough and well cited; a thin answer is passed to the next service (kept as a fallback). Only good answers are cached, under a new cache key, so weak answers cached earlier are dropped.
- **New prompt rule (6c)** for comparisons: list each item from the report with its source, then say for each whether the call discussed it.
- **Redeploy the Worker** (`worker/worker.js`). Assets `?v=88`, cache `plutus-v88`.

### What changed in v54
- Stress test results are now one continuous page, like a stock page: numbered sections (01 Overview … 07 Data and method) one after another. The sticky bar jumps to a section when tapped and highlights the section you're reading as you scroll. All charts draw straight away. Assets `?v=87`, cache `plutus-v87`.

### What changed in v53
- Business results: "Show numbers" now sits to the right of the Yearly / Quarterly switch.
- Navbar: Screener and Stress test sit together as a pair (10px apart), with even 20px spacing around them.
- Stress test holdings: a remove (bin) button on every row, alongside "Clear all". On phones each holding is a small card (name and remove on top, value and weight below), so nothing runs off the screen.
- Stress test result tabs use the same full-width section bar as the stock pages (Overview … Data and method spread across the width, underline on the active one).
- Assets `?v=86`, cache `plutus-v86`.

### What changed in v52
- The navbar no longer shows the Screener button while you're on the screener. Assets `?v=85`, cache `plutus-v85`.

### What changed in v51
- The navbar no longer shows the Stress test button while you're on the stress test page. Assets `?v=84`, cache `plutus-v84`.

### What changed in v50 — Stress test, redesigned
- **Home:** a third hero tab, **Stress test** (beside Search a stock and Screen stocks): add a stock you own, or start from a sample portfolio, your broker's CSV or mutual funds. The home navbar is now just the theme switch (no bar, no Screener / Stress test buttons); "Stress test your portfolio" under the search box is gone.
- **Stress test navbar** now has the "Search another company" box, like the other pages.
- **Holdings:** enter ₹ value or shares; every row has an editable **weight %** (others rescale so the total stays the same), an editable **portfolio value**, **Equal weights** and one **Clear all** button instead of a × on every row (set a value or weight to 0 to remove one). Share counts show their ₹ value once the price loads.
- **Results:** a summary first — risk compared with the market (badge), worst past crash, a bad day, **a bad month (30-day VaR)**, days to sell half, and a plain-language "What this means" — then tabs: Overview · Past crashes · What if… · Risk numbers · Selling · Next 12 months · Data and method. "?" marks explain every measure.
- **Stronger maths (js/stress-engine.js):** 1-, 10- and 30-day VaR from overlapping real-history windows (no √t shortcut), expected shortfall, EWMA "recent conditions" VaR, Cornish-Fisher fat-tail VaR, Basel-style stressed VaR (worst 250-day window since 2004), Kupiec back-test, each holding's share of worst-day losses (component ES), concentration (largest, top 5, effective number of holdings, biggest sector), worst peak-to-trough fall since 2004 and its recovery, Blume-adjusted betas, a 90% range on crash results for holdings that weren't listed, and per-holding data checks (short history, thin trading, stale price). NBFCs now map to Nifty Financial Services, not Nifty Bank.
- Assets `?v=83`, cache `plutus-v83`.

### What changed in v49
- Stress test → **Add a mutual fund**: suggestions now show the full fund name with plan and option underneath (Direct · Growth first), with arrow keys and Enter. The amount is entered in a proper dialog (₹ value now, or units at the latest NAV) instead of a browser prompt. Assets `?v=82`, cache `plutus-v82`.

### What changed in v48 — Portfolio stress test (`#/stress`)
- **New page, "Stress test"** (top bar, home page, and a "Stress test these" button on screener results). Add holdings by search, a broker holdings CSV (Zerodha / Groww / Upstox / generic), mutual funds (via MFapi.in), or the sample portfolio. Holdings are saved only in the browser; "Copy share link" puts them in the URL.
- **What it shows:** 10 Indian crash replays (2004 election → early-2026 sell-off) next to the Nifty; loss by holding with a "−10%" what-if; loss by sector heat map; a shock builder (Nifty, two sectors, USD/INR, crude, 8 presets); loss vs Nifty fall; reverse stress test; 1-day / 10-day VaR and expected shortfall with a Kupiec model check; crash-day beta and correlation; days to sell 25 / 50 / 100 % by SEBI's AMFI method; a 10,000-path one-year Monte Carlo; a plain-language summary; Save as PDF.
- **How:** `js/stress-engine.js` (all maths, testable under Node) + `js/stress.js` (page) + `css/stress.css`. Stocks not listed during a crash are estimated with a factor model (3 years of weekly returns on the Nifty, their sector index, USD/INR and crude) and marked "est.".
- **Data:** new job `scripts/build_risk.py` + `.github/workflows/risk-data.yml` → `data/risk/factors.json` and `data/risk/s/<SYMBOL>.json` (daily returns since 2004 in basis points, 3-month / 1-year average volume). Runs on weekdays at 18:10 IST. Until it has run once, the page falls back to live Yahoo data (market and rupee only).
- **Worker:** `api.mfapi.in` added to the proxy allow-list, fetched without Yahoo's cookies. Redeploy the Worker for mutual funds to work when MFapi blocks direct browser calls.
- **Setup:** upload the files → redeploy the Worker → Actions → "Build stress test data" → Run workflow (about 10–20 minutes for the Nifty 500). Assets `?v=81`, cache `plutus-v81`.

### What changed in v47
- Screener: **Run query** now shows a loading state (spinner on the button, "Screening N companies…" with skeleton rows) for at least 0.7 s, then the results fade in. Ready-made chips and links from the home page get the same. Assets `?v=80`, cache `plutus-v80`.

### What changed in v46
- Home page is about 20% smaller on tablets and desktops (title, toggle, search box, chips, Compare button). Phones unchanged. Assets `?v=79`, cache `plutus-v79`.

### What changed in v45
- Home page rows now follow the toggle: **Search a stock** shows the "Try" company chips and "Compare stocks side by side"; **Screen stocks** shows only the "Screens" chips. Assets `?v=78`, cache `plutus-v78`.

### What changed in v44 — the screener, up front on the home page
- **Search / Screen toggle (home):** a two-way switch above the big box. "Screen stocks" turns it into a condition box with field suggestions and a Run screen button; Enter opens `#/screen/<query>`. The choice is remembered for the browser session.
- **Ready-made screens (home):** a "Screens" row of one-tap chips (Quality compounders, Debt-free & growing, Cheap and growing, High dividend, Promoters buying) plus "All screens →". Phones show the first three.
- **Top bar:** the funnel icon is now a labelled "Screener" pill (icon only on phones). The duplicate "Stock screener" link under the search box is gone; "Compare stocks" stays.
- The splash screen no longer flashes when a screener link is opened directly. Assets are `?v=77`, cache `plutus-v77`.

### What changed in v43 — the mic, made reliable and free
- **The Worker had lost its `/caps` and `/stt` routes**, so the mic always fell back to the browser's own speech recognition. That fails in Brave and Firefox, in many installed-app windows, on flaky networks, and whenever Chrome can't reach Google's speech servers. Both routes are back.
- **How the mic works now:**
  1. The browser records your question (works in Chrome, Edge, Safari, Firefox and the installed app).
  2. The Worker turns it into text with **Groq Whisper** (free; uses the `GROQ_API_KEY` the Worker already has) and detects the language.
  3. If Groq is busy or down, it uses **Cloudflare Workers AI Whisper** (free daily allowance). This needs an AI binding named `AI`: Worker → Settings → Bindings → Add → Workers AI → name `AI`.
  4. If the Worker can't be reached at all, the browser's own recognition takes over for the rest of the visit.
- A blocked microphone now gets exact steps (🔒 icon → Microphone → Allow).

### What changed in v41
- Screener subtitle stays on one line on wide screens.
- **Peer Arena only lists companies that open properly on PLUTUS.**
  - Each candidate peer's 1-year price history is checked first. Companies with no share-price data (many SME / BSE-only listings such as numeric BSE codes) are skipped, and the next-closest company takes their place.
  - The same check fills each peer's **1-year return**, which used to show "—".

### What changed in v40
- Ask Plutus no longer refuses questions about the newest quarter (e.g. "AUM in Q2 FY27" for Bajaj Finance) when the Q2 FY27 call is loaded.
  - Each call's financial year now comes from its own label ("Q2 FY2027") or date (Indian April–March year), not from a stored value that could be wrong (FY2010, FY2004…).
  - The bot only refuses when no document mentions the year at all.
- Report job: con-call periods are taken from the call's date, so mislabels like "Q4 FY2025" for an April 2026 call no longer happen. Existing reports are corrected on their next refresh, or straight away with force.

### What changed in v39
- Screener subtitle shortened to the example query, the units and the index covered.
- Business Model: the AI sometimes leaked one of its own field names ("edge") into the expenditure list as an item. Such entries are now dropped, including from cached answers.
- Business Metrics:
  - Sources are always readable ("Con call · Oct 2026 · p. 3", "Investor presentation · Oct 2026", "Annual report FY26"), never a file label or link.
  - The change pill appears only for a real comparison ("up 26.5% YoY"), not a restatement like "came in at 4.6%".
  - The report job gives NSE transcripts readable titles.

### What changed in v38
- Visitors no longer see setup or technical messages (Worker, Groq key, GitHub, Cloudflare, "v11"…) in Ask Plutus, Peer Arena, the Business Model or the screener. They get a plain "not available right now" message instead, and the technical reason goes to the browser console for the site owner.
- **Business Metrics cards redesigned:**
  - 2–4 roomy cards per row (they were 5 cramped ones).
  - The name is in normal case; a note in brackets becomes a sub-line ("Utilization · including trainees").
  - A large value with a light unit.
  - The period and a neutral ▲/▼ change pill. No green/red, because for attrition, DSO or costs "down" is good.
  - A quiet footer with the source (tap for the quote and document link) and "Ask ›".

### What changed in v36
- **Shareholding over time → Show numbers:** a table of each group's actual holding % (Promoters, FIIs, DIIs, Government, Public) plus the number of shareholders, quarter by quarter (or year by year with the Yearly switch), with the latest quarter on the right.

### What changed in v35 — Business Metrics
- **New dashboard section, "Business Metrics":** the operating numbers each company reports about itself, e.g. Jio ARPU and subscribers, retail store count, order book, volumes, realisation, deal wins, AUM, CASA. Latest value only, grouped by segment.
  - Each card shows the period and any change the company states, a source link (document and page) with the exact quoted line, and an "Ask Plutus ›" shortcut.
  - Picked by AI through the Worker's new `/kpis` route. A figure is kept only if it appears word for word in the passage it cites. Results are cached per company and document set.
- **Investor presentations:** the report job now also reads the newest 2 investor presentations listed on screener.in (doc type `presentation`). They hold most KPI tables, and Ask Plutus can use them too. Existing reports pick them up on their next refresh, or straight away if you run **Prepare annual report** with force.
- Companies whose documents aren't prepared yet show a "Prepare them with Ask Plutus" button.

### What changed in v33 — Stock screener (`#/screen`)
- **Screen page:** filter the Nifty 500 with screener.in-style queries, e.g. `Market Capitalization > 5000 AND ROCE > 20 AND Debt to equity < 0.5`.
  - AND / OR / NOT, brackets, + − × ÷, comparing two fields (`Price to Earning < Industry PE * 0.8`), and short names (mcap, roce, pe, d/e…). Money is in ₹ crore, % are plain numbers, and `5k` / `5,000` both work.
  - Field names autocomplete as you type. A misspelled name gets "Did you mean…?". **All fields** lists the 45 fields with short explanations.
  - Ten ready-made screens (quality compounders, debt-free and growing, GARP, high dividend, below industry P/E…). You can save your own; they're kept in the browser.
  - Results are a sortable table showing the columns your query uses. Click a company to open its dashboard, tick 2–4 to **Compare**, or download a CSV. The query is in the link (`#/screen/<query>`), so a screen can be shared.
  - Opened from the home page ("Stock screener") and the ⧩ button in the top bar.
- **Data:** `data/screen/universe.json` comes from `scripts/build_screen.py` through the new workflow `.github/workflows/screen-data.yml`.
  - Weekly (Sunday 02:00 IST): every Nifty 500 company's screener.in page is read through the Worker (~30–60 min).
  - Weekdays at 17:30 IST: prices, market cap and the price-based ratios (P/E, P/B, yield, EV/EBITDA, PEG, distance from the 52-week high) are refreshed from Yahoo.
  - Run it once by hand with mode `full`.

### What changed in v32
- Ask Plutus: the "Answer from" switch is laid out properly. A generic `.loading` style had stretched the Annual report button; it now uses its own class. Con calls shows a spinner while it loads instead of "none found".
- Con calls: when screener.in's newest listed call is older than ~6 months (e.g. ITC's 2023 hotels-demerger call), the job also searches NSE filings and the company website, and the newest calls win. If even the newest call is over ~9 months old, the bot warns that the company may not hold regular earnings calls. The status line shows the latest call's date.

### What changed in v31 — "Answer from" switch in Ask Plutus
- A switch above the input, **All · Annual report · Con calls**. It is remembered between visits and defaults to All, which keeps the automatic choice. A question that names a source ("in the con call…", "in the annual report…") uses that source for that question only.
- Every answer shows where it came from, e.g. "From: Q2 FY27 call + Annual report FY26".
- The suggested questions and the input placeholder follow the switch.
- "Con calls · none found" is dimmed (tap to search again), and "Annual report" shows a spinner while it is still loading. A question for the annual report waits for it and is then answered automatically.

### What changed in v30 — better guidance answers
- Guidance, outlook, demand, pricing and "what did management say" questions now search the **con-call transcripts first**: at least 5 of the 9 passages sent to the AI come from the calls, latest call first.
- The answer prompt (Worker): when no numeric guidance is given, the bot says so **once**, then gives management's direction, drivers, targets and what they told analysts, naming the call it came from.

### What changed in v29 — news for shareholders
- **Short or acronym company names** (EPL, SRF, ITC…) are searched as "EPL Ltd" / "EPL Limited", with football, cricket and film words excluded. A headline is kept only when it is clearly about the listed company: shares, NSE/BSE, crore, results, dividend, the company's industry (e.g. packaging), or its full legal name.
- Sport, film and celebrity headlines are dropped for every company unless they're plainly about the business.
- **Ranked for shareholders:** results, guidance, dividends, buybacks, orders, deals, stake and promoter moves, ratings, management changes and regulatory action come first. Expansion, demand and policy come next. "Stocks to buy", "top gainers", live market blogs and multi-stock lists sink. Nothing older than about 4 months is shown.
- A second company search looks specifically for those shareholder events.

### What changed in v28 — Ask Plutus con-call answers
- **"List all the questions"** appears at once, with each question shortened locally; the AI's cleaner wording replaces it in place a few seconds later (all batches at once). No more second "typing" box.
- **"What answers did management give?"** (or the new button under the question list) shows each question with management's reply, who answered, and the exact words. Short AI summaries come from the Worker's new `/alist` route. Asking about answers no longer repeats the questions.
- Typed English questions skip the extra "rewrite the question" AI call (kept for speech, follow-ups and other languages), so answers come back faster.
- The same note never shows twice in a row.

### What changed in v27 — documents ready faster
- **Con calls first:** the job reads the transcripts (in parallel) before the annual report and publishes them straight away, so con-call questions work about a minute in. The annual report follows, and the bot switches over automatically. If the annual report fails, the con calls stay usable.
- **No waiting for GitHub Pages:** the bot and the bank cards also read the file straight from the repo (`REPORTS_RAW` in `js/config.js`) the moment it's saved. The bot checks every 5 s for the first 5 minutes.
- **Faster job:** a company request downloads only the scripts and that company's file, not every report already made. The slow table detection runs only on the financial-statement pages (at most 60).

### What changed in v26 — con-call transcripts found again
- The report job (`scripts/prepare_report.py`) reads screener.in **through the Cloudflare Worker**: screener blocks GitHub's machines, so its con-call list and annual-report links were never reached and only NSE's (often empty) filings were tried. BSE/NSE PDFs are downloaded with exchange-style headers, and through the Worker's new `?doc=` route if the exchange refuses.
- Worker: `?doc=` route for BSE/NSE document files. Only accepted GitHub jobs count towards the hourly limits.
- Ask Plutus shows the real reason when a job can't start: your hourly limit, the site-wide limit, or a GitHub setup problem with its status code.
- Bank CAR/CASA cards no longer start the document job on their own.
- **Nifty 200 pre-built:** a new workflow, `.github/workflows/prebuild-nifty200.yml`, prepares the annual report and con calls for every Nifty 200 company in advance (list read from NSE each run), so Ask Plutus opens instantly for them. Run it once by hand; after that it runs every Sunday night and only rebuilds what changed. It can also do `nifty100` / `nifty50`.

### What changed in v25
- About the Company is back to the v23 behaviour: screener's business text, with the AI summary only when screener has none. Reliance is removed from the home page's Try chips and the search placeholder.
- Valuation History: Show numbers sits on the same line as 1M–3Y, at the same height.
- Number tables: negative values are shown in brackets, (200), not in red.

### What changed in v24
- **About the Company** is the AI's plain-English summary of what the business does, for every stock, labelled as AI-written. Screener's own About text is often the founder or promoter story; it is now only a stand-in while the summary loads, with ownership sentences and fragments removed.
- **Bank CAR and CASA** load automatically from the annual report: the figure quoted most often wins. If the report hasn't been processed yet, the job is started and the cards fill in when it's done. NBFCs show ROA instead of CASA.
- The WACC card no longer mentions internal files.
- **Show numbers** stays in the same top-right spot on Valuation History and Efficiency & Returns.
- **Business Results** has a single Show numbers / Show graphs button. It swaps all five charts for one table (revenue, profit, margins, EPS, cash flow, debt, equity) and follows the Yearly/Quarterly switch.
- **Compare → Highlights:** the ★ tally runs across the top, and "At a glance" sits below it in two columns, with no empty space.

### What changed in v22
- **Home page** fits the screen exactly: no scrolling, with a compact footer. Very short screens, like a phone in landscape, can still scroll.
- Search box placeholder: "e.g. Reliance, TCS". The **IN badge** is removed from search results and the Compare page.
- **About the Company** describes what the business does. Screener's legal-history sentences ("incorporated as…", "name changed to…", "converted into a public limited company…") are dropped, and screener's Key Points (segments, products, customers) are added. If nothing about the business is left, the AI business-model summary fills in, marked as AI-written.
- **Key Numbers:** six cards in every category, including Sales and Profit CAGR 5Y, P/B, ROCE, Interest Coverage, Promoter Holding and WACC. Banks and NBFCs get lender-specific cards (Payout, CFO, FII, CASA).
- **Show numbers (all options):** the Valuation History table lists every measure (P/E, PEG, EV/EBITDA, P/B, Market Cap/Sales) month by month for 3 years, plus a Sales & OPM table by quarter. The Efficiency & Returns table lists all six ratios year by year. The drop-down and range only choose what the graph shows, so they are hidden in table view.
- **Show numbers / Show graph** on every Trajectory chart except Share Price: a screener-style table of the chart's figures, latest period on the right. Valuation history is shown month by month. Medians appear under the table. The choice is remembered per chart.

### What changed in v21 — faster peers, quick-answer bot, centred home
- **Peers load at once.** Peer Arena and the industry median appear as soon as screener's peer list arrives (price, P/E, market cap, dividend yield, ROCE). Each peer's full figures then fill in, two at a time, and the table updates as they land. If the peers API is unavailable, the industry's company list (`/market/…/`) is used instead; Yahoo's slow industry lookup is only a last resort.
- **Faster pages.** Screener pages are slimmed (no scripts, icons or styles: about half the bytes) by the Worker and before they're stored in the tab. A page asked for twice at once is fetched once. The slow public proxies are skipped when the Worker has answered.
- **Ask Plutus quick mode.** The bot opens ready to answer from the company's screener figures (overview, pros and cons, P&L, quarters, balance sheet, cash flow, ratios). It does this while the annual report and con calls load or are prepared for the first time, and switches to them automatically. Con-call questions wait for the transcripts.
- **No more yellow "profile unavailable" bar** when data comes from screener.
- **Home:** PLUTUS and the search box are centred on the screen.
- **Key Numbers:** five cards in every category. ROCE, P/B and Interest Coverage are added. Banks and NBFCs get Profit CAGR 5Y and Promoter Holding instead.
- Worker: allows screener's `/market/…/` industry pages, slims HTML, and sends the XHR header for the peers and search endpoints. Redeploy `worker/worker.js`.

### What changed in v20 — data sources streamlined (Indian stocks only)
- **Two sources instead of six.** screener.in for fundamentals (10–12 years of P&L, balance sheet, cash flow, 12 quarters,
  ratios, shareholding, sector / industry, peer list, annual-report and con-call links); Yahoo Finance for share prices
  (and a few balance-sheet detail lines screener's page doesn't show: receivables, inventory, current assets / liabilities,
  cash, capex). Yahoo's profile, holder and ~40 peer lookups are gone.
- **About 7 requests to open a stock** (1 screener page, 1 peer list, 4 price charts incl. Nifty for beta and MAX history,
  1 statements call) plus 5 peer pages in the background — down from ~45. All screener responses are cached at the Worker.
- **Same layout.** `js/screener.js` turns a screener page into the shapes the model already used, so every section works
  unchanged; charts now show up to 12 years.
- **Peers** come from screener's own industry peer list (6 closest in size); the industry median uses them.
- **Search** uses screener's company search (Indian listings only); Try chips and Compare presets are Indian.
- **Beta** is calculated from 5 years of weekly returns against the Nifty 50.
- **Fallback:** if a screener page can't be read, the dashboard falls back to Yahoo's own profile and statements.
- **Ask Plutus documents:** `prepare_report.py` takes the annual report and con-call transcripts from screener's document
  list first (BSE / NSE / company website only as fallbacks).
- **Re-deploy `worker/worker.js`** (allows screener's search and peer endpoints).
- Cache version 51.

### What changed in v19
- **Key Numbers → new "Quality & Risk" tab** (shown by default):
  - Non-financial companies: **Piotroski F-Score** (9 health tests, each shown ✓/✗ in the ⓘ), **Altman Z-Score** (bankruptcy risk), **Beneish M-Score** (earnings-manipulation screen), **Cash Conversion** (CFO ÷ net profit, 3-year) and **ROIC − WACC spread**.
  - Banks / NBFCs: **Gross NPA %**, **Net NPA %**, **Provision Coverage (approx.)** (from screener.in, Indian banks), **Net Interest Margin (approx.)**, and **CAR** / **CASA** cards that ask Plutus to read them from the annual report.
- **New in "Add a metric":** FCF ÷ Net Profit, Net Debt ÷ EBITDA, FCF Yield, Share Count Change (dilution), Net Shareholder Yield, Gross Profitability (GP ÷ assets), Rule of 40 (software), WACC (estimated, with its assumptions).
- **Strengths & Weaknesses** now also flag: F-Score ≥7 / ≤3, Z-Score distress, M-Score red flag, cash conversion, ROIC vs cost of capital, dilution ≥3%, net debt/EBITDA >3.5×.
- **WACC assumptions** live in `js/config.js` → `WACC` (risk-free rate and equity risk premium for India / US / other). Update them occasionally.
- Industry-median comparison works for all the new metrics.
- Cache version 50.

### What changed in v18
- **Dark mode redesigned:** midnight black `#02070A` (page), electric blue `#0297DE` (main accent, charts, active toggles) and violet `#9D8CFF` (second accent, industry-median markers). All tokens in `css/style.css` → `:root[data-theme="dark"]`.
- **Trajectory → Efficiency & Returns:** a third trend chart with Debtor days, Inventory days, Days payable, Cash conversion cycle, Working capital days and ROCE %. Indian listings use screener.in's published figures (10-12 years); others are calculated from Yahoo Finance yearly statements (usually 4-5 years).
- **Business Model:** the flow legend now sits above the map.
- Cache version 48.

### What changed in v16
- **Industry median** instead of average everywhere (switch, Key Numbers, Power Stats, P/E and margin charts, peer table, strengths/weaknesses) — one unusual peer can no longer drag the comparison.
- **Key Numbers:** ROIIC and PEG are no longer shown by default; add them from the "Add a metric" search.
- **Business Model:** headline left-aligned, summary justified; the "Where each ₹100 of revenue went" chart removed; "Mini Income Statement" renamed **Income Statement**.
- **Smoother animations:** the Latest In News sidebar glides open/shut (width, height and content cross-fade; charts resize once at the end); light/dark switch reveals the new theme in a circle from the button (cross-fade on browsers without View Transitions).
- **Ask Plutus:**
  - "List all the questions asked in the con call" is answered from the **whole transcript** (every analyst, every question, in order, with the exact words one tap away); buttons list the questions from the other calls held.
  - If no con-call transcript was found, the bot says so and offers **Search again for con calls** (also in the status bar).
  - Suggested questions are half con call, half annual report.
- **Worker v16:** re-deploy `worker/worker.js` — adds `/qlist` (tidies the wording of the listed questions; the site falls back to the exact words without it), plus v15's screener.in pages and `/bizmodel`.
- Cache version 47 (`sw.js`, `?v=47` in index.html).

### What changed in v11
- **Compare stocks** — a new page (`#/compare/AAPL,MSFT,NVDA`, 2–4 companies): a card per company, plain-English
  highlights, share-price performance rebased to 100 (1Y / 5Y), a Health Scan radar, net margin by year and a full table
  with ★ on the best figure of each line. Open it from **Compare with other stocks** on any dashboard, **Compare these side
  by side** under the Peer Arena, or **Compare stocks side by side** on the home page. New files: `js/compare.js`, `css/compare.css`.
- **Photos in Corporate Governance** — officers are looked up on Wikipedia; a photo is shown only when the page clearly
  matches the person (name + business role / company). Everyone else keeps the initials badge.
- **Voice bot in any language** — see VOICE_SETUP.md ("What's new in v11"). Re-deploy `worker/worker.js` (v11).
- Cache version 31 (`sw.js`, `?v=31` in index.html).

### What changed in v6
1. **Light mode** (the default; "ivory & navy": warm paper background, white cards with soft shadows, navy text, royal-blue and gold accents) and the original dark mode. The sun / moon button in the top bar switches between them; the choice is remembered in the browser (`plutus.theme.v1`). Charts redraw in the new colours. All colours are tokens at the top of `css/style.css` (`:root` = light, `:root[data-theme="dark"]` = dark).
2. **Collapsible news sidebar** on desktop / laptop screens (1280 px and wider). It starts collapsed to a slim "Latest In News" rail with a headline count, so the dashboard fills the screen; click the rail to open it and » to close it. On smaller screens the news stays below the content.
3. **Far fewer "Signal lost" errors:**
   - **Worker bug fixed:** answers served from Cloudflare's edge cache carried `Access-Control-Allow-Origin: *, *`, which browsers reject. Every cache hit (any stock someone opened in the previous 10 minutes) failed as "Failed to fetch" — it looked like a network problem, but it wasn't. **Re-deploy `worker/worker.js` (v6)** to fix it at the source; the site also works around it with the old Worker.
   - Requests go through a small queue (max 6 at once) where the stock you're opening goes ahead of the background peer lookups, and lookups for a stock you've already left are dropped.
   - Failed requests are retried up to 4 times with growing waits, switching between Yahoo's twin hosts; then the whole page tries once more ("DATA SERVICE BUSY · RETRYING") before showing an error. As a last resort an older copy from this tab's cache is used.
   - The error screen explains what happened in plain English and has a **Try again** button (it also reloads by itself when the device comes back online).
   - Worker v6 also shares one Yahoo cookie/crumb handshake between requests that arrive together, retries a refused request on the twin host, and keeps a 24-hour "last good copy" for when Yahoo refuses.

### What changed in v4
1. Top bar (logo + search) is now fixed to the top of the screen on the stock page.
2. Search ranks results by company name only; ticker is shown as secondary text.
3. Achievements removed from Health Scan.
4. Peers are real industry peers (verified against Yahoo's industry label), chosen closest in size.
5. Company logo beside the name in search suggestions, the stock header and the peer table.
6. Industry averages are available for every metric (strip, power stats, KPI cards, P/E and margin charts, peer table) — switched on with the **Compare with industry average** switch.

### Structure
index.html
manifest.webmanifest  ← PWA manifest (name, icons, colours)
sw.js                 ← service worker (installability + offline shell)
icons/                ← app icons (192, 512, maskable, Apple touch)
css/style.css
css/news.css
css/pwa.css       ← "Install app" modal
js/config.js      ← WORKER_URL, LOGO_SOURCES
js/analysis.js    ← metrics, scores, peer ranks, strengths/weaknesses
js/app.js         ← UI, search, logos, industry peers, shareholding, routing, charts
js/news.js        ← "Latest In News" sidebar (max 10: 5 company, then 5 industry)
js/pwa.js         ← service-worker registration + one-time install modal
worker/worker.js  ← Cloudflare Worker v6 (deploy on Cloudflare, not GitHub)

### Compare with industry average
- The switch is in the fixed **top bar**, labelled **Compare with industry** on wide screens and **Industry avg** on tablets and phones. It's off by default; the choice is remembered in the browser (`plutus.compare.v1`). Each change is confirmed with a short message, which also explains the chips (↑ higher / ↓ lower, green = better, red = worse).
- When on, numbers are labelled in words: **INDUSTRY AVG 25.2×** under each headline number and in each Key Number card, with a chip such as **↑ 4% higher** / **↓ 0.5 pts lower** (narrow boxes shorten this to "AVG" and the arrow). Green = better for the company, red = worse, grey = neither. Hover or tap a chip for the full sentence, e.g. "Industry average 25.2×. This company: 4% higher than the industry — worse (lower is better here)." Power Stats get the same chip plus a marker on the meter; the score ring and the P/E and margin charts get the average too.
- Switching it on or off never moves the layout. If peers can't be found the switch is greyed out and says why on hover.

### Install as an app (PWA)
- The site is a Progressive Web App. **Every time a visitor lands on the home page** (each fresh visit or reload, or the first time they reach the home page during a visit) a modal offers to install it, until it is installed: one-tap **Install app** on Chrome/Edge/Android; the matching "menu → Install / Add to Home Screen" steps on browsers without an install button (iPhone/iPad, Firefox, in-app browsers).
- "Not now" / "Got it" only closes it for that visit. It stops for good when the app is installed (the browser reports it), when it's opened as the installed app, or when the visitor taps **I've already added it** (needed on iPhone/iPad, where Safari can't tell a website that it's on the home screen). That choice is stored in `plutus.installed.v1`; clear it to see the modal again.
- Desktop browsers get the modal when they offer one-tap install (Chrome/Edge). **To force it while testing, open the site with `?install=1`.**
- One-tap install and offline support need **HTTPS** (GitHub Pages is fine) or `localhost`.
- After you change files, bump `CACHE_VERSION` in `sw.js` and the `?v=` number in `index.html`.
- Live data (Yahoo via the Worker, Bing news, logos) is never cached by the service worker.

### Deploy
- **Worker (re-deploy — it changed in v6):** Cloudflare → Workers → your worker → Edit code → paste worker/worker.js → Deploy. Copy your current code somewhere first as a backup. v6 fixes the cache-hit CORS bug behind most "Signal lost" errors and also covers Bing News RSS and the `?og=` thumbnail lookup used by the news sidebar. Without the update the site still works (it retries around the bug), just with more requests to Yahoo.
- Put the Worker URL in js/config.js (WORKER_URL).
- **GitHub Pages:** upload the folder contents (with index.html at the top level) → Settings → Pages → Deploy from branch main / root.
- _(Recommended)_ Set ALLOWED_ORIGINS = ['https://<user>.github.io'] in the Worker and redeploy.
Run locally: python -m http.server 8080.

### Notes
- Industry median = the median of up to 6 listed peers in the same industry (closest in size), computed the same way as the company's own figures. EPS is per-share and isn't comparable across companies, so it shows n/a.
- Logos come from the company's website domain via public favicon services (see LOGO_SOURCES in config.js); a dedicated logo API can be added there. If none is found, an initials badge is shown.
- Yahoo's free data covers about 4–5 annual periods and up to 8 quarters. Many Indian companies publish cash flow and balance sheets only half-yearly or yearly, so those quarterly charts may say "No quarterly data published".
- Yahoo's endpoints are unofficial and can change without notice.
- Educational use only. Not investment advice.

### v7 — Section navigation + "Ask Plutus" voice bot
- **Sticky section bar** at the top of every stock page, above the company name and price: tabs for About the Company, Health Scan, Key Numbers, Trajectory, Shareholding, Peer Arena and Strengths & Weaknesses. Tapping a tab scrolls to that section; the tab of the section you're reading is highlighted. It stays pinned under the top bar while you scroll, and scrolls sideways on phones.
- **Ask Plutus** (voice + typed questions) answers from the company's latest annual report, with sources. Setup, how it works, limits and troubleshooting: see `VOICE_SETUP.md`.
- New files: `js/voice.js`, `css/voice.css`, `scripts/prepare_report.py`, `scripts/requirements.txt`, `.github/workflows/prepare-report.yml`, `data/report_sources.json`, `data/reports/` (filled automatically). `worker/worker.js` is now v7 (adds `POST /ask` and `POST /prepare`).
- Hide the voice bot with `VOICE_BOT: false` in `js/config.js`.
