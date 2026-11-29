from __future__ import annotations

import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BENCHMARK = ROOT / "skills" / "flagsmith-agent-canary" / "scripts" / "token_benchmark.py"


def test_token_benchmark_reports_measured_counts(tmp_path: Path) -> None:
    raw = tmp_path / "raw.json"
    projected = tmp_path / "projected.json"
    raw.write_text(
        '{"flags":[{"name":"agent","enabled":false,"metadata":"unused"}]}', encoding="utf-8"
    )
    projected.write_text('{"agent":false}', encoding="utf-8")

    result = subprocess.run(
        [
            sys.executable,
            str(BENCHMARK),
            "--raw-json",
            str(raw),
            "--projection",
            str(projected),
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=20,
    )

    assert result.returncode == 0, result.stderr
    assert "raw_json_tokens=" in result.stdout
    assert "projection_tokens=" in result.stdout
    assert "tokens_saved=" in result.stdout
    assert "reduction_percent=" in result.stdout


def test_skill_markdown_has_valid_agent_skills_frontmatter() -> None:
    skill_path = ROOT / "skills" / "flagsmith-agent-canary" / "SKILL.md"
    lines = skill_path.read_text(encoding="utf-8").splitlines()

    assert lines[0] == "---"
    closing_index = lines.index("---", 1)
    assert closing_index > 1

    frontmatter = lines[1:closing_index]
    assert "name: flagsmith-agent-canary" in frontmatter
    descriptions = [line for line in frontmatter if line.startswith("description:")]
    assert len(descriptions) == 1
    assert descriptions[0].split(":", 1)[1].strip()
    assert "# Flagsmith Agent Canary" in lines[closing_index + 1 :]
