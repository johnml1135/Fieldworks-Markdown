import json
import os
import unicodedata
from collections import Counter
from html.parser import HTMLParser
from pathlib import Path

import pytest
import yaml

from impls import CHECKERS, DIALECT, FILTER, IMPLS, pandoc
from normalize import normalize

FIX = Path(__file__).resolve().parent.parent / "fixtures"
STATUS = yaml.safe_load((FIX / "status.yaml").read_text())
IDS = sorted(p.name for p in FIX.iterdir() if p.is_dir())


# A code fence that nothing closes: here Pandoc writes the final newline too, so markdown-it's stays.
NEWLINE_KEPT = {"l1-div-code-fence-close"}


def status_of(case, impl):
    return STATUS.get(case, {}).get(impl, "pass")


def test_status_lists_every_fixture():
    assert sorted(STATUS) == IDS


@pytest.mark.parametrize("impl", sorted(IMPLS))
@pytest.mark.parametrize("case", IDS)
def test_render(case, impl):
    if impl == "mystmd" and not os.environ.get("MYSTMD"):
        pytest.skip("set MYSTMD to a command that renders a file to HTML")
    st = status_of(case, impl)
    if st == "untested":
        pytest.skip("not yet evaluated")
    inp = FIX / case / "input.md"
    expected = (FIX / case / "expected.html").read_text()
    actual = normalize(IMPLS[impl](inp), impl == "markdown-it-fwmd" and case not in NEWLINE_KEPT)
    if st == "xfail":
        assert actual != expected, "xfail case now passes: update fixtures/status.yaml"
        pytest.xfail("known gap")
    assert actual == expected


@pytest.mark.parametrize("checker", sorted(CHECKERS))
@pytest.mark.parametrize("case", [c for c in IDS if (FIX / c / "expected-errors.json").exists()])
def test_check(case, checker):
    """Code, severity and line must match exactly, and so must column and endColumn where the fixture gives
    them. Message text is not compared."""
    st = status_of(case, "check-" + checker)
    if st == "untested":
        pytest.skip("not yet evaluated")
    expected = json.loads((FIX / case / "expected-errors.json").read_text())
    actual = CHECKERS[checker](FIX / case / "input.md")
    # a column the fixture does not give is not compared
    actual = [{k: v for k, v in a.items() if k in e} for a, e in zip(actual, expected)] + actual[len(expected):]
    if st == "xfail":
        assert actual != expected, "xfail case now passes: update fixtures/status.yaml"
        pytest.xfail("known gap")
    assert actual == expected


@pytest.mark.parametrize("checker", sorted(CHECKERS))
@pytest.mark.parametrize("case", [c for c in IDS if "-check-" not in c])
def test_valid_fixture_is_clean(case, checker):
    assert CHECKERS[checker](FIX / case / "input.md") == []


class _Attributes(HTMLParser):
    """Every attribute in a document, classes one by one, without the marks Pandoc adds itself."""

    def __init__(self, html):
        super().__init__(convert_charrefs=True)
        self.found = Counter()
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if name == "class":
                self.found.update((name, c) for c in (value or "").split())
            elif name not in ("data-pos", "data-wrapper"):
                self.found[name, value] += 1


@pytest.mark.parametrize("case", [c for c in IDS if "-block-attrs" in c or "-value" in c])
def test_filter_keeps_what_pandoc_read(case):
    """The filter may resolve roles, fonts and direction, but loses no id, class, language or other attribute
    that Pandoc alone reads, and +sourcepos does not change what it writes."""
    def html(mode, dialect, *args):
        r = pandoc(mode, ["-f", dialect, "--syntax-highlighting=none", *args, "-t", "html"], FIX / case / "input.md")
        assert r.returncode == 0, r.stderr
        return r.stdout

    plain = _Attributes(html("plain", DIALECT)).found
    filtered = html("filtered", DIALECT, "-L", FILTER)
    lost = plain - _Attributes(filtered).found
    # the gloss class picks the renderer, and .v and .a turn into lang (expected.html pins which)
    assert {k: n for k, n in lost.items() if k not in {("class", "gloss"), ("class", "v"), ("class", "a")}} == {}
    assert normalize(html("sourcepos", DIALECT + "+sourcepos", "-L", FILTER)) == normalize(filtered)


@pytest.mark.parametrize("case", ["l1-check-attr-value-nfd", "l1-check-attr-value-nfd-columns",
                                  "l1-check-columns-nfd", "l2-check-columns-nfd"])
def test_decomposed_fixture(case):
    """Pandoc composes its input, so these fixtures test something only while their bytes are not NFC."""
    text = (FIX / case / "input.md").read_text(encoding="utf-8")
    assert not unicodedata.is_normalized("NFC", text)


@pytest.mark.parametrize("flag,case", [("--html", "l2-gloss-basic"), ("--check", "l2-gloss-basic"),
                                       ("--check", "l1-check-bad-tag")])
def test_cli_process(flag, case):
    """The other tests run the CLI many times in one process; a process of its own must answer the same."""
    from impls import MDIT_CLI, mdit, run

    path = FIX / case / "input.md"
    alone, batched = run(["node", MDIT_CLI, flag, path]), mdit(flag, path)
    assert (alone.returncode, alone.stdout, alone.stderr) == (batched.returncode, batched.stdout, batched.stderr)
    assert (alone.returncode == 1) == (case == "l1-check-bad-tag")


def _latex(case):
    from impls import PANDOC, run

    r = run([PANDOC, "-s", "-f", DIALECT, "-L", FILTER, "-t", "latex", FIX / case / "input.md"])
    assert r.returncode == 0, r.stderr
    return r.stdout


def test_latex_smoke():
    """LaTeX output is not compiled here (no TeX in the test environment) and not compared byte for byte.
    It must carry the gb4e example, the font switch, and the packages those need."""
    out = _latex("l2-gloss-fm-font")
    for needle in ("\\begin{exe}", "\\label{ex-palit}", "\\gll ", "\\fwmdswitch{seh}", "\\trans ",
                   "\\usepackage{gb4e}", "\\usepackage{fontspec}", "\\newfontfamily"):
        assert needle in out, needle


def test_latex_group_and_script_fonts():
    out = _latex("l2-example-group")
    for needle in ("\\begin{exe}", "\\begin{xlist}", "\\end{xlist}", "\\ref{ex-b}", "\\label{ex-group}"):
        assert needle in out, needle
    out = _latex("l1-font-by-script")
    for needle in ("\\usepackage{fontspec}", "Abyssinica SIL", "Ezra SIL", "Doulos SIL"):
        assert needle in out, needle
    assert "gb4e" not in out  # no examples, no gb4e


def test_latex_keeps_block_id_and_language():
    """A block that gets a font switch keeps what Pandoc alone writes for it: the label a link targets and the
    babel language."""
    out = _latex("l1-block-attrs-latex")
    for i in ("q", "r", "s"):
        assert "\\hyperref[%s]" % i in out, i
        assert "\\phantomsection\\label{%s}" % i in out, i
    for needle in ("\\begin{otherlanguage}{french}", "\\begin{otherlanguage}{hebrew}",
                   "\\fwmdswitch{fr}", "\\fwmdswitch{seh}", "\\fwmdswitch{he}"):
        assert needle in out, needle
    assert "\\begin{LTR}" not in out and "\\begin{RTL}" not in out  # only an author's dir makes one
