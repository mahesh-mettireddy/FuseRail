from __future__ import annotations

import argparse
from pathlib import Path


def measure_token_reduction(
    raw_text: str, projected_text: str, encoding_name: str = "cl100k_base"
) -> tuple[int, int, float]:
    import tiktoken

    encoding = tiktoken.get_encoding(encoding_name)
    raw_count = len(encoding.encode(raw_text))
    projected_count = len(encoding.encode(projected_text))
    percent = (raw_count - projected_count) / raw_count * 100 if raw_count else 0.0
    return raw_count, projected_count, percent


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Compare tiktoken counts for raw Flagsmith JSON and a jq projection."
    )
    parser.add_argument("--raw-json", type=Path, required=True)
    parser.add_argument("--projection", type=Path, required=True)
    parser.add_argument("--encoding", default="cl100k_base")
    args = parser.parse_args()
    raw_count, projected_count, percent = measure_token_reduction(
        args.raw_json.read_text(encoding="utf-8"),
        args.projection.read_text(encoding="utf-8"),
        args.encoding,
    )
    saved = raw_count - projected_count
    print(f"raw_json_tokens={raw_count}")
    print(f"projection_tokens={projected_count}")
    print(f"tokens_saved={saved}")
    print(f"reduction_percent={percent:.2f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
