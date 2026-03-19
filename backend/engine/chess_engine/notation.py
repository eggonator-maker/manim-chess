"""
UCI long-algebraic notation.

Same format as the frontend's notation.ts:
  (4,1)→(4,3)       → "e2e4"
  (4,6)→(4,7), "Q"  → "e7e8q"

Long-algebraic needs no position context — origin + destination are
explicit, so you can parse a move log without a running board. That's
the property that makes replay-based hydration work.

Files beyond 'z' aren't supported (26-file cap). The frontend enforces
MAX_BOARD_SIZE=16 anyway.
"""

from __future__ import annotations

import re

from .schemas import Square

_FILE_CHARS = "abcdefghijklmnopqrstuvwxyz"
_UCI_RE = re.compile(r"^([a-z]\d+)([a-z]\d+)([a-z]+)?$")
_SQ_RE = re.compile(r"^([a-z])(\d+)$")


def square_name(sq: Square) -> str:
    return f"{_FILE_CHARS[sq[0]]}{sq[1] + 1}"


def parse_square(name: str, nf: int, nr: int | None = None) -> Square:
    if nr is None:
        nr = nf
    m = _SQ_RE.match(name.strip().lower())
    if m is None:
        raise ValueError(f"bad square: {name!r}")
    f = _FILE_CHARS.index(m.group(1))
    r = int(m.group(2)) - 1
    if not (0 <= f < nf and 0 <= r < nr):
        raise ValueError(f"square {name!r} out of range for {nf}×{nr}")
    return (f, r)


def move_to_uci(origin: Square, destination: Square, promotion: str | None = None) -> str:
    s = square_name(origin) + square_name(destination)
    if promotion:
        s += promotion.lower()
    return s


def parse_uci(token: str, nf: int, nr: int | None = None) -> tuple[Square, Square, str | None]:
    if nr is None:
        nr = nf
    m = _UCI_RE.match(token.strip().lower())
    if m is None:
        raise ValueError(f"bad UCI token: {token!r}")
    origin = parse_square(m.group(1), nf, nr)
    dest = parse_square(m.group(2), nf, nr)
    promo = m.group(3).upper() if m.group(3) else None
    return origin, dest, promo
