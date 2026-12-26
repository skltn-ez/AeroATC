"""Top-down aircraft outlines for the ground map, in metres, from RexKramer1/AircraftShapesSVG (GPL-3.0).

  git clone https://github.com/RexKramer1/AircraftShapesSVG && python scripts/build-planes.py AircraftShapesSVG

Writes data/ground/planes.json: per type the filled outline and the lines inside it, nose along +x, centred on the
middle of the fuselage, each stretched to the overall length and span in src/core/aircraft/size.ts.
"""

import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).parent.parent
# our type -> their file, where the name differs
FILES = {"AT72": "AT75", "E190": "E195"}
# The turboprops' files hold only an outline, so the lines inside are ours, in metres on the finished shape: where the
# cockpit, the wing's edges on top of the fuselage, the engines and the propellers are. y is mirrored where it says both.
TURBOPROPS = {
    "AT72": {"nose": 13.6, "wing": (2.5, -0.1), "body": 1.7, "engine": 4.0, "half": 0.45, "prop": (4.4, 3.93), "tail": (-11.3, -13.0),
             "fin": -7.6},
    "DH8D": {"nose": 16.4, "wing": (2.7, -0.3), "body": 1.4, "engine": 4.45, "half": 0.48, "prop": (5.4, 4.11), "tail": (-14.0, -15.5),
             "fin": -9.4},
    "D228": {"nose": 8.0, "wing": (2.2, -0.15), "body": 0.7, "engine": 2.5, "half": 0.35, "prop": (3.3, 2.73), "tail": (-7.0, -8.15),
             "fin": -5.0, "glass": 0.62},
    "DHC6": {"nose": 6.5, "wing": (2.6, 0.62), "body": 0.92, "engine": 2.85, "half": 0.4, "prop": (4.15, 2.59), "tail": (-5.95, -7.3),
             "fin": -4.9, "glass": 0.85},
}
# The set has no Twin Otter, so this outline is ours: one side, nose to tail, in metres. Published are the length, the span,
# the tailplane's span, the propeller and the wing's area (so its depth, as the wing is straight); the rest is by eye.
OURS = {
    "DHC6": [(7.885, 0), (7.7, 0.3), (7.1, 0.55), (5.9, 0.78), (5.0, 0.92), (2.6, 0.92), (2.6, 2.4), (3.9, 2.45), (4.1, 2.65),
             (4.1, 3.05), (3.9, 3.25), (2.6, 3.3), (2.6, 9.6), (2.45, 9.905), (0.75, 9.905), (0.62, 9.6), (0.62, 0.92),
             (-3.0, 0.85), (-5.9, 0.42), (-6.05, 2.95), (-6.2, 3.145), (-7.25, 3.145), (-7.35, 2.95), (-7.3, 0.25), (-7.885, 0.1)],
}


def turboprop(t):
    """(propellers as thin filled bars, the lines inside)."""
    n, (w0, w1), b, e, h = t["nose"], t["wing"], t["body"], t["engine"], t["half"]
    (px, d), (t0, t1), fin = t["prop"], t["tail"], t["fin"]
    g = t.get("glass", 1)  # the cockpit's width against an ATR's
    bars, inner = [], []
    for k in (1, -1):
        y = e * k
        bars.append([px - 0.14, y - d / 2, px + 0.14, y - d / 2, px + 0.14, y + d / 2, px - 0.14, y + d / 2, px - 0.14, y - d / 2])
        # the cowling on the wing, and the ring behind the spinner
        inner.append([w0, y - h, w1 + 0.7, y - h * 0.8, w1 + 0.2, y, w1 + 0.7, y + h * 0.8, w0, y + h])
        inner.append([px - 0.35, y - h * 0.8, px - 0.35, y + h * 0.8])
        # side windows of the cockpit
        inner.append([n - 1.0, 0.72 * g * k, n - 1.7, 0.95 * g * k, n - 1.6, 0.55 * g * k])
    inner.append([n - 1.0, -0.72 * g, n - 0.75, -0.35 * g, n - 0.7, 0, n - 0.75, 0.35 * g, n - 1.0, 0.72 * g])
    inner.append([n - 1.6, -0.55 * g, n - 1.35, -0.25 * g, n - 1.32, 0, n - 1.35, 0.25 * g, n - 1.6, 0.55 * g])
    inner.append([n - 0.7, 0, n - 1.32, 0])
    # high wing and T-tail: their edges cross the fuselage on top
    inner += [[x, -y, x, y] for x, y in ((w0, b), (w1, b), (t0, 0.5), (t1, 0.2))]
    inner.append([fin, 0, t0, 0.2, t1, 0.14, t1, -0.14, t0, -0.2, fin, 0])
    return bars, inner


