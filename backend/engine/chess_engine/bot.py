"""
Move selection — stub strategies.

Three levels:
  • random   — uniform choice over legal moves. Pure smoke-test.
  • weighted — random, but captures of valuable pieces are more likely.
               Good enough to feel alive in a casual game.
  • greedy   — 1-ply minimax. Plays the move with the best worst-case
               material outcome after the opponent's reply. Will happily
               sac a queen if every reply leaves it up material, which
               is roughly how a beginner plays.

All three take the FULL LoadedGame — not just a GameState — because:
  - weighted needs piece_defs for material values
  - greedy needs ruleset to enumerate opponent replies
  - a future real engine needs topology for positional heuristics and
    move_log for opening book lookups

The signature is the stable handoff point for the engine team. They
can rewrite the internals entirely as long as select_move(LoadedGame)
→ uci_string | None still holds.
"""

from __future__ import annotations

import random
from typing import Literal

from .evaluation import material_balance, piece_value
from .schemas import CandidateMove, Color, PieceDefinition
from .serialization import LoadedGame
from .state import GameState, apply_move

BotStrategy = Literal["random", "weighted", "greedy"]


def select_move(
    loaded: LoadedGame,
    *,
    strategy: BotStrategy = "weighted",
    rng: random.Random | None = None,
) -> str | None:
    """Pick one move for the side to move. Returns UCI, or None if the
    game is already over (no legal moves)."""
    if rng is None:
        rng = random.Random()

    candidates = loaded.ruleset.legal_moves(loaded.state)
    if not candidates:
        return None

    if strategy == "random":
        chosen = rng.choice(candidates)
    elif strategy == "weighted":
        chosen = _pick_weighted(candidates, loaded.piece_defs, rng)
    elif strategy == "greedy":
        chosen = _pick_greedy(loaded, candidates, rng)
    else:
        raise ValueError(f"unknown strategy: {strategy!r}")

    return _to_uci(chosen)


# ---------------------------------------------------------------------------
#  Strategy: weighted
# ---------------------------------------------------------------------------

def _move_weight(
    m: CandidateMove, piece_defs: dict[str, PieceDefinition]
) -> float:
    """Base weight 10 + value of captured piece (0 if quiet).

    The +10 floor keeps quiet moves possible — otherwise the bot would
    never develop, only trade. Capturing a queen gives weight 19 vs a
    quiet move's 10, so it's preferred ~2:1 at random but not forced.
    """
    base = 10.0
    if m.capture is not None:
        base += piece_value(m.capture.type_id, piece_defs)
    return base


def _pick_weighted(
    candidates: list[CandidateMove],
    piece_defs: dict[str, PieceDefinition],
    rng: random.Random,
) -> CandidateMove:
    weights = [_move_weight(m, piece_defs) for m in candidates]
    return rng.choices(candidates, weights=weights, k=1)[0]


# ---------------------------------------------------------------------------
#  Strategy: greedy (1-ply minimax)
# ---------------------------------------------------------------------------

def _pick_greedy(
    loaded: LoadedGame,
    candidates: list[CandidateMove],
    rng: random.Random,
) -> CandidateMove:
    """For each of our moves, find the opponent's best material reply;
    pick the move whose worst case is best. Ties broken randomly.

    This is where the full LoadedGame matters: we need ruleset to
    enumerate opponent replies AND piece_defs for material_balance on
    hypothetical positions. Neither is in a bare GameState.
    """
    ruleset = loaded.ruleset
    piece_defs = loaded.piece_defs
    us = loaded.state.turn
    # material_balance is always white-POV; flip sign if we're black.
    sign = 1 if us is Color.WHITE else -1

    best_score: float | None = None
    best_moves: list[CandidateMove] = []

    for m in candidates:
        next_state, _ = apply_move(loaded.state, m.origin, m.destination, m.promotion)

        # Opponent's turn. Find THEIR best material outcome.
        replies = ruleset.legal_moves(next_state)
        if not replies:
            # Opponent has no moves. Mate or stalemate.
            over = ruleset.game_over(next_state)
            if over == "checkmate":
                # We delivered mate — instantly best.
                return m
            else:
                # Stalemate — treat as 0 material (drawish).
                our_score = 0.0
        else:
            # Worst case for us = best case for them. Find the reply
            # that leaves them with the most material.
            worst = None
            for r in replies:
                after, _ = apply_move(next_state, r.origin, r.destination, r.promotion)
                mat, _ = material_balance(after, piece_defs)
                # From OUR perspective:
                score = sign * mat
                if worst is None or score < worst:
                    worst = score
            our_score = worst if worst is not None else 0.0

        if best_score is None or our_score > best_score:
            best_score = our_score
            best_moves = [m]
        elif our_score == best_score:
            best_moves.append(m)

    return rng.choice(best_moves)


# ---------------------------------------------------------------------------
#  Helpers
# ---------------------------------------------------------------------------

def _to_uci(m: CandidateMove) -> str:
    from .notation import move_to_uci
    return move_to_uci(m.origin, m.destination, m.promotion)
