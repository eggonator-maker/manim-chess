"""Logic-layer sanity checks (no manim imports, fast)."""
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent.parent))

import numpy as np

from manim_chess.topology  import FlatTopology, CylinderTopology, TorusTopology
from manim_chess.state     import GameState, Color, PieceType
from manim_chess.rules     import RuleSet
from manim_chess.notation  import (parse_san, parse_move_list, square_name,
                                   parse_square, move_to_uci, parse_uci,
                                   save_game_log, load_game_log)
from manim_chess.synthetic import random_game


# --------------------------------------------------------------- topology

def test_flat_bounds():
    t = FlatTopology(8)
    assert t._wrap(7, 7) == (7, 7)
    assert t._wrap(8, 0) is None
    assert t._wrap(-1, 3) is None
    # embedding is centred
    assert np.allclose(t._embed(4, 4), [0, 0, 0])

def test_cylinder_wrap():
    t = CylinderTopology(8)
    assert t._wrap(8, 3) == (0, 3)
    assert t._wrap(-1, 3) == (7, 3)
    assert t._wrap(3, 8) is None           # rank doesn't wrap
    # file 0 and file 8 embed to the same 3D point
    p0 = t._embed(0, 2)
    p8 = t._embed(8, 2)
    assert np.allclose(p0, p8, atol=1e-10)

def test_torus_wrap():
    t = TorusTopology(8)
    assert t._wrap(9, -2) == (1, 6)
    # both periods close
    assert np.allclose(t._embed(0, 0), t._embed(8, 8), atol=1e-10)

def test_shortest_delta_wraps():
    t = CylinderTopology(8)
    # from file 7 to file 0: unwrapped = -7, wrapped = +1
    du, dv = t.shortest_delta((7, 3), (0, 3))
    assert du == 1.0
    # flat: no wrapping
    f = FlatTopology(8)
    du, dv = f.shortest_delta((7, 3), (0, 3))
    assert du == -7.0

def test_ray_on_cylinder_caps_length():
    t = CylinderTopology(8)
    ray = list(t.ray((0, 3), 1, 0))
    assert len(ray) == 7        # n-1, never revisits origin
    assert ray[-1] == (7, 3)

def test_square_corners_shapes():
    for topo, samples in [(FlatTopology(8), 1),
                          (CylinderTopology(8), 4),
                          (TorusTopology(8), 3)]:
        corners = topo.square_corners((3, 3))
        assert corners.shape == (4 * samples, 3)

def test_normals_are_unit():
    for topo in [FlatTopology(8), CylinderTopology(8), TorusTopology(8)]:
        n = topo.square_normal((2, 5))
        assert abs(np.linalg.norm(n) - 1.0) < 1e-6

def test_forward_tangent_is_unit_and_in_plane():
    for topo in [FlatTopology(8), CylinderTopology(8), TorusTopology(8)]:
        for sq in [(0, 0), (3, 4), (7, 7)]:
            fwd = topo.square_forward(sq)
            n   = topo.square_normal(sq)
            assert abs(np.linalg.norm(fwd) - 1.0) < 1e-6
            # tangent ⟂ normal (up to small curvature error)
            assert abs(np.dot(fwd, n)) < 1e-3

def test_piece_orientation_frame_opposes_colours():
    """White pieces look toward +rank; black toward -rank."""
    from manim_chess.board import _orient_frame
    from manim_chess.state import Color
    for topo in [FlatTopology(8), CylinderTopology(8), TorusTopology(8)]:
        R_w = _orient_frame(topo, (3, 3), Color.WHITE)
        R_b = _orient_frame(topo, (3, 3), Color.BLACK)
        # both are proper rotations
        for R in (R_w, R_b):
            assert np.allclose(R.T @ R, np.eye(3), atol=1e-6)
            assert abs(np.linalg.det(R) - 1.0) < 1e-6
        # same normal
        n = topo.square_normal((3, 3))
        assert np.allclose(R_w[:, 2], n, atol=1e-5)
        assert np.allclose(R_b[:, 2], n, atol=1e-5)
        # forwards point opposite ways (180° rotation about normal)
        assert np.allclose(R_w[:, 1], -R_b[:, 1], atol=1e-5)
    # concrete flat-board check: white fwd is +y, black is -y
    flat = FlatTopology(8)
    assert np.allclose(_orient_frame(flat, (4, 0), Color.WHITE)[:, 1], [0, 1, 0])
    assert np.allclose(_orient_frame(flat, (4, 7), Color.BLACK)[:, 1], [0,-1, 0])


