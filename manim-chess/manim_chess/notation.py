"""
Algebraic notation (SAN) → :class:`Move` dataclass.

Supports the standard forms you'll find in the bundled ``games.csv``::

    d4            pawn push
    Nc6           piece move
    dxe5          pawn capture
    Nxf6          piece capture
    Bb4+          check (suffix stripped)
    Qe5#          mate  (suffix stripped)
    O-O / O-O-O   castling
    e8=Q / e8Q    promotion (both styles)
    Nbd2 / R1e2   disambiguation by file or rank

Disambiguation is *resolved against the current position* via the
:class:`~manim_chess.rules.RuleSet`, so the parser always returns the
unique origin square.

The inverse direction (square → algebraic name) is also provided since
we need it for highlight labels.
"""

from __future__ import annotations

import csv
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, List, Optional

from .rules    import Candidate, RuleSet
from .state    import Color, GameState, PieceType
from .topology import Square


# ---------------------------------------------------------------------------
#   Move dataclass
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Move:
    """A fully-resolved half-move, ready to feed into :meth:`GameState.apply`."""
    origin: Square
    destination: Square
    piece: PieceType
    is_capture: bool
    promotion: Optional[PieceType] = None
    san: str = ""        # original text, kept for display / debugging

    def __str__(self) -> str:
        return self.san or f"{square_name(self.origin)}→{square_name(self.destination)}"


# ---------------------------------------------------------------------------
#   Square ↔ name helpers
# ---------------------------------------------------------------------------

_FILE_CHARS = "abcdefghijklmnopqrstuvwxyz"


def square_name(sq: Square) -> str:
    """(0, 0) → 'a1', (7, 7) → 'h8', (10, 3) → 'k4'."""
    f, r = sq
    return f"{_FILE_CHARS[f]}{r + 1}"


def parse_square(name: str, n: int = 8) -> Square:
    """Inverse of :func:`square_name`; ``n`` sanity-checks the range."""
    m = re.fullmatch(r"([a-z])(\d+)", name.strip().lower())
    if not m:
        raise ValueError(f"bad square: {name!r}")
    f = _FILE_CHARS.index(m.group(1))
    r = int(m.group(2)) - 1
    if not (0 <= f < n and 0 <= r < n):
        raise ValueError(f"square {name!r} out of range for n={n}")
    return (f, r)


# ---------------------------------------------------------------------------
#   SAN parser
# ---------------------------------------------------------------------------

_PIECE_LETTERS = {
    "K": PieceType.KING,
    "Q": PieceType.QUEEN,
    "R": PieceType.ROOK,
    "B": PieceType.BISHOP,
    "N": PieceType.KNIGHT,
}

# Captures:  piece? disambig? x? file rank promo? checksuffix?
#
#   Note on the disambiguating-file class: we use ``[a-wyz]`` rather than
#   ``[a-z]`` so that the literal capture marker ``x`` is never swallowed
#   as a file letter.  This still supports boards up to 25 files wide,
#   which is more than anyone will ever want.
_SAN_RE = re.compile(
    r"""
    ^
    ([KQRBN])?              # 1  piece letter (absent = pawn)
    ([a-wyz])?              # 2  disambiguating file  (NOT 'x' — that's the capture marker)
    ([1-9]\d?)?             # 3  disambiguating rank
    (x)?                    # 4  capture marker
    ([a-wyz])               # 5  destination file  (same restriction)
    ([1-9]\d?)              # 6  destination rank
    (?:=?([QRBN]))?         # 7  promotion piece
    [+#]?                   # check / mate suffix — ignored
    $
    """,
    re.VERBOSE,
)


class SanError(ValueError):
    """Raised when a SAN token cannot be resolved against the position."""


def parse_san(token: str, state: GameState, rules: RuleSet) -> Move:
    """
    Resolve a single SAN token into a concrete :class:`Move`.

    Raises :class:`SanError` if the token is malformed **or** if no
    (or multiple) legal interpretations exist in the current ``state``.
    """
    raw = token.strip()
    san = raw.rstrip("?!")                      # strip annotations

    # --- castling -------------------------------------------------------
    if san in ("O-O", "0-0", "O-O-O", "0-0-0"):
        short = len(san.replace("-", "")) == 2  # "OO" vs "OOO"
        n = state.topology.n
        rank = 0 if state.turn is Color.WHITE else n - 1
        kings = state.find(state.turn, PieceType.KING)
        if not kings:
            raise SanError(f"castling {san!r}: no king on board")
        kf = kings[0][0]
        dest_f = kf + 2 if short else kf - 2
        return Move(
            origin=(kf, rank),
            destination=(dest_f, rank),
            piece=PieceType.KING,
            is_capture=False,
            san=raw,
        )

    # --- regular move ---------------------------------------------------
    m = _SAN_RE.match(san)
    if not m:
        raise SanError(f"cannot parse SAN: {raw!r}")

    piece_letter, dis_f, dis_r, cap, dst_f, dst_r, promo = m.groups()

    ptype = _PIECE_LETTERS.get(piece_letter, PieceType.PAWN)
    dst = (_FILE_CHARS.index(dst_f), int(dst_r) - 1)
    promotion = _PIECE_LETTERS.get(promo) if promo else None

    # filter candidate origins against disambiguation constraints
    want_file = _FILE_CHARS.index(dis_f) if dis_f else None
    want_rank = int(dis_r) - 1 if dis_r else None

    def match(c: Candidate) -> bool:
        if c.piece.ptype is not ptype:       return False
        if c.destination != dst:             return False
        if promotion is not None and c.promotion is not promotion:
            return False
        if promotion is None and c.promotion is not None:
            # SAN without promo letter: accept only non-promoting candidates
            return False
        if want_file is not None and c.origin[0] != want_file: return False
        if want_rank is not None and c.origin[1] != want_rank: return False
        return True

    candidates = [c for c in rules.legal_moves(state) if match(c)]

    if len(candidates) == 0:
        raise SanError(f"{raw!r}: no legal interpretation in current position")
    if len(candidates) > 1:
        raise SanError(f"{raw!r}: ambiguous — {len(candidates)} candidates")

    c = candidates[0]
    return Move(
        origin=c.origin,
        destination=c.destination,
        piece=ptype,
        is_capture=cap is not None or c.capture is not None,
        promotion=promotion,
        san=raw,
    )


