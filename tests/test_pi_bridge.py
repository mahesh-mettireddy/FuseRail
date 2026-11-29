from backend.pi_bridge import (
    BridgeResult,
    format_flagsmith_query_command,
    run_flagsmith_gate,
    run_flagsmith_query,
    run_pi_prompt,
)


def test_missing_optional_binaries_fail_closed(monkeypatch) -> None:
    monkeypatch.setattr("backend.pi_bridge.shutil.which", lambda _name: None)

    assert not run_pi_prompt("review this release").succeeded
    assert not run_flagsmith_query("api/v1/projects/").succeeded
    assert not run_flagsmith_gate("production").succeeded


def test_query_rejects_non_api_path_before_subprocess(monkeypatch) -> None:
    monkeypatch.setattr("backend.pi_bridge.shutil.which", lambda _name: "flagsmith")

    try:
        run_flagsmith_query("--help")
    except ValueError as exc:
        assert "api/v1/" in str(exc)
    else:
        raise AssertionError("Invalid API path should be rejected")


def test_flagsmith_gate_uses_noninteractive_cli_args(monkeypatch) -> None:
    commands: list[list[str]] = []

    def fake_run(command: list[str], timeout_seconds: int) -> BridgeResult:
        commands.append(command)
        return BridgeResult(True, True, "")

    monkeypatch.setattr("backend.pi_bridge.shutil.which", lambda _name: "flagsmith")
    monkeypatch.setattr("backend.pi_bridge._run", fake_run)

    result = run_flagsmith_gate("canary-deploys")

    assert result.succeeded
    assert commands == [["flagsmith", "eval", "canary-deploys", "--test", "--json", "--no-input"]]


def test_flagsmith_query_supports_sdk_flag_and_formatting(monkeypatch) -> None:
    commands: list[list[str]] = []

    def fake_run(command: list[str], timeout_seconds: int) -> BridgeResult:
        commands.append(command)
        return BridgeResult(True, True, "[]")

    monkeypatch.setattr("backend.pi_bridge.shutil.which", lambda _name: "flagsmith")
    monkeypatch.setattr("backend.pi_bridge._run", fake_run)

    result = run_flagsmith_query("api/v1/flags/", jq_projection=".[].name", sdk=True)
    formatted = format_flagsmith_query_command("api/v1/flags/", ".[].name", sdk=True)

    assert result.succeeded
    assert commands == [
        ["flagsmith", "api", "api/v1/flags/", "--json", "--jq", ".[].name", "--sdk", "--no-input"]
    ]
    assert formatted == "flagsmith api api/v1/flags/ --json --jq '.[].name' --sdk --no-input"


def test_failed_command_reports_first_stderr_line_without_secrets(monkeypatch) -> None:
    import subprocess

    def fake_subprocess_run(*_args, **_kwargs):
        return subprocess.CompletedProcess(
            args=["flagsmith"],
            returncode=1,
            stdout="",
            stderr="\nerror: invalid key ser.AbCdEfGhIjKlMnOp rejected\nmore detail\n",
        )

    monkeypatch.setattr("backend.pi_bridge.shutil.which", lambda _name: "flagsmith")
    monkeypatch.setattr("backend.pi_bridge.subprocess.run", fake_subprocess_run)
    result = run_flagsmith_query("api/v1/flags/", sdk=True)
    assert not result.succeeded
    assert result.error == "Command exited with status 1: error: invalid key [REDACTED] rejected"
    assert "ser.AbCd" not in (result.error or "")
