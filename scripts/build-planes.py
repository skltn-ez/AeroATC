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
        root = ET.parse(src / f"{FILES.get(name, name)}.svg").getroot()
        paths = list(drawn(root))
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
        print(name, "stretch", round(kx / ky, 3), "parts", len(paths[0]), len(out[name]["detail"]))
    text = json.dumps(out, separators=(",", ":"))
    (ROOT / "data/ground/planes.json").write_text(text, encoding="utf8", newline="\n")
    print(len(text), "bytes")


main()
