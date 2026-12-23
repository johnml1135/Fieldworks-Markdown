"""The diagnostics fixtures do not compare message texts; these do, for both readers."""
import json
import os
import shutil

import pytest

from impls import DIALECT, FILTER, MDIT_CLI, PANDOC, run

SRC = """---
writing-systems:
  qaa-x-foo: {name: Foo}
  qaa-Latn-x-kal: {name: Kal}
---

[a]{lang=qaa-x-kal}
"""
MESSAGE = "writing system qaa-x-kal is not in writing-systems (not used for it: qaa-latn-x-kal)"


def messages(cmd):
    r = run(cmd)
    assert r.returncode == 0, r.stderr
    return [json.loads(line)["message"] for line in r.stderr.splitlines() if line.startswith("{")]


@pytest.mark.parametrize("reader", ["pandoc-fwmd", "markdown-it-fwmd"])
def test_near_misses_of_a_private_language(reader, tmp_path):
    path = tmp_path / "input.md"
    path.write_text(SRC, encoding="utf-8")
    if reader == "markdown-it-fwmd":
        cmd = ["node", MDIT_CLI, "--check", path]
    elif not shutil.which(PANDOC):
        pytest.skip("no Pandoc: its message is NOT checked")
    else:
        cmd = [PANDOC, "-f", DIALECT + "+sourcepos", "-L", FILTER, "-M", "fwmd-check=true",
               "-t", "native", "-o", os.devnull, path]
    assert messages(cmd) == [MESSAGE]
