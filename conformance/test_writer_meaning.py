"""A file the Rich editor saved means the same to Pandoc: the half of packages/editor/test/meaning.test.mjs that needs
Pandoc. Each renderer is compared with itself, so no edit can bring a new difference between Pandoc and
markdown-it-fwmd."""
import json
import shutil
import subprocess
import unicodedata

import pytest

from impls import FILTER, PANDOC, ROOT
from normalize import normalize

TESTS = ROOT / "packages" / "editor" / "test"
KNOWN = json.loads((TESTS / "meaning-known-faults.json").read_text(encoding="utf-8"))
TYPED = "Zqxj"


@pytest.fixture(scope="module")
def pairs():
    if not shutil.which(PANDOC):
        pytest.skip("no Pandoc: what the writer's files mean to Pandoc is NOT checked")

    def output(cmd, **kw):
        r = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, encoding="utf-8", **kw)
        assert r.returncode == 0, r.stderr[-2000:]
        return r.stdout

    texts = output(["node", TESTS / "_meaning.mjs"])  # needs the packages built
    html = output([PANDOC, "lua", ROOT / "conformance" / "writer_meaning.lua", FILTER], input=texts)
    return [dict(pair, html=h) for pair, h in zip(json.loads(texts), json.loads(html), strict=True)]


@pytest.mark.parametrize("check", ["pandocRewrite", "pandocTyped"])
def test_writer_meaning(pairs, check):
    of_check = [p for p in pairs if p["check"] == check]
    assert len(of_check) > 100
    # Pandoc composes its input, but not across what was typed between a letter and its mark
    def read(html):
        return unicodedata.normalize("NFC", normalize(html.replace(TYPED, "")))

    failures = {p["name"] for p in of_check if read(p["html"][0]) != read(p["html"][1])}
    known = set(KNOWN.get(check, {}))
    assert sorted(failures - known) == [], "new faults"
    assert sorted(known - failures) == [], "these now pass: take them off meaning-known-faults.json"
