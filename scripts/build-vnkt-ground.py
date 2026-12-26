#!/usr/bin/env python3
"""Build Kathmandu's ground map (taxiways, holds, stands) into data/ground/VNKT.json.

Lines and outlines: OpenStreetMap via the Overpass API (ODbL 1.0, (c) OpenStreetMap contributors). The output is a
derived database and is itself under the ODbL.
Names, closures, holds and jet bays: single facts read from CAAN's publications and typed in below.
  AD2  AIP Nepal AD 2 VNKT, parking charts of 1 Jul 2022
       https://e-aip.caanepal.gov.np/_uploads/_pdf/3be396ef7ed8adffe652bce83a84eb31.pdf
  S11  AIP Supplement 11/26, 5 Jun 2026
       https://e-aip.caanepal.gov.np/_uploads/_pdf/002eff4fc582f1c027d5b1684f11a8ff.pdf
  S15  AIP Supplement 15/26, 23 Dec 2026: the layout of that day, and the outlines of what is being built
       https://e-aip.caanepal.gov.np/_uploads/_pdf/f9b0dc6b4204b5b9235299d8ecc528ef.pdf
The map shows the airport with that building work FINISHED: a game's layout, not today's. See DECISIONS.md.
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
# Pavement beside the runway that is no taxiway, as solid shapes: the turn pad at the runway 20 end (a clean shape in the
# place of OSM 909580854, see turn_pad), and the square corner where L meets the runway's end. The two older loops at the 02 end (1453500828 and
# 1557496092) are left out: L and K take their place, and L is built over one of them.


def turn_pad(x, y0, r, lead, edge):
    """The line round a turn pad and the pad's outer edge. The line leaves the centreline (at y0) `lead` metres before x,
    runs straight on to a circle of radius r that touches the centreline at x, and follows it round and back."""
    cy = y0 + r
    a = 2 * math.atan(r / lead)  # the angle it leaves at
    ring = lambda q, frm, to, n: [(x + q * math.sin(t), cy + q * math.cos(t)) for t in (frm + (to - frm) * k / n for k in range(n + 1))]
    blend = 45  # radius of the first bend
    b = blend * math.tan(a / 2)
    line = [(x - lead - b + blend * math.sin(t), y0 + blend * (1 - math.cos(t))) for t in (a * k / 10 for k in range(11))]
    line += ring(r, -a, math.pi, 60)
    q = r + edge
    start = x - q * math.sin(a) - (cy + q * math.cos(a) - 20) / math.tan(a)
    return line, [(start, 20)] + ring(q, -a, math.pi / 2 - 0.22, 40) + [(x + q * math.cos(0.22), 20)]


PAD_LINE, PAD_EDGE = turn_pad(3007, 2, 26, 73, 14.5)

ENTRY = {"S": 2927.3, "T": 2769.6}  # where they meet the runway

taxiways = []
for ref, ids in NAMED.items():
    for i in ids:
        pts = way(i)
        if ref == "J":  # stop at the runway edge: its end is within joining distance of B, across the runway
            pts = [p for p in pts if xy(p)[1] > 22][1:] + [ll(2076, 24)]
            pts.insert(0, ll(1712, 344))  # not quite to the apron's edge
        if i == 1554926429:  # drawn on round the corner: from where it leaves P's line it is S
            k = next(j for j, p in enumerate(pts) if xy(p)[0] > 2800 and xy(p)[1] > -166)
            taxiways.append({"ref": "S", "w": 23, "pts": pts[k - 1:], "status": "open"})
            pts = pts[:k]
        if ref in "ST":  # the last bit on to the runway is drawn below, as curves
            pts = [p for p in pts if xy(p)[1] < -36] + ([ll(ENTRY[ref], -33)] if xy(pts[-1])[1] > -36 else []) \
                if xy(pts[-1])[1] > -36 else ([ll(ENTRY[ref], -33)] if xy(pts[0])[1] > -36 else []) \
                + [p for p in pts if xy(p)[1] < -36]
        taxiways.append({"ref": ref, "w": WIDTH.get(ref, 23), "pts": pts, "status": "open"})
for i in UNNAMED:
    # only a painted line: the aprons and the pads below are the pavement under it
    taxiways.append({"w": 23, "pts": way(i), "status": "open", "lineOnly": True})


def turn(corner, a, b, r=35, n=8):
    """A quarter-turn line from `r` metres along direction a to `r` metres along b, tangent to both."""
    c = (corner[0] + r * (a[0] + b[0]), corner[1] + r * (a[1] + b[1]))
    return [(c[0] - r * (b[0] * math.cos(t) + a[0] * math.sin(t)), c[1] - r * (b[1] * math.cos(t) + a[1] * math.sin(t)))
            for t in (math.pi / 2 * k / n for k in range(n + 1))]


# The works of S15 as if finished, measured from the outlines of its drawing. P runs on to the runway 02 end, with K and
# L, a link to E and a slanting link to F. U opens; then A is demolished (S11), so it is not on the map, and F, closed
# only while U is built, runs on to U. Q and R lead to the new hangar areas; they stop at the runway edge, like J.
N, S_, WEST, EAST = (1, 0), (-1, 0), (0, -1), (0, 1)  # along the runway towards 20 and towards 02, and to its sides
YP, YE = -171, 24
FINISHED = [
    ("P", [(-281, YP), (-118, YP), (792, YP), (880, YP), (930, -161), (985, -141), (1030, -124), (1075, -113), (1120, -109)]),
    ("E", [(792, -65), (792, YP)]),
    ("E", turn((792, YP), EAST, S_)),
    ("K", [(-118, -35), (-118, YP)]), ("K", turn((-118, 0), WEST, N)), ("K", turn((-118, 0), WEST, S_)), ("K", turn((-118, YP), EAST, N)),
    ("L", [(-281, -35), (-281, YP)]), ("L", turn((-281, 0), WEST, N)), ("L", turn((-281, YP), EAST, N)),
    ("F", [(2216, -108), (2492, -108)]),
    ("U", [(2492, -35), (2492, -108), (2492, -170)]), ("U", turn((2492, 1.5), WEST, N)), ("U", turn((2492, 1.5), WEST, S_)),
    ("U", turn((2492, -170), EAST, N)), ("U", turn((2492, -170), EAST, S_)),
    ("T", turn((ENTRY["T"], 1.8), WEST, N)), ("T", turn((ENTRY["T"], 1.8), WEST, S_)), ("S", turn((ENTRY["S"], 1.9), WEST, N)), ("S", turn((ENTRY["S"], 1.9), WEST, S_)),
    # the lines across the hangar areas are the game's own: Q on to J, R to a lane along the hangars
    ("Q", [(1743, YE + 30), (1743, 270), (1741, 285), (1736, 298), (1728, 311), (1719, 332)]), ("Q", turn((1743, YE), EAST, N, 30)), ("Q", turn((1743, YE), EAST, S_, 30)),
    ("R", [(2497, YE + 30), (2497, 235)]), ("R", turn((2497, 270), WEST, N)), ("R", turn((2497, 270), WEST, S_)),
    ("R", [(2435, 270), (2462, 270), (2532, 270), (2598, 270)]), ("R", turn((2497, YE), EAST, N, 30)), ("R", turn((2497, YE), EAST, S_, 30)),
]
for ref, pts in FINISHED:
    taxiways.append({"ref": ref, "w": WIDTH.get(ref, 23), "pts": [ll(*p) for p in pts], "status": "open", "measured": True})
# the new north apron as drawn, a little longer than OSM has it, and the two hangar areas; the one at J takes in the
# remote apron (OSM 912639950) and the strip along J that the drawing leaves out, as one surface
def by_h(u, v):
    """`u` metres along H from its bend at the maintenance lane, `v` metres to its north-west side."""
    return 2363 + 0.768 * u - 0.641 * v, -232 - 0.641 * u - 0.768 * v


def flare(u0, v0, u1, v1, n=10):
    """A rounded corner from (u0, v0), leaving along H, to (u1, v1), arriving square to it."""
    return [(u0 + (u1 - u0) * math.sin(t), v1 + (v0 - v1) * math.cos(t)) for t in (math.pi / 2 * k / n for k in range(n + 1))]


NEW_APRONS = [
    # from the domestic apron across H's far edge to the military one, and the notch in that one's corner
    [by_h(*p) for p in [(-10.4, 10), (-10.4, 70), (-4, 90), (15, 90)] + flare(30, 14, 15, 32)[::-1] + [(30, 10)]],
    [(2440, -212), (2449, -202), (2520, -202), (2546, -221), (2456, -230)],  # squares off the domestic apron at U1
    [(2599, -217), (3062, -215), (3062, -481), (2601, -483)],
    [(2428, 200), (2413, 211), (2413, 315), (2421, 327), (2476, 351), (2613, 350), (2620, 340), (2620, 211), (2608, 200)],
    [(1611, 154), (1617, 149), (2122, 149), (2127, 154), (2124, 179), (2110, 188), (1996, 190), (2032, 243), (1935, 330),
     (1881, 370), (1832, 429), (1824, 429), (1611, 317)],
]

# ---------------------------------------------------------------- holds (S15; measured)
# A hold is a line across the taxiway. Runway holds lie about 75 m from the centreline.
def across(x0, x1, y):
    return [ll(x0, y), ll(x1, y)]


holds = [{"id": n, "kind": "runway", "taxiway": n, "line": across(x - w, x + w, -75)}
         for n, x, w in [("E", 790, 30), ("D", 1282, 35), ("C", 1791, 30), ("B", 2145, 50), ("T", 2769, 25), ("S", 2926, 25),
                       ("U", 2492, 25), ("K", -118, 25), ("L", -281, 25)]]
# on the hangar side of the runway: no stand in play leads there
holds += [{"id": n, "kind": "runway", "taxiway": n, "line": across(x - 25, x + 25, 75), "eastSide": True}
          for n, x in [("Q", 1743), ("R", 2497)]]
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
    # straight in, square to the runway: OSM's line and the published point are 2 to 4 m apart, which bent the last
    # stretch, and the aircraft on it, by up to 5 degrees
    stands.append({"id": n, "area": "International", "pts": [ll(xy(stop)[0], xy(line[0])[1]), stop], "maxType": typ, "maxSpan": span,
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
# The new north apron: 18 bays is the number in the press (Kathmandu Post, 1 Apr 2024). No bay plan is published, so
# where they are, their sizes and their numbers are the GAME'S OWN: four rows, nose in from the lines on from T and S.
TX, SX = 2768, 2925.5
rows = [(TX, -1, "A333", 65, 3), (TX, 1, "A320", 36, 6), (SX, -1, "A320", 36, 6), (SX, 1, "A333", 65, 3)]
n = 0
for x, d, typ, span, count in rows:
    nose = (43 + 64 if span > 40 else 27 + 38) * d
    for k in range(count):
        y = -262 - 73 * k if span > 40 else -240 - 41 * k
        n += 1
        stands.append({"id": f"N{n}", "area": "North apron", "pts": [ll(x, y), ll(x + nose, y)], "maxType": typ,
                       "maxSpan": span, "pushback": True, "own": True})
# Remote stands (AD2 chart 2-19): whole seconds only, so up to 15 m off; reached only over the runway, so not used.
for n, la, lo, typ, span, i in [
    ("R1", "274155", "0852150", "B772", 61, 909580853), ("R2", "274157", "0852149", "B772", 61, 909580853),
    ("R3", "274158", "0852148", "AT72", 27.1, 909580852), ("R4", "274159", "0852148", "AT72", 27.1, 909580852),
]:
    p = [r7(dms(la)), r7(dms(lo))]
    near = min(way(i), key=lambda q: math.dist(xy(q), xy(p)))
    stands.append({"id": n, "area": "Remote", "pts": [near, p], "maxType": typ, "maxSpan": span, "pushback": False,
                   "unused": True})

# Aircraft kept behind the international bays, facing the runway: tail and nose. Where two stood on a satellite picture the
# owner sent, fitted to the bay lines on it (4 m at worst); the third where the owner asked for one. No source names these
# places, so they are no stands.
PARKED_BEHIND = [("A320", (x, y - 18.8), (x, y + 18.8)) for x, y in ((1957, -254.8), (2003, -254.8), (1420, -280))]

ring = lambda i: way(i)
osm = lambda i: WAYS[i].get("tags", {})
out = {
    "icao": "VNKT",
    "date": "2026-12-23",
    "finished": True,
    "source": "OpenStreetMap (Overpass API); names, closures, holds and jet bays from CAAN publications",
    "licence": "ODbL 1.0",
    "attribution": "Airport layout © OpenStreetMap contributors",
    # paved length beyond both thresholds, at the 02 end as far as L's outer edge; lenM is today's, without that corner
    "pavement": {"w": 45, "lenM": 3320, "pts": [ll(-292.5, xy(way(1453500827)[-1])[1]), way(1453500826)[0]]},
    "pads": [[ll(*p) for p in a] for a in (
        PAD_EDGE,
        [(-292.5, -36), (-292.5, 0), (-270, 0), (-270, -36)],
        # H to the maintenance apron, and the rounded corner of the way to the military one
        [by_h(*p) for p in [(-99, 8)] + flare(-99, 12.5, -72, 38) + [(-72, 42), (-46, 42)] + flare(-22, 12.5, -41, 37)[::-1] + [(-22, 8)]],
        [by_h(*p) for p in [(-35, 8)] + flare(-35, 12.5, -13.4, 38) + [(-10, 38), (-10, 8)]],
    )],
    "padLines": [[ll(*p) for p in PAD_LINE]],
    "aprons": [ring(i) for i in (736369689, 736369694, 340948578, 220704670)]
              + [[ll(*p) for p in a] for a in NEW_APRONS],
    "buildings": [{"name": n, "ring": ring(i)} for n, i in
                  [("International", 327224048), ("Arrivals", 327212841), ("Domestic", 185408474), ("", 207258307)]],
    "taxiways": taxiways,
    "holds": holds,
    "stands": stands,
    "parkedBehind": [{"type": t, "tail": ll(*a), "nose": ll(*b)} for t, a, b in PARKED_BEHIND],
    "areas": [
        {"name": "North apron", "note": "", "p": ll(2846, -495)},
        {"name": "Hangar area", "note": "", "p": ll(2517, 312)},
        {"name": "Hangar area", "note": "", "p": ll(1677, 215)},
        {"name": "Remote apron", "note": "only over the runway", "p": ll(1935, 285), "minor": True},
        {"name": "Maintenance", "note": "", "p": ll(2232, -235), "minor": True},
        {"name": "Military", "note": "", "p": ll(2335, -310), "minor": True},
    ],
}
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    f.write("\n")
print({k: len(v) for k, v in out.items() if isinstance(v, list)}, "->", OUT, "length", round(LEN))
for s in stands:
    print(s["id"], [tuple(round(v) for v in xy(p)) for p in s["pts"]], [tuple(round(v) for v in xy(p)) for p in s.get("out", [])])
