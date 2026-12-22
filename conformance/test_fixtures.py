import json
import os
from pathlib import Path

import pytest
import yaml

from impls import CHECKERS, IMPLS
from normalize import normalize

FIX = Path(__file__).resolve().parent.parent / "fixtures"
STATUS = yaml.safe_load((FIX / "status.yaml").read_text())
IDS = sorted(p.name for p in FIX.iterdir() if p.is_dir())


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
    actual = normalize(IMPLS[impl](inp))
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
    from impls import DIALECT, FILTER, PANDOC, run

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
