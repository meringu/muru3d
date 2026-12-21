"""Makes examples/rook.stl: a chess rook turned on a lathe, 32 sides."""
import math
import struct

SIDES = 32
# How far out, and how high, from the middle of the bottom to the middle of the top
PROFILE = [(0, 0), (13, 0), (13, 3), (11, 5), (11, 7), (8, 9), (6.5, 14), (6, 26), (8.5, 29), (8.5, 31), (10, 33),
           (10, 41), (7, 41), (7, 37), (0, 37)]


def point(i, side):
    out, up = PROFILE[i]
    turn = 2 * math.pi * (side % SIDES) / SIDES
    return (out * math.cos(turn), out * math.sin(turn), up)


triangles = []
for i in range(len(PROFILE) - 1):
    for s in range(SIDES):
        a, b, c, d = point(i, s), point(i, s + 1), point(i + 1, s + 1), point(i + 1, s)
        triangles += [t for t in ((a, b, c), (a, c, d)) if len(set(t)) == 3]

with open("examples/rook.stl", "wb") as f:
    f.write(b"Rook, made by tools/rook.py".ljust(80, b"\0") + struct.pack("<I", len(triangles)))
    for t in triangles:
        f.write(struct.pack("<12fH", 0, 0, 0, *(x for p in t for x in p), 0))
print(len(triangles), "triangles")
