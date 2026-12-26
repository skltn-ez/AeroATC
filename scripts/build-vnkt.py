#!/usr/bin/env python3
"""One-off generator for data/airports/VNKT.json (Kathmandu, radar only).

Usage: python3 scripts/build-vnkt.py
No input files: the values are single facts read from Nepal's AIP (CAAN, VNKT AD 2, ENR 1.6/1.7/2.1), typed in
here. Sources and simplifications are recorded in DECISIONS.md. Hand-set values are marked below.
"""
import json, math


def dms(s):
    """'274102.0' -> degrees (ddmmss.s, or dddmmss.s for a longitude)."""
    whole, _, frac = s.partition(".")
    sec = float(whole[-2:] + "." + (frac or "0"))
    return round(int(whole[:-4]) + int(whole[-4:-2]) / 60 + sec / 3600, 5)


def pt(a, b):
    return [dms(a), dms(b)]


LAT, LON = pt("274146", "0852138")  # aerodrome reference point
K = 60 * math.cos(math.radians(LAT))


def xy(p):
    return (p[1] - LON) * K, (p[0] - LAT) * 60


THR02, THR20 = pt("274101.96", "0852112.20"), pt("274225.60", "0852150.17")
VOR = pt("274025", "0852055")
COURSE = 22.0

# How far the VOR lies before the threshold, along the final: DME distances become distances to the threshold.
(tx, ty), (vx, vy) = xy(THR02), xy(VOR)
VOR_NM = (tx - vx) * math.sin(math.radians(COURSE)) + (ty - vy) * math.cos(math.radians(COURSE))

# VOR RWY 02, recommended profile: KTM DME -> altitude. D11 to D9 is flown level at 8900.
PROFILE = [(0.9, 4950), (2, 5200), (3, 5510), (4, 6080), (5, 6640), (6, 7210), (7, 7770), (8, 8340), (9, 8900),
           (11, 8900), (13, 9800), (17, 11500)]
TCH = 50  # hand-set threshold crossing height
profile = [[0, 4320 + TCH]] + [[round(d + VOR_NM, 2), a] for d, a in PROFILE]

FIXES = {
    "KTM": VOR,
    "RATAN": pt("271806.0", "0851049.0"),
    "GURAS": pt("272436.0", "0851346.0"),
    "DARKE": pt("274441.0", "0850618.0"),
    "IGRIS": pt("273632.0", "0853719.0"),
    "SIMRA": pt("270951.0", "0845856.0"),
    "ROMEO": pt("270312.0", "0850408.0"),
    "MUNAL": pt("270703.0", "0853450.0"),
    "DOLAL": pt("273401.2", "0855422.1"),
    "SEDMU": pt("271828.3", "0853149.5"),
    "KT658": pt("271105.4", "0852111.4"),
    "KT640": pt("270703.7", "0851908.3"),
    "KT632": pt("271431.1", "0850912.4"),
    "KIMTI": pt("272948.0", "0861604.0"),
    "LIKHU": pt("271952.0", "0861212.0"),
    "LALBA": pt("265650.0", "0854823.0"),
    "MANKA": pt("280028.0", "0842907.0"),
    "NARAN": pt("274046.0", "0842547.0"),
    # south of SIMRA and ROMEO: only used for the direction arrivals come from
    "OMUPA": pt("270001", "0844716"),
    "BIPOB": pt("265355", "0850030"),
}

# TMA: 50 NM round the VOR, cut in the north by the published line. The southern edge really is the national
# boundary, which is not modelled: the 50 NM arc is used there.
NORTH = [pt("281032", "0843547"), pt("275017", "0852253"), pt("275454", "0861454")]


def radial(p):
    (px, py) = xy(p)
    return math.degrees(math.atan2(px - vx, py - vy)) % 360


start, end = radial(NORTH[-1]), radial(NORTH[0])
arc = []
for i in range(1, 14):
    a = math.radians(start + (end - start) * i / 14)
    x, y = vx + 50 * math.sin(a), vy + 50 * math.cos(a)
    arc.append([round(LAT + y / 60, 5), round(LON + x / K, 5)])


def runway(rid, thr, heading, elev, **extra):
    return {"id": rid, "lat": thr[0], "lon": thr[1], "heading": heading, "lengthFt": 10085, "widthFt": 148,
            "elevationFt": elev, **extra}


