"""Build data/risk/mf-schemes.json: every open mutual fund scheme (code + name) for the stress test's fund search.

mfapi.in lists ~38,000 schemes, most of them closed or matured. A scheme with an ISIN is still live, which
leaves about 9,500. The file is small enough (about 80 KB gzipped) for the browser to search it as you type.
"""
import json, os, sys, time, urllib.request, datetime

URL = 'https://api.mfapi.in/mf'
OUT = os.path.join(os.path.dirname(__file__), '..', 'data', 'risk', 'mf-schemes.json')

def fetch():
    last = None
    for i in range(4):
        try:
            req = urllib.request.Request(URL, headers={'User-Agent': 'plutus-mf-index/1.0'})
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.load(r)
        except Exception as e:  # network blips: wait and retry
            last = e; time.sleep(5 * (i + 1))
    raise SystemExit(f'mfapi.in unreachable: {last}')

def main():
    rows = fetch()
    live = [[int(x['schemeCode']), ' '.join(str(x['schemeName']).split())]
            for x in rows if (x.get('isinGrowth') or x.get('isinDivReinvestment')) and x.get('schemeName')]
    if len(live) < 3000:  # something is wrong upstream; keep yesterday's file
        print(f'only {len(live)} live schemes, not writing'); return
    live.sort(key=lambda r: r[1].lower())
    doc = {'asof': datetime.date.today().isoformat(), 'n': len(live), 's': live}
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(doc, f, ensure_ascii=False, separators=(',', ':'))
    print(f'wrote {len(live)} schemes')

if __name__ == '__main__':
    main()