# ------------------------------------------------------------------ rules

def test_standard_opening_move_count():
    state = GameState(FlatTopology(8))
    rules = RuleSet()
    moves = rules.legal_moves(state)
    # 16 pawn moves (8 single + 8 double) + 4 knight moves = 20
    assert len(moves) == 20

def test_knight_on_cylinder_has_more_options():
    """A corner knight has 2 moves on flat, 4 on a cylinder."""
    rules = RuleSet()
    for Topo, expected in [(FlatTopology, 2), (CylinderTopology, 4)]:
        s = GameState(Topo(8), populate=False)
        from manim_chess.state import Piece
        s.pieces[(0, 0)] = Piece(Color.WHITE, PieceType.KNIGHT)
        s.turn = Color.WHITE
        moves = rules.moves_from(s, (0, 0))
        assert len(moves) == expected, f"{Topo.__name__}: got {len(moves)}"

def test_max_range_restricts_bishop():
    topo = FlatTopology(8)
    state = GameState(topo, populate=False)
    from manim_chess.state import Piece
    state.pieces[(3, 3)] = Piece(Color.WHITE, PieceType.BISHOP)
    # unrestricted bishop in centre of empty board: 13 squares
    assert len(RuleSet().moves_from(state, (3, 3))) == 13
    # restricted to 2 steps: max 8 squares
    short = RuleSet(max_range={PieceType.BISHOP: 2})
    assert len(short.moves_from(state, (3, 3))) == 8


# ----------------------------------------------------------------- check

def _pos(white=(), black=(), turn=Color.WHITE):
    """Quick position builder: white/black are lists of (PieceType, sq)."""
    from manim_chess.state import Piece
    s = GameState(FlatTopology(8), populate=False)
    for pt, sq in white:
        s.pieces[sq] = Piece(Color.WHITE, pt)
    for pt, sq in black:
        s.pieces[sq] = Piece(Color.BLACK, pt)
    s.turn = turn
    return s

def test_is_in_check_basic():
    rules = RuleSet()
    # white king on e1, black rook on e8 → white is in check
    s = _pos(white=[(PieceType.KING, (4, 0))],
             black=[(PieceType.ROOK, (4, 7))])
    assert rules.is_in_check(s, Color.WHITE)
    assert not rules.is_in_check(s, Color.BLACK)
    # block the file → check is gone
    from manim_chess.state import Piece
    s.pieces[(4, 3)] = Piece(Color.WHITE, PieceType.PAWN)
    assert not rules.is_in_check(s, Color.WHITE)

def test_king_cannot_move_into_check():
    """Ke1 with black rook on e8: king can go to d1/f1 but not d2/e2/f2."""
    rules = RuleSet()
    s = _pos(white=[(PieceType.KING, (4, 0))],
             black=[(PieceType.KING, (7, 7)), (PieceType.ROOK, (4, 7))])
    moves = rules.moves_from(s, (4, 0))
    dests = {m.destination for m in moves}
    # staying on the e-file or stepping into the rook's line is illegal
    assert (4, 1) not in dests        # e2 — still in rook's line
    # d1 and f1 step off the file → legal
    assert (3, 0) in dests
    assert (5, 0) in dests

def test_pinned_piece_cannot_expose_king():
    """A knight pinned to its king by an enemy rook has no legal moves."""
    rules = RuleSet()
    # Ke1, Ne2, black rook on e8: knight is pinned to the e-file.
    # Knights can't move along a file, so it has zero legal moves.
    s = _pos(white=[(PieceType.KING, (4, 0)), (PieceType.KNIGHT, (4, 1))],
             black=[(PieceType.ROOK, (4, 7))])
    assert not rules.is_in_check(s, Color.WHITE)   # knight blocks the rook
    assert rules.moves_from(s, (4, 1)) == []       # but it can't budge

