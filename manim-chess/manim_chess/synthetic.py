"""
Synthetic game generation — random but *legal* move sequences on any
topology + ruleset.

Handy for exercising the renderer on cylinders / tori where no real
game corpus exists.

Example
-------
>>> from manim_chess import TorusTopology, RuleSet, random_game
>>> moves = random_game(TorusTopology(8), RuleSet(), plies=30, seed=42)
>>> [m.san for m in moves][:5]
['♟f7→f6', '♙b2→b4', ...]
"""

from __future__ import annotations

import random
from typing import List, Optional

from .notation import Move, square_name
from .rules    import Candidate, RuleSet
from .state    import GameState
from .topology import BoardTopology


def random_game(topology: BoardTopology,
                rules: RuleSet = RuleSet(),
                *,
                plies: int = 40,
                seed: Optional[int] = None,
                prefer_captures: float = 0.3,
                state: Optional[GameState] = None) -> List[Move]:
    """
    Generate a sequence of legal random half-moves.

    Parameters
    ----------
    plies:
        Maximum number of half-moves to generate.  Stops early if the
        side to move has no legal moves (checkmate or stalemate —
        :meth:`RuleSet.game_over` distinguishes them).
    seed:
        RNG seed for reproducibility.  ``None`` → system entropy.
    prefer_captures:
        Probability boost for choosing a capture over a quiet move, so
        generated games actually make contact rather than shuffling
        pieces forever.
    state:
        Starting position.  Defaults to the standard army on
        ``topology``.  Pass a custom :class:`GameState` for variant
        setups (e.g. a playable torus position where the back ranks
        aren't adjacent across the seam).  Mutated in-place.

    Returns
    -------
    list[Move]
        Fully-resolved moves ready for :meth:`GameScene.play_game`.
        Each move's ``.san`` field contains a readable long-algebraic
        string like ``"Nf3→e5x"`` (not standard SAN, but unambiguous).
    """
    rng = random.Random(seed)
    if state is None:
        state = GameState(topology)
    out: List[Move] = []

    for _ in range(plies):
        candidates = rules.legal_moves(state)
        if not candidates:
            break

        # optionally bias towards captures
        captures = [c for c in candidates if c.capture is not None]
        if captures and rng.random() < prefer_captures:
            pick = rng.choice(captures)
        else:
            pick = rng.choice(candidates)

        mv = _to_move(pick)
        out.append(mv)
        state.apply(mv.origin, mv.destination, mv.promotion)

    return out


def _to_move(c: Candidate) -> Move:
    """Convert a :class:`Candidate` to a :class:`Move` with a readable label."""
    label = (f"{c.piece.ptype.value}"
             f"{square_name(c.origin)}→{square_name(c.destination)}"
             + ("x" if c.capture else ""))
    return Move(
        origin=c.origin,
        destination=c.destination,
        piece=c.piece.ptype,
        is_capture=c.capture is not None,
        promotion=c.promotion,
        san=label,
    )
