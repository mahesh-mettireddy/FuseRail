import pytest

from backend.bayesian import compare_variants
from backend.redteam_sim import run_simulation


def test_posterior_comparison_is_reproducible_and_returns_95_percent_interval() -> None:
    comparison = compare_variants(30, 100, 65, 100, seed=7)
    repeat = compare_variants(30, 100, 65, 100, seed=7)

    assert comparison == repeat
    assert comparison.probability_treatment_beats_control > 0.99
    assert comparison.credible_interval[0] > 0
    assert comparison.credible_interval[0] < comparison.credible_interval[1]


def test_comparison_rejects_impossible_counts() -> None:
    with pytest.raises(ValueError):
        compare_variants(11, 10, 5, 10)


def test_simulation_splits_exposures_and_respects_session_bounds() -> None:
    result = run_simulation(sessions=300, seed=12)

    assert result.sessions == 300
    assert result.control.exposures == 150
    assert result.treatment.exposures == 150
    assert result.control.injection_attempts + result.treatment.injection_attempts == 12
    assert result.control.blocked_injections == result.control.injection_attempts
    assert result.treatment.blocked_injections == result.treatment.injection_attempts
    assert 0.0 <= result.comparison.probability_treatment_beats_control <= 1.0
    with pytest.raises(ValueError):
        run_simulation(sessions=0)
