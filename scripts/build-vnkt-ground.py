#!/usr/bin/env python3
"""Build Kathmandu's ground map (taxiways, holds, stands) into data/ground/VNKT.json.

Lines and outlines: OpenStreetMap via the Overpass API (ODbL 1.0, (c) OpenStreetMap contributors). The output is a
derived database and is itself under the ODbL.
Names, closures, holds and jet bays: single facts read from CAAN's publications and typed in below.
  AD2  AIP Nepal AD 2 VNKT, parking charts of 1 Jul 2022
       https://e-aip.caanepal.gov.np/_uploads/_pdf/3be396ef7ed8adffe652bce83a84eb31.pdf
  S11  AIP Supplement 11/26, 5 Jun 2026
       https://e-aip.caanepal.gov.np/_uploads/_pdf/002eff4fc582f1c027d5b1684f11a8ff.pdf
  S15  AIP Supplement 15/26, 23 Dec 2026: the layout this file describes
       https://e-aip.caanepal.gov.np/_uploads/_pdf/f9b0dc6b4204b5b9235299d8ecc528ef.pdf
Values marked "measured" were scaled off the S15 drawing (5 to 10 m); no chart is copied. See DECISIONS.md.

Usage: python3 scripts/build-vnkt-ground.py [cached-overpass.json]
Without an argument it fetches from Overpass and saves the response to osm-vnkt-ground-cache.json (gitignored).
"""
import json, math, sys, time, urllib.parse, urllib.request

BBOX = "27.675,85.340,27.715,85.375"
QUERY = f"""[out:json][timeout:120];
(nwr["aeroway"]({BBOX});
 way["building"="hangar"]({BBOX}););
out geom;"""
OUT = "data/ground/VNKT.json"
CACHE = "osm-vnkt-ground-cache.json"


def fetch():
    body = urllib.parse.urlencode({"data": QUERY}).encode()
    wait = 5
    for _ in range(4):
        try:
            req = urllib.request.Request("https://overpass-api.de/api/interpreter", body,
                                         headers={"User-Agent": "atc-build/1.0"})
            raw = urllib.request.urlopen(req, timeout=120).read()
            if raw.lstrip()[:1] == b"{":
                return json.loads(raw)
        except Exception as e:  # busy server: back off and retry
            print("overpass:", e, file=sys.stderr)
        time.sleep(wait)
        wait *= 2
    sys.exit("Overpass is not answering; try again later or pass a cached response.")


if len(sys.argv) > 1:
    raw = json.load(open(sys.argv[1], encoding="utf-8"))
else:
    raw = fetch()
    json.dump(raw, open(CACHE, "w"))
WAYS = {e["id"]: e for e in raw["elements"] if e["type"] == "way"}

# ---------------------------------------------------------------- airport frame
# x = metres from the 02 threshold towards 20, y = metres right of the centreline (negative = west, the terminal
# side), on the same flat projection as src/core/geo.ts.
LAT0, LON0 = 27.683878, 85.353389
LAT1, LON1 = 27.707111, 85.363936
M = 60 * 1852
KX = M * math.cos(math.radians(27.69611))
_n, _e = (LAT1 - LAT0) * M, (LON1 - LON0) * KX
LEN = math.hypot(_n, _e)
CN, CE = _n / LEN, _e / LEN
r7 = lambda v: round(v, 7)


def ll(x, y):
    return [r7(LAT0 + (x * CN - y * CE) / M), r7(LON0 + (x * CE + y * CN) / KX)]


def xy(p):
    n, e = (p[0] - LAT0) * M, (p[1] - LON0) * KX
    return n * CN + e * CE, -n * CE + e * CN


def dms(s):
    """'274149.1928' -> degrees (ddmmss.s; dddmmss.s for a longitude)."""
    whole, _, frac = s.partition(".")
    return int(whole[:-4]) + int(whole[-4:-2]) / 60 + float(whole[-2:] + "." + (frac or "0")) / 3600


def way(i):
    if i not in WAYS:
        sys.exit(f"OSM way {i} is gone: check the map and this script's tables.")
    return [[r7(q["lat"]), r7(q["lon"])] for q in WAYS[i]["geometry"]]