def parse_move_list(tokens: Iterable[str], state: GameState, rules: RuleSet
                    ) -> List[Move]:
    """
    Parse and validate a whitespace-separated SAN sequence.

    The ``state`` is advanced *in-place* as parsing proceeds, so on
    return it reflects the position after the final move.  This is
    exactly what :meth:`~manim_chess.game_scene.GameScene.load_pgn`
    wants: it resets the state afterwards via ``undo``.
    """
    out: List[Move] = []
    for tok in tokens:
        # skip PGN move numbers like "1." or "23..."
        if re.fullmatch(r"\d+\.+", tok):
            continue
        mv = parse_san(tok, state, rules)
        out.append(mv)
        state.apply(mv.origin, mv.destination, mv.promotion)
    return out


# ---------------------------------------------------------------------------
#   Long-algebraic (UCI-style) coordinate notation
# ---------------------------------------------------------------------------
#
#   Unlike SAN this format needs no position context: ``e2e4`` fully
#   specifies origin + destination, and an optional trailing promotion
#   letter (``e7e8q``) covers the only other case.  That makes it ideal
#   for recording interactive games — you can load a log into any
#   topology/ruleset without re-parsing against a running position.

_UCI_PROMO = {pt.value.lower(): pt for pt in _PIECE_LETTERS.values()}


def move_to_uci(origin: Square, destination: Square,
                promotion: Optional[PieceType] = None) -> str:
    """``(4,1) → (4,3)`` becomes ``'e2e4'``;  ``(4,6) → (4,7), QUEEN`` → ``'e7e8q'``."""
    s = square_name(origin) + square_name(destination)
    if promotion is not None:
        s += promotion.value.lower()
    return s


def parse_uci(token: str, n: int = 8
              ) -> tuple[Square, Square, Optional[PieceType]]:
    """
    Inverse of :func:`move_to_uci`.

    Returns ``(origin, destination, promotion)`` — the third element is
    ``None`` for non-promoting moves.
    """
    m = re.fullmatch(r"([a-z]\d+)([a-z]\d+)([qrbn])?", token.strip().lower())
    if not m:
        raise ValueError(f"bad UCI token: {token!r}")
    origin = parse_square(m.group(1), n)
    dest   = parse_square(m.group(2), n)
    promo  = _UCI_PROMO.get(m.group(3)) if m.group(3) else None
    return origin, dest, promo


def save_game_log(path: str | Path, moves: Iterable[tuple],
                  *, header: str = "") -> None:
    """
    Write a sequence of ``(origin, dest, promotion)`` triples (or
    ``(origin, dest)`` pairs — promotion defaults to ``None``) to
    ``path``, one UCI token per line.

    Lines starting with ``#`` are treated as comments by
    :func:`load_game_log`; pass ``header`` to prepend one.
    """
    path = Path(path)
    with path.open("w") as fh:
        if header:
            fh.write(f"# {header}\n")
        for m in moves:
            if len(m) == 2:
                o, d, p = m[0], m[1], None
            else:
                o, d, p = m
            fh.write(move_to_uci(o, d, p) + "\n")


def load_game_log(path: str | Path, n: int = 8) -> List[Move]:
    """
    Load a game previously written by :func:`save_game_log`.

    Returns fully-resolved :class:`Move` objects ready for
    :meth:`GameScene.play_game`.  ``piece`` / ``is_capture`` are set to
    placeholder values since the coordinate log doesn't carry them —
    only origin / destination / promotion are authoritative.
    """
    path = Path(path)
    out: List[Move] = []
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        o, d, p = parse_uci(line, n)
        out.append(Move(origin=o, destination=d, piece=PieceType.PAWN,
                        is_capture=False, promotion=p, san=line))
    return out


# ---------------------------------------------------------------------------
#   Convenience: load one game from the bundled ``games.csv``
# ---------------------------------------------------------------------------

def load_csv_game(csv_path: str | Path, row: int = 0) -> list[str]:
    """
    Return the raw SAN token list from the ``moves`` column of
    ``games.csv`` at the given row index (0-based).
    """
    csv_path = Path(csv_path)
    with csv_path.open(newline="") as fh:
        reader = csv.DictReader(fh)
        for i, rec in enumerate(reader):
            if i == row:
                return rec["moves"].split()
    raise IndexError(f"row {row} out of range in {csv_path}")
