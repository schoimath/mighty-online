"""Build the offline Mighty v2 developer kit from reviewed public sources."""

import argparse
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


kit = Path(__file__).resolve().parent
repo = kit.parent

# Package only the command-line referee, example models and reference docs.
files = [
    "agent-kit/api.d.ts", "agent-kit/benchmark.mjs", "agent-kit/check.mjs",
    "agent-kit/compact-turns.mjs", "agent-kit/cooperative.js",
    "agent-kit/examples/cooperative-v2.mjs", "agent-kit/fixtures/match.json",
    "agent-kit/load-model.mjs", "agent-kit/match.mjs", "agent-kit/model-factory.mjs",
    "agent-kit/model-runtime.js", "agent-kit/play-history.js", "agent-kit/protocol.js",
    "agent-kit/starter-v2.js", "agent-kit/starter.js", "agent-kit/vendor/acorn-LICENSE.txt",
    "agent-kit/vendor/acorn.mjs", "agent-kit/G-SIMULATOR.md", "agent-kit/MODEL-GUIDE.md",
    "agent-kit/P-POLICY.md", "agent-kit/S-POLICY.md", "bot-exchange.js", "bot-sampling.js",
    "bot-setting.js", "bot-weights.js", "engine.js", "lab/game.js", "lab/live-game.js",
    "lab/partnership-policy.js", "lab/scoring.js", "lab/table-strategy.js", "table-deal.js",
    "table-friend-play.js", "table-joker.js", "table-scoring.js", "table-setting.js",
    "table-side-ace.js", "table-tactics.js", "table-trump-lead.js",
]
package = {
    "name": "mighty-ai-kit-v2",
    "private": True,
    "type": "module",
    "engines": {"node": ">=22"},
    "scripts": {
        "ai:check": "node agent-kit/check.mjs",
        "ai:match": "node agent-kit/match.mjs",
        "ai:benchmark": "node agent-kit/benchmark.mjs",
    },
}


def canonical_bytes(path):
    return path.read_bytes().replace(b"\r\n", b"\n")


def build(output):
    content = {name: canonical_bytes(repo / name) for name in files}
    content["starter-v2.mjs"] = canonical_bytes(kit / "starter-v2.mjs")
    if content["starter-v2.mjs"] != content["agent-kit/starter-v2.js"]:
        raise ValueError("Update the downloadable starter to match the v2 starter")
    content["README.md"] = canonical_bytes(kit / "README.md")
    content["package.json"] = (json.dumps(package, indent=2) + "\n").encode()
    with NamedTemporaryFile(dir=output.parent, delete=False) as temporary:
        path = Path(temporary.name)
    try:
        with ZipFile(path, "w") as archive:
            for name, data in sorted(content.items()):
                entry = ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
                entry.create_system = 3
                entry.external_attr = 0o100644 << 16
                archive.writestr(entry, data, compress_type=ZIP_DEFLATED, compresslevel=9)
        os.replace(path, output)
    finally:
        path.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=kit / "mighty-ai-kit-v2.zip")
    build(parser.parse_args().output.resolve())