def test_must_address_check():
    """When in check, only moves that resolve it are legal."""
    rules = RuleSet()
    # Ke1, Ra1; black rook gives check on e8.
    # White must (a) move the king off the e-file or (b) interpose Ra1→e1?
    # Actually the rook on a1 can't reach the e-file in one move while
    # blocking e8–e1 — but it CAN go to any square on rank 1, which
    # doesn't help.  So only king moves are legal.
    s = _pos(white=[(PieceType.KING, (4, 0)), (PieceType.ROOK, (0, 0))],
             black=[(PieceType.ROOK, (4, 7))])
    moves = rules.legal_moves(s)
    # every legal move must be a king move
    assert all(m.piece.ptype is PieceType.KING for m in moves)
    assert len(moves) > 0
    # and the king can't stay on the e-file
    assert all(m.destination[0] != 4 for m in moves)

def test_scholars_mate():
    """1.e4 e5 2.Qh5 Nc6 3.Bc4 Nf6?? 4.Qxf7# → checkmate."""
    state = GameState(FlatTopology(8))
    rules = RuleSet()
    seq = "e4 e5 Qh5 Nc6 Bc4 Nf6 Qxf7".split()
    parse_move_list(seq, state, rules)
    # after Qxf7 it's black to move
    assert state.turn is Color.BLACK
    assert rules.is_in_check(state, Color.BLACK)
    assert rules.legal_moves(state) == []
    assert rules.game_over(state) == "checkmate"

def test_stalemate_detection():
    """Classic stalemate: black Ka8 trapped by white Qb6 + Kc6."""
    rules = RuleSet()
    s = _pos(white=[(PieceType.KING, (2, 5)), (PieceType.QUEEN, (1, 5))],
             black=[(PieceType.KING, (0, 7))],
             turn=Color.BLACK)
    # black king on a8; queen on b6 covers a7,b7,b8; white king covers b7
    # → no legal moves but not in check
    assert not rules.is_in_check(s, Color.BLACK)
    assert rules.legal_moves(s) == []
    assert rules.game_over(s) == "stalemate"

def test_game_over_is_none_midgame():
    state = GameState(FlatTopology(8))
    assert RuleSet().game_over(state) is None

def test_check_on_cylinder_wraps():
    """A rook on a cylinder attacks across the seam."""
    from manim_chess.state import Piece
    rules = RuleSet()
    s = GameState(CylinderTopology(8), populate=False)
    # Kh4 (file 7), black rook on a4 (file 0) — on a cylinder the rook
    # reaches h4 in ONE step the short way (file 0 → file 7 wraps).
    s.pieces[(7, 3)] = Piece(Color.WHITE, PieceType.KING)
    s.pieces[(0, 3)] = Piece(Color.BLACK, PieceType.ROOK)
    s.turn = Color.WHITE
    assert rules.is_in_check(s, Color.WHITE)
    # on a flat board the same arrangement is also check (rook slides
    # the long way across rank 4), but on a smaller cylinder with a
    # blocker in between, only the wrap delivers it:
    s2 = GameState(CylinderTopology(8), populate=False)
    s2.pieces[(7, 3)] = Piece(Color.WHITE, PieceType.KING)
    s2.pieces[(0, 3)] = Piece(Color.BLACK, PieceType.ROOK)
    s2.pieces[(3, 3)] = Piece(Color.WHITE, PieceType.PAWN)  # blocker on d4
    s2.turn = Color.WHITE
    # still check on cylinder: rook wraps 0 → 7 in one step
    assert rules.is_in_check(s2, Color.WHITE)
    # same position on flat board: blocker shields the king
    s3 = GameState(FlatTopology(8), populate=False)
    s3.pieces[(7, 3)] = Piece(Color.WHITE, PieceType.KING)
    s3.pieces[(0, 3)] = Piece(Color.BLACK, PieceType.ROOK)
    s3.pieces[(3, 3)] = Piece(Color.WHITE, PieceType.PAWN)
    s3.turn = Color.WHITE
    assert not rules.is_in_check(s3, Color.WHITE)


# ---------------------------------------------------------------- notation

def test_square_roundtrip():
    assert square_name((4, 3)) == "e4"
    assert parse_square("e4", 8) == (4, 3)

def test_parse_simple_opening():
    state = GameState(FlatTopology(8))
    rules = RuleSet()
    tokens = "d4 d5 c4 c6 cxd5".split()
    moves = parse_move_list(tokens, state, rules)
    assert len(moves) == 5
    assert moves[0].destination == (3, 3)        # d4
    assert moves[4].is_capture
    assert moves[4].origin == (2, 3)             # c-pawn takes
    assert moves[4].destination == (3, 4)        # on d5