SVG = "{http://www.w3.org/2000/svg}"
ARGS = {"m": 2, "l": 2, "h": 1, "v": 1, "c": 6, "s": 4, "q": 4, "z": 0}


def curve(p, steps=6):
    n = len(p) - 1
    out = []
    for i in range(1, steps + 1):
        t = i / steps
        pts = list(p)
        for _ in range(n):
            pts = [(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t) for a, b in zip(pts, pts[1:])]
        out.append(pts[0])
    return out


def lines(d):
    """The path's subpaths as lists of points."""
    tok = re.findall(r"[A-Za-z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?", d)
    subs, cmd, i, at, ctrl = [], "", 0, (0.0, 0.0), None
    while i < len(tok):
        if tok[i].isalpha():
            cmd = tok[i]
            i += 1
        k = cmd.lower()
        if k not in ARGS:
            raise ValueError(f"path command {cmd} is not handled")
        if k == "z":
            at = subs[-1][0]
            subs[-1].append(at)
            continue
        v = [float(x) for x in tok[i : i + ARGS[k]]]
        i += ARGS[k]
        ox, oy = at if cmd.islower() else (0.0, 0.0)
        if k == "h":
            pts = [(ox + v[0], at[1])]
        elif k == "v":
            pts = [(at[0], oy + v[0])]
        else:
            pts = [(ox + v[j], oy + v[j + 1]) for j in range(0, len(v), 2)]
        if k == "m":
            subs.append([pts[0]])
            cmd = "l" if cmd == "m" else "L"
        else:
            if subs[-1][-1] != at:
                subs.append([at])
            if k == "s":
                pts.insert(0, (2 * at[0] - ctrl[0], 2 * at[1] - ctrl[1]) if ctrl else at)
            subs[-1] += curve([at, *pts]) if k in "csq" else pts
        ctrl = pts[-2] if k in "cs" else None
        at = pts[-1]
    return subs


def drawn(node, dx=0.0, dy=0.0):
    """Every path's subpaths, moved as its groups say (only plain moves occur in these files)."""
    if move := node.attrib.get("transform"):
        x, y = re.fullmatch(r"translate\(([-\d.]+),([-\d.]+)\)", move).groups()
        dx, dy = dx + float(x), dy + float(y)
    if node.tag == SVG + "path":
        yield [[(x + dx, y + dy) for x, y in s] for s in lines(node.attrib["d"])]
    for child in node:
        yield from drawn(child, dx, dy)


def main():
    src = Path(sys.argv[1]) / "Shapes SVG"
    sizes = re.findall(
        r"^\s+(\w+): \{ len: ([\d.]+), span: ([\d.]+) \}",
        (ROOT / "src/core/aircraft/size.ts").read_text(encoding="utf8"),
        re.M,
    )
    out = {}
    for name, length, span in sizes:
        length, span = float(length), float(span)
        if name in OURS:  # nose up and y down, like the files
            half = OURS[name]
            paths = [[[(y, -x) for x, y in half] + [(-y, -x) for x, y in half[::-1]]]]
        else:
            paths = list(drawn(ET.parse(src / f"{FILES.get(name, name)}.svg").getroot()))
        # the outline is the path that reaches furthest across
        width = lambda subs: max(x for s in subs for x, _ in s) - min(x for s in subs for x, _ in s)
        paths.sort(key=width, reverse=True)
        xs = [x for s in paths[0] for x, _ in s]
        ys = [y for s in paths[0] for _, y in s]
        kx, ky = span / (max(xs) - min(xs)), length / (max(ys) - min(ys))
        cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
        # the drawing's nose is up; ours is along +x
        flat = lambda s: [round(n, 2) for x, y in s for n in ((cy - y) * ky, (x - cx) * kx)]
        out[name] = {"outline": [flat(s) for s in paths[0]], "detail": [flat(s) for p in paths[1:] for s in p]}
        if name in TURBOPROPS:
            bars, inner = turboprop(TURBOPROPS[name])
            o = out[name]["outline"][0]
            turns = lambda l: sum(l[i] * l[i + 3] - l[i + 2] * l[i + 1] for i in range(0, len(l) - 2, 2)) > 0
            for bar in bars:  # drawn the same way round as the outline, or the two would cut each other out
                if turns(bar) != turns(o):
                    bar = [v for i in range(len(bar) - 2, -1, -2) for v in bar[i : i + 2]]
                out[name]["outline"].append([round(v, 2) for v in bar])
            out[name]["detail"] = [[round(v, 2) for v in l] for l in inner]
        print(name, "stretch", round(kx / ky, 3), "parts", len(paths[0]), len(out[name]["detail"]))
    text = json.dumps(out, separators=(",", ":"))
    (ROOT / "data/ground/planes.json").write_text(text, encoding="utf8", newline="\n")
    print(len(text), "bytes")


main()