# ---------------------------------------------------------------- taxiways
# OSM way -> the official name (S15). OSM still calls P and U1 "G", and has no name on S, T and J.
NAMED = {
    "B": [340948570, 1550068580],
    "C": [1550068578, 1550068577, 909580861, 340948569, 909580862],
    "D": [340948567, 909580859, 909580860],
    "E": [909580858, 1550068581],
    "F": [340948566],
    "H": [32131930, 909580841],
    "J": [27595406],
    "P": [1550068565, 1554926429],
    "S": [1559862088, 1554926422],
    "T": [1559862089, 1554926419, 1554926420, 1554926426, 1554926427],
    "U1": [909580835, 1554926428],
}
WIDTH = {"H": 25, "S": 29, "T": 29}  # S11; the others are 23 m (AD2, S11)
# Unnamed connectors: H to the maintenance and VVIP apron, the taxilane behind stands D15 to D17, the way into the
# remote apron, the lines on to the new north apron.
UNNAMED = [909580842, 220704664, 220704666, 340948571, 909580852, 909580853, 1554926421, 1554926423]
PADS = [909580854, 1453500828, 1557496092]  # turning loops on the runway ends: drawn, not taxiways
CLOSED_OSM = {"F": [1583096956]}  # F north of B

taxiways = []
for ref, ids in NAMED.items():
    for i in ids:
        pts = way(i)
        if ref == "J":  # stop at the runway edge: its end is within joining distance of B, across the runway
            pts = [p for p in pts if xy(p)[1] > 22] + [ll(2076, 24)]
        if i == 1554926429:  # drawn on round the corner: from where it leaves P's line it is S
            k = next(j for j, p in enumerate(pts) if xy(p)[0] > 2800 and xy(p)[1] > -166)
            taxiways.append({"ref": "S", "w": 23, "pts": pts[k - 1:], "status": "open"})
            pts = pts[:k]
        taxiways.append({"ref": ref, "w": WIDTH.get(ref, 23), "pts": pts, "status": "open"})
for i in UNNAMED:
    taxiways.append({"w": 23, "pts": way(i), "status": "open"})
for ref, ids in CLOSED_OSM.items():
    for i in ids:
        taxiways.append({"ref": ref, "w": 23, "pts": way(i), "status": "closed"})
# Closed or being built and not in OSM: measured. K and L reach P's southern part; Q and R (east side) are left out,
# because the drawing does not show where they end.
MEASURED = [
    ("F", "closed", [(2264, -108), (2600, -108)]),
    ("A", "closed", [(2612, 0), (2600, -108)]),
    ("U", "works", [(2492, 0), (2492, -168)]),
    ("P", "works", [(1120, -173), (-281, -173)]),
    ("K", "works", [(-118, 0), (-118, -173)]),
    ("L", "works", [(-281, 0), (-281, -173)]),
]
for ref, status, pts in MEASURED:
    taxiways.append({"ref": ref, "w": 23, "pts": [ll(*p) for p in pts], "status": status, "measured": True})

# ---------------------------------------------------------------- holds (S15; measured)
# A hold is a line across the taxiway. Runway holds lie about 75 m from the centreline.
def across(x0, x1, y):
    return [ll(x0, y), ll(x1, y)]


holds = [{"id": n, "kind": "runway", "taxiway": n, "line": across(x - w, x + w, -75)}
         for n, x, w in [("E", 790, 30), ("D", 1282, 35), ("C", 1791, 30), ("B", 2145, 50), ("T", 2769, 25), ("S", 2926, 25)]]
holds += [{"id": n, "kind": "intermediate", "taxiway": "P", "line": [ll(x, -188), ll(x, -156)]}
          for n, x in [("P1", 2845), ("P2", 2628), ("P3", 2363)]]
holds += [{"id": n, "kind": "intermediate", "taxiway": n[0] if n != "U1" else "U1", "line": across(x - 18, x + 18, -214)}
          for n, x in [("S1", 2926), ("T1", 2769), ("U1", 2500)]]

# ---------------------------------------------------------------- stands
# Jet bays: published points and largest types (AD2 chart 2-18), the line in from F out of OSM.
# maxSpan is the game's own limit: published width where it is wide, 36 m for the single-aisle bays.
BAYS = [
    ("1", 1042122212, "274149.1928", "0852124.977", "A333", 65), ("2", 1042122211, "274151.3816", "0852125.978", "A333", 65),
    ("3", 909580851, "274153.57456", "0852126.97864", "B744", 65), ("4", 909580850, "274155.75516", "0852127.97049", "B744", 65),
    ("5", 909580849, "274157.73639", "0852129.33581", "MD11", 61), ("6", 909580848, "274159.60749", "0852130.16168", "B763", 48),
    ("7", 909580847, "274201.12960", "0852130.85642", "B752", 39), ("8", 909580846, "274202.51696", "0852131.48693", "B752", 39),
    ("9", 909580845, "274203.90524", "0852132.11647", "B752", 39), ("10", 909580844, "274205.18558", "0852133.04648", "B738", 36),
    ("11", 909580843, "274206.47867", "0852133.71799", "A320", 36),
]
stands = []
for n, i, la, lo, typ, span in BAYS:
    line, stop = way(i), [r7(dms(la)), r7(dms(lo))]
    stands.append({"id": n, "area": "International", "pts": [line[0], line[1], stop], "maxType": typ, "maxSpan": span,
                   "pushback": True})
