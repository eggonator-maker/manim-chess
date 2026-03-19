"""Topology step/ray/wrap behaviour."""

from chess_engine import FlatTopology, CylinderTopology, TorusTopology


def test_flat_step_off_edge_returns_none():
    t = FlatTopology(8, 8)
    assert t.step((0, 0), -1, 0) is None
    assert t.step((7, 7), 1, 0) is None
    assert t.step((0, 0), 0, -1) is None
    assert t.step((7, 7), 0, 1) is None


def test_flat_step_in_bounds():
    t = FlatTopology(8, 8)
    assert t.step((4, 4), 1, 0) == (5, 4)
    assert t.step((4, 4), -1, -1) == (3, 3)


def test_cylinder_wraps_files_not_ranks():
    t = CylinderTopology(8, 8)
    # File axis wraps: stepping left from file 0 lands on file 7.
    assert t.step((0, 4), -1, 0) == (7, 4)
    assert t.step((7, 4), 1, 0) == (0, 4)
    # Rank axis does NOT wrap.
    assert t.step((4, 0), 0, -1) is None
    assert t.step((4, 7), 0, 1) is None


def test_torus_wraps_both():
    t = TorusTopology(8, 8)
    assert t.step((0, 0), -1, -1) == (7, 7)
    assert t.step((7, 7), 1, 1) == (0, 0)


def test_rectangular_board():
    """nf ≠ nr — each axis wraps by its own period."""
    t = TorusTopology(6, 10)
    assert t.step((5, 9), 1, 1) == (0, 0)
    assert t.step((0, 0), -1, 0) == (5, 0)  # file wrap at 6
    assert t.step((0, 0), 0, -1) == (0, 9)  # rank wrap at 10


def test_flat_ray_stops_at_edge():
    t = FlatTopology(8, 8)
    sqs = list(t.ray((0, 0), 1, 0))
    assert sqs == [(1, 0), (2, 0), (3, 0), (4, 0), (5, 0), (6, 0), (7, 0)]


def test_torus_ray_self_return_stops():
    """On a torus an unbounded ray would loop forever. The self-return
    check in ray() cuts it at exactly one full cycle."""
    t = TorusTopology(8, 8)
    sqs = list(t.ray((0, 0), 1, 0))
    # Visits 7 squares then hits (0,0) again and stops — no infinite loop.
    assert len(sqs) == 7
    assert (0, 0) not in sqs


def test_torus_diagonal_ray_on_rectangular_board():
    """Diagonal on a 4×6 torus: cycle length is lcm(4,6)=12, so 11 steps
    before self-return. This is the case the old n-1 cap got wrong."""
    t = TorusTopology(4, 6)
    sqs = list(t.ray((0, 0), 1, 1))
    assert len(sqs) == 11  # lcm(4,6) - 1
    assert (0, 0) not in sqs


def test_ray_respects_max_steps():
    t = FlatTopology(8, 8)
    sqs = list(t.ray((0, 0), 1, 0, max_steps=3))
    assert sqs == [(1, 0), (2, 0), (3, 0)]


def test_periodic_property():
    assert FlatTopology(8).periodic == (False, False)
    assert CylinderTopology(8).periodic == (True, False)
    assert TorusTopology(8).periodic == (True, True)