def test_knight_move_san():
    state = GameState(FlatTopology(8))
    rules = RuleSet()
    mv = parse_san("Nf3", state, rules)
    assert mv.piece is PieceType.KNIGHT
    assert mv.origin == (6, 0)      # g1
    assert mv.destination == (5, 2) # f3

def test_capture_x_not_swallowed_as_disambig():
    """Regression: ``Nxa3`` used to parse ``x`` as a file letter."""
    from manim_chess.state import Piece
    state = GameState(FlatTopology(8), populate=False)
    state.pieces[(2, 3)] = Piece(Color.WHITE, PieceType.KNIGHT)  # Nc4
    state.pieces[(0, 2)] = Piece(Color.BLACK, PieceType.PAWN)    # ...a3
    state.turn = Color.WHITE
    mv = parse_san("Nxa3", state, RuleSet())
    assert mv.origin == (2, 3)
    assert mv.destination == (0, 2)
    assert mv.is_capture

def test_full_corpus_game():
    """End-to-end: parse an entire real game from ``games.csv``."""
    csv = Path(__file__).parent.parent.parent / "manim" / "games.csv"
    from manim_chess.notation import load_csv_game
    tokens = load_csv_game(csv, 2)
    state = GameState(FlatTopology(8))
    moves = parse_move_list(tokens, state, RuleSet())
    assert len(moves) == 61

def test_castling_parse():
    """After clearing the king-side, O-O should resolve."""
    state = GameState(FlatTopology(8))
    rules = RuleSet()
    # shuffle pieces out of the way: Nf3, Nc6, e3, e6, Be2, Be7, O-O
    seq = "Nf3 Nc6 e3 e6 Be2 Be7 O-O".split()
    moves = parse_move_list(seq, state, rules)
    assert moves[-1].origin == (4, 0)
    assert moves[-1].destination == (6, 0)

def test_uci_roundtrip():
    assert move_to_uci((4, 1), (4, 3)) == "e2e4"
    assert parse_uci("e2e4", 8) == ((4, 1), (4, 3), None)
    # promotion
    assert move_to_uci((0, 6), (0, 7), PieceType.QUEEN) == "a7a8q"
    assert parse_uci("a7a8q", 8) == ((0, 6), (0, 7), PieceType.QUEEN)

def test_game_log_save_and_load(tmp_path=None):
    """Save a move sequence → reload → squares + promotions match."""
    import tempfile, os
    # scholar's mate in coordinate form
    log = [((4, 1), (4, 3), None),   # e2e4
           ((4, 6), (4, 4), None),   # e7e5
           ((3, 0), (7, 4), None),   # d1h5
           ((1, 7), (2, 5), None),   # b8c6
           ((5, 0), (2, 3), None),   # f1c4
           ((6, 7), (5, 5), None),   # g8f6
           ((7, 4), (5, 6), None)]   # h5f7#
    with tempfile.NamedTemporaryFile(mode="w", suffix=".txt", delete=False) as f:
        path = f.name
    try:
        save_game_log(path, log, header="test game")
        loaded = load_game_log(path, 8)
        assert len(loaded) == 7
        for orig, mv in zip(log, loaded):
            assert mv.origin == orig[0]
            assert mv.destination == orig[1]
            assert mv.promotion == orig[2]
        # replay into a state and verify it reaches checkmate
        s = GameState(FlatTopology(8))
        for mv in loaded:
            s.apply(mv.origin, mv.destination, mv.promotion)
        assert RuleSet().game_over(s) == "checkmate"
    finally:
        os.unlink(path)

def test_autosave_overwrite_mirrors_running_log():
    """
    The autosave path rewrites the *whole* file on every ply so the
    on-disk log always mirrors the in-memory one exactly — including
    after undo (the file shrinks).  This test exercises exactly the
    ``save_game_log`` / ``load_game_log`` usage ``_autosave`` relies on
    without needing a GUI.
    """
    import tempfile, os
    with tempfile.NamedTemporaryFile(suffix=".txt", delete=False) as f:
        path = f.name
    try:
        log = []
        # ply 1
        log.append(((4, 1), (4, 3), None))
        save_game_log(path, log, header="FlatTopology n=8  result=in-progress")
        assert len(load_game_log(path, 8)) == 1
        # ply 2
        log.append(((4, 6), (4, 4), None))
        save_game_log(path, log, header="FlatTopology n=8  result=in-progress")
        assert len(load_game_log(path, 8)) == 2
        # simulate undo — truncate and overwrite
        log = log[:-1]
        save_game_log(path, log, header="FlatTopology n=8  result=in-progress")
        loaded = load_game_log(path, 8)
        assert len(loaded) == 1
        assert loaded[0].origin == (4, 1)
        assert loaded[0].destination == (4, 3)
    finally:
        os.unlink(path)