# Domestic stands that OSM still maps. D8 to D14 of the 2022 chart are left out: they would lie at or beyond the edge
# of today's apron, where the new north apron was built. D1 to D7 are taxi-through: in from H, out to the taxilane.
THROUGH = {"D1": 220704665, "D2": 909580836, "D3": 909580837, "D4": 909580838, "D5": 1550068566, "D6": 1550068567,
           "D7": 909580839}
for n, i in THROUGH.items():
    line = way(i)
    if xy(line[0])[0] > xy(line[-1])[0]:  # D1 is drawn from its far end
        line.reverse()
    # the straight run in the middle is where the aircraft stands: it stops at the far end of its longest segment
    k = max(range(1, len(line)), key=lambda j: math.dist(xy(line[j - 1]), xy(line[j])))
    if k == len(line) - 1:
        a, b = xy(line[-2]), xy(line[-1])
        line.insert(-1, ll(a[0] + (b[0] - a[0]) * 0.75, a[1] + (b[1] - a[1]) * 0.75))
    stands.append({"id": n, "area": "Domestic", "pts": line[: k + 1], "out": line[k:], "maxType": "HS-748 size",
                   "maxSpan": 31.5, "pushback": False})
for n, i in {"D15": 1550068573, "D16": 1550068572, "D17": 1550068571}.items():
    stands.append({"id": n, "area": "Domestic", "pts": way(i), "maxType": "DHC6", "maxSpan": 20, "pushback": False})
# Remote stands (AD2 chart 2-19): whole seconds only, so up to 15 m off; reached only over the runway, so not used.
for n, la, lo, typ, span, i in [
    ("R1", "274155", "0852150", "B772", 61, 909580853), ("R2", "274157", "0852149", "B772", 61, 909580853),
    ("R3", "274158", "0852148", "AT72", 27.1, 909580852), ("R4", "274159", "0852148", "AT72", 27.1, 909580852),
]:
    p = [r7(dms(la)), r7(dms(lo))]
    near = min(way(i), key=lambda q: math.dist(xy(q), xy(p)))
    stands.append({"id": n, "area": "Remote", "pts": [near, p], "maxType": typ, "maxSpan": span, "pushback": False,
                   "unused": True})

ring = lambda i: way(i)
osm = lambda i: WAYS[i].get("tags", {})
out = {
    "icao": "VNKT",
    "date": "2026-12-23",
    "source": "OpenStreetMap (Overpass API); names, closures, holds and jet bays from CAAN publications",
    "licence": "ODbL 1.0",
    "attribution": "Airport layout © OpenStreetMap contributors",
    # paved length beyond both thresholds
    "pavement": {"w": 45, "pts": [way(1453500827)[-1], way(1453500826)[0]]},
    "pads": [way(i) for i in PADS],
    "aprons": [ring(i) for i in (736369689, 736369694, 340948578, 220704670, 912639950, 1368706500)],
    "buildings": [{"name": n, "ring": ring(i)} for n, i in
                  [("International", 327224048), ("Arrivals", 327212841), ("Domestic", 185408474), ("", 207258307)]],
    "taxiways": taxiways,
    "holds": holds,
    "stands": stands,
    "areas": [
        {"name": "Apron D2", "note": "temporary, no markings", "p": ll(2767, -300)},
        {"name": "Apron D3", "note": "temporary, no markings", "p": ll(2962, -300)},
        {"name": "Remote apron", "note": "only over the runway", "p": ll(1935, 285)},
        {"name": "Maintenance", "note": "", "p": ll(2232, -235)},
        {"name": "Military", "note": "", "p": ll(2335, -310)},
    ],
}
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    f.write("\n")
print({k: len(v) for k, v in out.items() if isinstance(v, list)}, "->", OUT, "length", round(LEN))
for s in stands:
    print(s["id"], [tuple(round(v) for v in xy(p)) for p in s["pts"]], [tuple(round(v) for v in xy(p)) for p in s.get("out", [])])