out = {
    "icao": "VNKT",
    "name": "Kathmandu Tribhuvan",
    "lat": LAT,
    "lon": LON,
    "elevationFt": 4395,
    "transitionAltitudeFt": 13500,
    "transitionLevels": [{"minQnh": 0, "fl": 150}],  # fixed, whatever the QNH
    "qnh": 1016,  # median of the 2021-2026 weather reports
    "wind": {"dir": 90, "speed": 3},  # hand-set: a calm morning, when both landing and departing on 02 is normal
    "atis": "B",
    "frequencies": {
        "approach": {"name": "Kathmandu Approach", "mhz": "120.600"},
        "tower": {"name": "Kathmandu Tower", "mhz": "118.100"},
        "radar": {"name": "Kathmandu Control", "mhz": "126.500"},
        "ground": {"name": "Kathmandu Ground", "mhz": "121.900"},
        "departure": {"name": "Kathmandu Control", "mhz": "126.500"},
    },
    "airspace": {"floorFt": 0, "ceilingFt": 20000, "poly": NORTH + arc},
    "config": {"landing": "02", "departure": "02"},
    "separationNm": 5,
    "maxInterceptDeg": 45,
    "missedApproachAltFt": 10500,
    # simplified from "right turn, 4 DME arc, R105 inbound to KTM, R288 to DARKE, hold"
    "missedApproachFixes": ["KTM", "DARKE"],
    "approachGate": {"fix": "RATAN", "altitudeFt": 11500},
    "arrivalFt": [15000, 18000],  # hand-set around the published "cross at FL150"
    "trafficScale": 0.5,  # hand-set: one runway and 5 NM
    # 25 NM minimum sector altitudes on the VOR charts, by radial from KTM. The game uses them everywhere.
    # South and east is really 11600: rounded down so it matches the published 11500 at RATAN and GURAS.
    "minimumAltitudes": {
        "lat": VOR[0],
        "lon": VOR[1],
        "sectors": [
            {"from": 75, "to": 230, "ft": 11500},
            {"from": 230, "to": 315, "ft": 10500},
            {"from": 315, "to": 75, "ft": 21100},
        ],
    },
    "runways": [
        runway("02", THR02, 22, 4320, vor={"rangeNm": 30, "profile": profile}),
        runway("20", THR20, 202, 4395),
    ],
    "fixes": FIXES,
    # `then`: the rest of the arrival route after the first fix; it ends in the hold at RATAN
    "stars": [
        {"id": "SIMRA", "iaf": "SIMRA", "via": ["OMUPA"], "then": ["RATAN"]},
        {"id": "ROMEO", "iaf": "ROMEO", "via": ["BIPOB"], "then": ["RATAN"]},
        {"id": "MUNAL", "iaf": "MUNAL", "via": ["LALBA"], "then": ["KT640", "KT632", "RATAN"]},
        {"id": "DOLAL", "iaf": "DOLAL", "via": ["KIMTI"], "then": ["SEDMU", "KT658", "KT632", "RATAN"]},
    ],
    "holds": {
        fix: {"inbound": inbound, "turn": "left", "maxKt": 230}
        for fix, inbound in (("RATAN", 22), ("GURAS", 22), ("MUNAL", 270), ("DARKE", 112), ("IGRIS", 287))
    },
    # initial climb hand-set: above the 10500 needed at DARKE and IGRIS, below the arrivals at FL150
    "departures": {
        "initialClimbFt": 13000,
        "exits": ["NARAN", "MANKA", "LIKHU"],
        "via": {"NARAN": ["DARKE"], "MANKA": ["DARKE"], "LIKHU": ["IGRIS"]},
    },
    "majorFixes": ["KTM", "RATAN", "GURAS", "DARKE", "IGRIS"],
    "towers": [],  # radar only
    # hand-set: roughly two domestic turboprops for each international jet (helicopters and small types left out).
    # Telephony from Wikipedia's code lists, not checked against ICAO Doc 8585; types partly assumed.
    "airlines": [
        {"icao": i, "telephony": t, "weight": w, "types": ty.split()} for i, t, w, ty in (
            ("BHA", "Buddha Air", 38, "AT72"),
            ("NYT", "Yeti Airlines", 17, "AT72"),
            ("SHA", "Shree Air", 11, "DH8D"),
            ("RNA", "Royal Nepal", 5, "A320 A332"),
            ("HIM", "Himalaya", 5, "A320"),
            ("IGO", "Ifly", 5, "A320 A20N"),
            ("AIC", "Air India", 3, "A20N A321"),
            ("QTR", "Qatari", 4, "A333"),
            ("FDB", "Skydubai", 4, "B738 B38M"),
            ("ABY", "Arabia", 2, "A320"),
            ("CSN", "China Southern", 2, "A320 B738"),
            ("THY", "Turkish", 1, "A333"),
            ("SIA", "Singapore", 1, "B38M"),
        )
    ],
}
json.dump(out, open("data/airports/VNKT.json", "w"), indent=1)
print(len(FIXES), "fixes; VOR", round(VOR_NM, 2), "NM before the threshold; profile", profile)
print({f: round(radial(p)) for f, p in FIXES.items()})
