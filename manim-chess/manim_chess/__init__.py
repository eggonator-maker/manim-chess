"""
manim_chess — flexible multi-surface chess visualisation for manimgl.

Quick start
-----------
>>> from manimlib import *
>>> from manim_chess import *
>>>
>>> class Demo(ThreeDScene):
...     def construct(self):
...         board = ChessBoard(CylinderTopology(8))
...         self.play(FadeIn(board))

Package layout
--------------
``topology``   — board geometry (flat / cylinder / torus / extensible)
``state``      — piece enum, colour, minimal game state
``rules``      — topology-aware movement generation
``notation``   — SAN parsing into :class:`Move` dataclass
``board``      — :class:`ChessBoard` VGroup (the renderer)
``game_scene`` — :class:`GameScene` with load_pgn / play_game / step_to /
                 highlight_legal
``synthetic``  — random legal game generator for any topology
"""

from .topology  import (
    BoardTopology,
    FlatTopology,
    CylinderTopology,
    TorusTopology,
    Square,
)
from .state     import Color, GameState, Piece, PieceType
from .rules     import Candidate, RuleSet
from .notation  import (
    Move,
    SanError,
    load_csv_game,
    load_game_log,
    move_to_uci,
    parse_move_list,
    parse_san,
    parse_square,
    parse_uci,
    save_game_log,
    square_name,
)
from .board       import ChessBoard, ChessSquare
from .game_scene  import GameScene
from .interactive import InteractiveChess
from .synthetic   import random_game

__all__ = [
    # topology
    "BoardTopology", "FlatTopology", "CylinderTopology", "TorusTopology",
    "Square",
    # state
    "Color", "GameState", "Piece", "PieceType",
    # rules
    "Candidate", "RuleSet",
    # notation
    "Move", "SanError", "load_csv_game", "load_game_log",
    "move_to_uci", "parse_move_list", "parse_san", "parse_square",
    "parse_uci", "save_game_log", "square_name",
    # rendering
    "ChessBoard", "ChessSquare",
    # scenes
    "GameScene", "InteractiveChess",
    # synthesis
    "random_game",
]
