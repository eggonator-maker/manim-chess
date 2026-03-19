"""
chess_api — thin FastAPI wrapper over chess_engine.

All game logic lives in chess_engine. This package is glue: HTTP
routing, persistence, auth, and RQ queue wiring. The dependency arrow
points one way (api → engine); nothing here should be imported by the
engine package.
"""
