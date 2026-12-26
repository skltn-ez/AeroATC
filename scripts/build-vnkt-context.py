#!/usr/bin/env python3
"""Build the surroundings of Kathmandu's ground map into data/ground/VNKT-context.json: buildings, roads, green
areas, water, fences and the airport boundary. Scenery only: nothing in the simulation reads it.

Source: OpenStreetMap via the Overpass API (ODbL 1.0, (c) OpenStreetMap contributors). The output is a derived
database and is itself under the ODbL.

Every shape is a flat list of whole half-metres on the ground plane of src/core/ground/graph.ts (x east, z south of
the airport reference point): the first point, then the step to each next one: [x, z, dx, dz, dx, dz, ...].

Usage: python3 scripts/build-vnkt-context.py [cached-overpass.json]
Without an argument it fetches from Overpass and saves the response to osm-vnkt-context-cache.json (gitignored).
"""
import json, math, sys, urllib.parse, urllib.request

B = "27.676,85.342,27.716,85.374"
ROADS = {"motorway": 14, "trunk": 14, "primary": 11, "secondary": 9, "tertiary": 7, "unclassified": 5, "residential": 5,
         "living_street": 4, "service": 4}
QUERY = f"""[out:json][timeout:90];
(way["building"]({B});
 way["highway"~"^({'|'.join(ROADS)})$"]({B});
 way["landuse"~"grass|forest|meadow|farmland|recreation_ground"]({B});
 way["natural"~"wood|water|scrub|grassland"]({B});
 way["waterway"~"river|stream"]({B});
 way["leisure"~"park|golf_course|pitch"]({B});
 way["barrier"~"fence|wall"]({B});
 way["aeroway"="aerodrome"]({B}););
out geom;"""
OUT, CACHE = "data/ground/VNKT-context.json", "osm-vnkt-context-cache.json"

if len(sys.argv) > 1:
    raw = json.load(open(sys.argv[1], encoding="utf-8"))
else:
    req = urllib.request.Request("https://overpass-api.de/api/interpreter", urllib.parse.urlencode({"data": QUERY}).encode(),
                                 headers={"User-Agent": "atc-build/1.0"})
    raw = json.loads(urllib.request.urlopen(req, timeout=120).read())
    json.dump(raw, open(CACHE, "w"))

LAT, LON, M = 27.69611, 85.36056, 60 * 1852  # aerodrome reference point, as in VNKT.json
KX = M * math.cos(math.radians(LAT))
H = math.radians(22)
THR = ((85.353389 - LON) * KX, -(27.683878 - LAT) * M)


def ground(q):
    return (q["lon"] - LON) * KX, -(q["lat"] - LAT) * M


def runway(p):
    dx, dz = p[0] - THR[0], p[1] - THR[1]
    return dx * math.sin(H) - dz * math.cos(H), dx * math.cos(H) + dz * math.sin(H)


def near(p, x0=-700, x1=3750, y0=-1500, y1=1450):
    x, y = runway(p)
    return x0 < x < x1 and y0 < y < y1


def simplify(pts, tol):
    if len(pts) < 3: return pts
    (ax, az), (bx, bz) = pts[0], pts[-1]
    L = math.hypot(bx - ax, bz - az)
    d = [abs((bx - ax) * (az - z) - (ax - x) * (bz - az)) / L if L > 0.1 else math.hypot(x - ax, z - az) for x, z in pts]
    i = max(range(len(pts)), key=d.__getitem__)
    return simplify(pts[:i + 1], tol)[:-1] + simplify(pts[i:], tol) if d[i] > tol else [pts[0], pts[-1]]


def pack(pts):
    q = [(round(x * 2), round(z * 2)) for x, z in pts]
    out = list(q[0])
    for a, b in zip(q, q[1:]):
        if a != b: out += [b[0] - a[0], b[1] - a[1]]
    return out


def area(p):
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(p, p[1:] + p[:1]))) / 2


def clip(pts):
    """The parts of a line inside the map."""
    out, cur = [], []
    for p in pts:
        if near(p): cur.append(p)
        else:
            if cur: out.append(cur + [p]); cur = []
    return out + ([cur] if len(cur) > 1 else [])


# the terminal buildings and hangar come with VNKT.json
OWN = {327224048, 327212841, 185408474, 207258307}
out = {"source": "OpenStreetMap (Overpass API)", "licence": "ODbL 1.0", "attribution": "© OpenStreetMap contributors",
       "boundary": [], "buildings": [], "green": [], "trees": [], "water": [], "rivers": [], "roads": {}, "fences": []}
for e in raw["elements"]:
    t = e.get("tags", {})
    g = [ground(q) for q in e.get("geometry", [])]
    if e["type"] != "way" or len(g) < 2: continue
    shut = len(g) > 3 and g[0] == g[-1]
    if t.get("aeroway") == "aerodrome":
        out["boundary"].append(pack(simplify(g[:-1], 1.5)))
    elif "building" in t:
        if e["id"] in OWN or not near(g[0]) or area(g) < 45: continue
        out["buildings"].append(pack(simplify(g, 0.8)[:-1] if shut else g))
    elif t.get("highway") in ROADS and t.get("tunnel") != "yes":
        for part in clip(g):
            if len(part) > 1: out["roads"].setdefault(str(ROADS[t["highway"]]), []).append(pack(simplify(part, 1)))
    elif "waterway" in t:
        out["rivers"] += [pack(simplify(p, 1.5)) for p in clip(g) if len(p) > 1]
    elif "barrier" in t:
        out["fences"] += [pack(simplify(p, 1)) for p in clip(g) if len(p) > 1]
    elif shut and any(near(p) for p in g):
        kind = "water" if t.get("natural") == "water" else "trees" if t.get("natural") in ("wood", "scrub") or t.get("landuse") == "forest" else "green"
        out[kind].append(pack(simplify(g, 1.5)[:-1]))
out["buildings"] = [b for b in out["buildings"] if len(b) >= 6]
with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":")); f.write("\n")
print({k: len(v) for k, v in out.items() if isinstance(v, (list, dict))})
