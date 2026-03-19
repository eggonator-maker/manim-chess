"""
chess_engine — topology-agnostic chess engine with JSON-driven custom pieces.

Public surface. Anything you need to:
  • load a game from a GameRecord
  • generate/validate moves on flat/cylinder/torus boards
  • evaluate a position
  • have a bot pick a move
is re-exported here.

The API package and worker tasks import from this module only. Nothing
else in this package is part of the stable interface.
"""

# Schemas — the JSON contract
from .schemas import (
    BoardDefinition,
    CandidateMove,
    Color,
    GameOverReason,
    GameRecord,
    MovementAtom,
    Piece,
    PieceDefinition,
    PlayedMove,
    PositionDefinition,
)

# Game loading — the ONE hydration entrypoint
from .serialization import LoadedGame, load_game_record

# Move generation & validation
from .rules import RuleSet

# State manipulation (for bots doing search)
from .state import (
    GameState,
    apply_move,
    empty_state,
    standard_start_position,
    state_from_position,
    state_to_position,
    undo_move,
)

# Topology
from .topology import BoardTopology, FlatTopology, CylinderTopology, TorusTopology, build_topology

# Notation
from .notation import move_to_uci, parse_uci, square_name, parse_square

# Bot & eval — the plug points for the engine team's real work
from .bot import BotStrategy, select_move
from .evaluation import EvalEntry, evaluate_history, material_balance, piece_value

# Presets
from .presets import build_cylinder, build_flat, build_torus, standard_pieces

__all__ = [
    # schemas
    "BoardDefinition", "CandidateMove", "Color", "GameOverReason", "GameRecord",
    "MovementAtom", "Piece", "PieceDefinition", "PlayedMove", "PositionDefinition",
    # loading
    "LoadedGame", "load_game_record",
    # rules
    "RuleSet",
    # state
    "GameState", "apply_move", "empty_state", "standard_start_position",
    "state_from_position", "state_to_position", "undo_move",
    # topology
    "BoardTopology", "FlatTopology", "CylinderTopology", "TorusTopology", "build_topology",
    # notation
    "move_to_uci", "parse_uci", "square_name", "parse_square",
    # bot & eval
    "BotStrategy", "select_move", "EvalEntry", "evaluate_history",
    "material_balance", "piece_value",
    # presets
    "build_cylinder", "build_flat", "build_torus", "standard_pieces",
]