def test_random_game_never_leaves_mover_in_check():
    """
    With strict legality, no generated ply may leave its own king in
    check.  Sanity-checks the engine-pick machinery.
    """
    rules = RuleSet()
    moves = random_game(FlatTopology(8), rules, plies=60, seed=99)
    # replay and verify after every ply: the side that *just moved*
    # (now the non-to-move side) is never in check — that'd be illegal.
    s = GameState(FlatTopology(8))
    for mv in moves:
        mover = s.turn
        s.apply(mv.origin, mv.destination, mv.promotion)
        assert not rules.is_in_check(s, mover), \
            f"ply left {mover} in check after {mv.san}"


# --------------------------------------------------------------- synthetic

def test_random_game_legal_and_reproducible():
    topo = CylinderTopology(8)
    g1 = random_game(topo, plies=20, seed=1234)
    g2 = random_game(topo, plies=20, seed=1234)
    assert len(g1) > 0
    assert [(m.origin, m.destination) for m in g1] == \
           [(m.origin, m.destination) for m in g2]

def test_torus_standard_position_is_degenerate():
    """
    On a torus the two back ranks are one wrap-step apart, so the
    standard army arrangement puts both kings under attack from the
    start (enemy K, Q, B, N all reach across the seam).  With strict
    legality that's an immediate game-over: white has no legal ply.

    This is mathematically correct — a playable torus variant needs
    a different starting arrangement or range-limited sliders.
    """
    s = GameState(TorusTopology(8))
    rules = RuleSet()
    assert rules.is_in_check(s, Color.WHITE)
    assert rules.legal_moves(s) == []
    assert rules.game_over(s) == "checkmate"

def test_random_game_on_cylinder_runs():
    g = random_game(CylinderTopology(8), plies=30, seed=0)
    assert len(g) > 0
    # every move must be on the board
    for m in g:
        assert 0 <= m.origin[0] < 8
        assert 0 <= m.destination[0] < 8


# ------------------------------------------------------------- interaction

def test_ray_pick_prefers_nearest_on_closed_surface():
    """Clicking through a cylinder must hit the near side, not the far side."""
    # The InteractiveChess scene imports manimlib so test the raw math
    # here instead (mirrors _pick_tile's body).
    from manim_chess.board import ChessBoard

    def pick(centres, squares, cam, click, scale):
        ray = click - cam
        rel = centres - cam
        t = rel @ ray / float(np.dot(ray, ray))
        proj = cam + np.outer(t, ray)
        perp = np.linalg.norm(centres - proj, axis=1)
        mask = (t > 0) & (perp < 0.45 * scale)
        if not np.any(mask):
            return None
        return squares[int(np.argmin(np.where(mask, t, np.inf)))]

    topo  = CylinderTopology(8)
    board = ChessBoard(topo, scale=0.7)
    sqs   = list(board.tile_map.keys())
    ctrs  = np.stack([board.tile_map[s].get_center() for s in sqs])

    # camera along +x looking at the tube.  File 0 is on the +x side
    # (front); file 4 is directly behind it on the far side.  A ray
    # through (0, 3)'s centre also passes near (3, 3) and (4, 3) but
    # those are further → depth test must prefer (0, 3).
    cam   = np.array([6.0, 0.0, 0.0])
    click = ctrs[sqs.index((0, 3))]
    hit   = pick(ctrs, sqs, cam, click, 0.7)
    assert hit == (0, 3), f"picked {hit}, expected front tile (0, 3)"

    # sanity: clicking way off-board returns None
    assert pick(ctrs, sqs, cam, np.array([0, 50, 0]), 0.7) is None


if __name__ == "__main__":
    import sys
    # poor-man's runner — avoids pulling in pytest for a quick smoke test
    passed = failed = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            try:
                fn()
                print(f"  PASS  {name}")
                passed += 1
            except Exception as e:
                import traceback
                print(f"  FAIL  {name}: {e}")
                traceback.print_exc()
                failed += 1
    print(f"\n{passed} passed, {failed} failed")
    sys.exit(1 if failed else 0)
