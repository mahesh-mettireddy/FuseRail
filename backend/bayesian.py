from __future__ import annotations

import random
from dataclasses import dataclass


@dataclass(frozen=True)
class PosteriorComparison:
    probability_treatment_beats_control: float
    credible_interval: tuple[float, float]
    relative_credible_interval_pct: tuple[float, float] = (0.0, 0.0)


def compare_variants(
    control_successes: int,
    control_exposures: int,
    treatment_successes: int,
    treatment_exposures: int,
    seed: int | None = None,
    draws: int = 20_000,
) -> PosteriorComparison:
    if not 0 <= control_successes <= control_exposures:
        raise ValueError("Control successes must be between zero and its exposures")
    if not 0 <= treatment_successes <= treatment_exposures:
        raise ValueError("Treatment successes must be between zero and its exposures")
    if control_exposures < 1 or treatment_exposures < 1:
        raise ValueError("Each variant must have at least one exposure")
    if draws < 1_000:
        raise ValueError("At least 1,000 posterior draws are required")

    rng = random.Random(seed)
    control_alpha = control_successes + 1
    control_beta = control_exposures - control_successes + 1
    treatment_alpha = treatment_successes + 1
    treatment_beta = treatment_exposures - treatment_successes + 1
    differences: list[float] = []
    relative_lifts_pct: list[float] = []
    for _ in range(draws):
        treatment_rate = rng.betavariate(treatment_alpha, treatment_beta)
        control_rate = rng.betavariate(control_alpha, control_beta)
        diff = treatment_rate - control_rate
        differences.append(diff)
        rel_pct = max(-1000.0, min(1000.0, diff / max(control_rate, 0.001) * 100))
        relative_lifts_pct.append(rel_pct)
    differences.sort()
    relative_lifts_pct.sort()
    lower_index = int(0.025 * draws)
    upper_index = min(draws - 1, int(0.975 * draws))
    probability = sum(difference > 0 for difference in differences) / draws
    return PosteriorComparison(
        probability_treatment_beats_control=probability,
        credible_interval=(differences[lower_index], differences[upper_index]),
        relative_credible_interval_pct=(
            relative_lifts_pct[lower_index],
            relative_lifts_pct[upper_index],
        ),
    )
