import io
import json
import os
import re
import shutil
import subprocess
import textwrap
import unicodedata
import zipfile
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
    for needle in ("\\begin{exe}", "\\begin{xlist}", "\\end{xlist}", "(\\ref{ex-b})", "\\label{ex-group}"):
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


def _pandoc_pipe(args, data):
    from impls import PANDOC

    r = subprocess.run(["nice", "-n", "10", PANDOC, *args], input=data, capture_output=True)
    assert r.returncode == 0, r.stderr
    return r.stdout


def _export_bytes(to, source):
    """`source` run through the filter to `to`, without a file."""
    return _pandoc_pipe(["-f", DIALECT, "-L", str(FILTER), "-t", to, "-o", "-"], source.encode())


def _export(to, source):
    """The output as text; a docx as the JSON Pandoc reads back from it."""
    out = _export_bytes(to, source)
    return (_pandoc_pipe(["-f", "docx", "-t", "json"], out) if to == "docx" else out).decode()


def _nodes(tree, kind):
    """Every element of a type in Pandoc's JSON."""
    if isinstance(tree, dict):
        if tree.get("t") == kind:
            yield tree["c"]
        tree = list(tree.values())
    if isinstance(tree, list):
        for x in tree:
            yield from _nodes(x, kind)


_LATEX_UNESC = {
    r"\textbackslash{}": "\\",
    r"\{": "{",
    r"\}": "}",
    r"\$": "$",
    r"\&": "&",
    r"\#": "#",
    r"\%": "%",
    r"\_": "_",
    r"\textasciitilde{}": "~",
    r"\textasciicircum{}": "^",
    "{[}": "[",
    "{]}": "]",
    "{*}": "*",
    r"\ ": " ",
    r"\mbox{}": "",
}
_LATEX_UNESC_RE = re.compile(
    r"\\fwmdswitch\{[^}]*\}|"
    + "|".join(re.escape(k) for k in _LATEX_UNESC)
    + r"|[{}]"
)


def _unescape_invalid_latex(body):
    return [
        _LATEX_UNESC_RE.sub(lambda m: _LATEX_UNESC.get(m.group(0), ""), line)
        for line in body.split("\\\\\n")
    ]


def _assert_exported(to, out, gloss):
    """The text of a gloss fence is in the output as written, line for line."""
    if to == "plain":
        assert textwrap.indent(gloss, "    ") in out
    elif to == "latex":
        assert "\\begin{verbatim}" not in out
        blocks = re.findall(r"\\begin\{flushleft\}\\ttfamily\n(.*?)\n\\end\{flushleft\}", out, re.S)
        assert gloss.expandtabs(4).splitlines() in [_unescape_invalid_latex(b) for b in blocks], out
    else:
        assert gloss in [text for _, text in _nodes(json.loads(out), "CodeBlock")]


def _fences(source):
    return re.findall(r"^```\{\.gloss[^}]*\}\n(.*?)\n```$", source, re.M | re.S)


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
@pytest.mark.parametrize("case", ["l2-check-gloss-unknown-tier", "l2-check-gloss-misaligned",
                                  "l2-check-gloss-sn-bad-guid"])
def test_export_keeps_invalid_gloss(case, to):
    """R-L2-5: no format drops an example that has an error."""
    source = (FIX / case / "input.md").read_text()
    [gloss] = _fences(source)
    _assert_exported(to, _export(to, source), gloss)


@pytest.mark.parametrize("to", ["latex", "docx"])
def test_export_invalid_gloss_keeps_its_id(to):
    source = (FIX / "l2-check-gloss-misaligned" / "input.md").read_text() + "\nSee [the example](#ex-bad).\n"
    out = _export_bytes(to, source)
    if to == "latex":
        assert b"\\phantomsection\\label{ex-bad}" in out and b"\\hyperref[ex-bad]" in out
    else:
        # Pandoc's docx reader drops the bookmark of a code block, so look at the file itself
        xml = zipfile.ZipFile(io.BytesIO(out)).read("word/document.xml").decode()
        [anchor] = re.findall(r'<w:hyperlink w:anchor="([^"]+)"', xml)
        assert re.search(r'<w:bookmarkStart [^>]*w:name="%s"' % re.escape(anchor), xml)


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
def test_export_invalid_member(to):
    """An invalid first member of a group is kept, and in LaTeX it has a list item of its own without a letter."""
    source = (FIX / "l2-check-example-invalid-member" / "input.md").read_text()
    out = _export(to, source)
    _assert_exported(to, out, _fences(source)[0])
    if to == "latex":
        assert "\\begin{xlist}\n\n\\item[]" in out


def test_latex_invalid_gloss_font_switches():
    """#271: a broken gloss registers font switches per line, keeps markers outside, and leaves NO_LANG plain."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: he\n"
        "analysis: en\n"
        "writing-systems:\n"
        "  he: { font: DejaVu Sans }\n"
        "  en-fonipa: { font: DejaVu Sans }\n"
        "  en: { font: DejaVu Sans }\n"
        "  fr: { font: DejaVu Sans }\n"
        "---\n\n"
        "```{.gloss #ex-he}\n"
        "\\tx-he  שלום עולם\n"
        "\\tx-en-fonipa  [ʃaˈlom]\n"
        "\\mb  שלום\n"
        "\\ge-123bad  peace\n"
        "\\xx  foo\n"
        "\\sn  3f2b8c1e-5a7d-4e90-b1c2-0a9d6e4f7b31\n"
        "\\sn-en  nope\n"
        "\n"
        "non-tier שלום\n"
        "```\n\n"
        "```{.gloss lang=fr}\n"
        "bonjour\n"
        "```\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    for needle in (
        "\\usepackage{fontspec}",
        "\\expandafter\\newfontfamily\\csname fwmdfont@he\\endcsname{DejaVu Sans}",
        "\\expandafter\\newfontfamily\\csname fwmdfont@en-fonipa\\endcsname{DejaVu Sans}",
        "\\expandafter\\newfontfamily\\csname fwmdfont@en\\endcsname{DejaVu Sans}",
        "\\expandafter\\newfontfamily\\csname fwmdfont@fr\\endcsname{DejaVu Sans}",
    ):
        assert needle in out, needle
    assert "\\begin{verbatim}" not in out
    assert (
        "\\phantomsection\\label{ex-he}\n"
        "\\begin{flushleft}\\ttfamily\n"
        "\\textbackslash{}tx-he\\ \\ {\\fwmdswitch{he}שלום\\ עולם}\\\\\n"
        "\\textbackslash{}tx-en-fonipa\\ \\ {\\fwmdswitch{en-fonipa}{[}ʃaˈlom{]}}\\\\\n"
        "\\textbackslash{}mb\\ \\ {\\fwmdswitch{he}שלום}\\\\\n"
        "\\textbackslash{}ge-123bad\\ \\ {\\fwmdswitch{en}peace}\\\\\n"
        "\\textbackslash{}xx\\ \\ {\\fwmdswitch{he}foo}\\\\\n"
        "\\textbackslash{}sn\\ \\ 3f2b8c1e-5a7d-4e90-b1c2-0a9d6e4f7b31\\\\\n"
        "\\textbackslash{}sn-en\\ \\ nope\\\\\n"
        "\\mbox{}\\\\\n"
        "{\\fwmdswitch{he}non-tier\\ שלום}\n"
        "\\end{flushleft}"
    ) in out, out
    assert (
        "\\begin{flushleft}\\ttfamily\n"
        "{\\fwmdswitch{fr}bonjour}\n"
        "\\end{flushleft}"
    ) in out, out


def test_latex_invalid_gloss_end_verbatim():
    """#271: \\end{verbatim} and specials in a broken gloss are escaped in flushleft, never verbatim/Shaded."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: seh\n"
        "analysis: en\n"
        "---\n\n"
        "```{.gloss}\n"
        "\\tx-seh  \\ { } $ & # % _ ~ ^ [ ]\n"
        "* star\n"
        "\n"
        "\\end{verbatim}\n"
        "```\n"
    )
    out = _pandoc_pipe(
        ["-s", "--syntax-highlighting=none", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    assert "\\begin{verbatim}" not in out
    assert "\\begin{Shaded}" not in out
    assert (
        "\\begin{flushleft}\\ttfamily\n"
        "\\textbackslash{}tx-seh\\ \\ {\\fwmdswitch{seh}\\textbackslash{}\\ \\{\\ \\}\\ \\$\\ \\&\\ \\#\\ \\%\\ \\_\\ \\textasciitilde{}\\ \\textasciicircum{}\\ {[}\\ {]}}\\\\\n"
        "{\\fwmdswitch{seh}*\\ star}\\\\\n"
        "\\mbox{}\\\\\n"
        "{\\fwmdswitch{seh}\\textbackslash{}end\\{verbatim\\}}\n"
        "\\end{flushleft}"
    ) in out, out


def test_latex_invalid_gloss_leading_star_without_switch():
    """#271: a line starting with * with no language switch escapes * so \\\\ never consumes it."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "---\n\n"
        "```{.gloss}\n"
        "first\n"
        "* second\n"
        "```\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    assert (
        "\\begin{flushleft}\\ttfamily\n"
        "first\\\\\n"
        "{*}\\ second\n"
        "\\end{flushleft}"
    ) in out, out


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
def test_export_leaves_out_sense_ids(to):
    """R-L2-6: `sn` is not shown."""
    source = (FIX / "l2-gloss-sn" / "input.md").read_text()
    out = _export(to, source)
    assert "ndapalita" in out
    for needle in ["\\sn"] + re.findall(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", source):
        assert needle not in out, needle


def _id_row_guids(source):
    guids = []
    for line in source.splitlines():
        if re.match(r"^\\(?:wa|am|ms|sn)\s", line):
            guids.extend(re.findall(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", line))
    return guids


def test_latex_full_rows():
    """R-L2-9 / R-L2-14: lc, wg, wc and visible ap print verbatim as plain lines; \\glll keeps \\mb, \\ge and \\ps adjacent with no consecutive \\\\; hidden IDs and all-approved ap are omitted."""
    source = (FIX / "l2-gloss-full-rows" / "input.md").read_text()
    out = _latex("l2-gloss-full-rows")
    for needle in ("\\begin{exe}", "\\glll ", "soma", "they.are.reading", "unapproved", "parser", "none", "\\trans "):
        assert needle in out, needle
    # \mb, \ge and \ps stay back-to-back inside \glll even when \lc appears between them in the source
    lines = out.splitlines()
    glll_idx = next(i for i, line in enumerate(lines) if line.startswith("\\glll "))
    assert "2-" in lines[glll_idx + 1] and "child" in lines[glll_idx + 1], lines[glll_idx:glll_idx + 5]
    assert "n:Any-" in lines[glll_idx + 2], lines[glll_idx:glll_idx + 5]
    assert "soma" not in lines[glll_idx + 1] and "soma" not in lines[glll_idx + 2], lines[glll_idx:glll_idx + 5]
    assert "soma" in lines[glll_idx + 3], lines[glll_idx:glll_idx + 5]
    assert not lines[glll_idx + 3].startswith("\\\\"), lines[glll_idx:glll_idx + 5]
    # No consecutive \\ line breaks and no \\ directly before \glll
    assert not re.search(r"\\\\\s*\\\\", out), out
    assert not re.search(r"\\\\\s*\\glll\b", out), out
    for hidden in ["\\wa", "\\am", "\\ms", "\\sn"] + _id_row_guids(source):
        assert hidden not in out, hidden
    hidden_ap = _latex("l2-gloss-ap-hidden")
    assert "children" in hidden_ap and "approved" not in hidden_ap


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
def test_export_leaves_out_all_id_rows(to):
    """R-L2-6 / R-L2-14: wa, am, ms, sn are omitted in plain, docx and LaTeX; all-approved ap is omitted."""
    source = (FIX / "l2-gloss-full-rows" / "input.md").read_text()
    out = _export(to, source)
    for needle in ("Watoto", "they.are.reading", "unapproved"):
        assert needle in out, needle
    for hidden in ["\\wa", "\\am", "\\ms", "\\sn"] + _id_row_guids(source):
        assert hidden not in out, hidden
    hidden_ap_out = _export(to, (FIX / "l2-gloss-ap-hidden" / "input.md").read_text())
    assert "children" in hidden_ap_out and "approved" not in hidden_ap_out


def test_latex_wt_wq():
    """R-L2-9 / R-L2-15: \\wt prints after \\ge as a plain line; \\wq is omitted; broken-gloss fallback switches \\wt and leaves \\wq plain."""
    out = _latex("l2-gloss-wt-wq")
    lines = out.splitlines()
    gll_idx = next(i for i, line in enumerate(lines) if line.startswith("\\gll "))
    assert "2-" in lines[gll_idx + 1] and "child" in lines[gll_idx + 1], lines[gll_idx:gll_idx + 5]
    assert "they.are.reading|they.read" in lines[gll_idx + 2], lines[gll_idx:gll_idx + 5]
    assert not re.search(r"\\\\\s*\\\\", out), out
    for hidden in ("\\wq", "llm:gloss,guess;left=1;partial", "lex"):
        assert hidden not in out, hidden
    # Broken gloss fallback: \wt gets analysis-language \fwmdswitch, \wq stays plain.
    broken = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: sw\n"
        "analysis: en\n"
        "writing-systems:\n"
        "  en: { font: DejaVu Sans }\n"
        "---\n\n"
        "```{.gloss}\n"
        "\\tx  Watoto  kitabu\n"
        "\\wt  children\n"
        "\\wq  lex  llm:guess\n"
        "```\n"
    )
    broken_out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        broken.encode(),
    ).decode()
    assert "\\textbackslash{}wt\\ \\ {\\fwmdswitch{en}children}" in broken_out, broken_out
    assert "\\textbackslash{}wq\\ \\ lex\\ \\ llm:guess" in broken_out, broken_out


@pytest.mark.parametrize("to", ["plain", "latex", "docx"])
def test_export_leaves_out_wq(to):
    """R-L2-6 / R-L2-15: \\wt is exported verbatim while \\wq is omitted in plain, docx and LaTeX."""
    source = (FIX / "l2-gloss-wt-wq" / "input.md").read_text()
    out = _export(to, source)
    assert "they.are.reading|they.read" in out, out
    for hidden in ("\\wq", "llm:gloss,guess;left=1;partial", "lex"):
        assert hidden not in out, hidden


def test_export_slides_keep_invalid_gloss_as_html():
    """A slide format is HTML, so an invalid gloss stays the <pre> it is in HTML."""
    out = _export("revealjs", (FIX / "l2-check-gloss-misaligned" / "input.md").read_text())
    assert '<pre id="ex-bad" class="gloss-invalid">' in out


@pytest.mark.parametrize("to", ["gfm", "commonmark"])
def test_export_markdown_keeps_invalid_gloss_id(to):
    """These writers give a code block no id, so a link to an invalid gloss needs one around it."""
    source = (FIX / "l2-check-gloss-misaligned" / "input.md").read_text() + "\nSee [the example](#ex-bad).\n"
    out = _export(to, source)
    assert '<div id="ex-bad">' in out and "(#ex-bad)" in out
    assert "```\n%s\n```" % _fences(source)[0] in out


def test_latex_judgement():
    """R-L2-16: gb4e emits \\ex[<escaped>]{<body>} for *, ?, ??, and # (\\#), including inside xlist."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: tr\n"
        "analysis: en\n"
        "---\n\n"
        "```{.gloss #ex-star judgement=\"*\"}\n"
        "\\tx-tr  evda\n"
        "\\ft-en  'ungrammatical'\n"
        "```\n\n"
        "```{.gloss #ex-q judgement=\"?\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        "```{.gloss #ex-qq judgement=\"??\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        "```{.gloss #ex-hash judgement=\"#\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        "```{.gloss judgement=\"*\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        "::: {.example #ex-grp}\n\n"
        "```{.gloss #ex-ok}\n"
        "\\tx-tr  evde\n"
        "```\n\n"
        "```{.gloss #ex-bad judgement=\"*\"}\n"
        "\\tx-tr  evda\n"
        "```\n\n"
        ":::\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    for needle in (
        "\\ex[*]{\\label{ex-star}\n",
        "\\ex[?]{\\label{ex-q}\n",
        "\\ex[??]{\\label{ex-qq}\n",
        "\\ex[\\#]{\\label{ex-hash}\n",
        "\\ex[*]{\n",
        "\\ex[*]{\\label{ex-bad}\n",
        "\n}\n\\end{exe}",
        "\n}\n\n\\end{xlist}",
        "\\usepackage{gb4e}",
    ):
        assert needle in out, (needle, out)


@pytest.mark.parametrize("to", ["plain", "docx"])
def test_export_judgement(to):
    """R-L2-16: plain and docx prefix valid judgement directly before the first visible line."""
    source = (FIX / "l2-gloss-judgement" / "input.md").read_text()
    out = _export(to, source)
    assert "*evda" in out, out
    assert "??evda" in out, out


def test_latex_font_files():
    """#296: font-files emits fontspec Path/BoldFont/ItalicFont/BoldItalicFont options with {regular}."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: ta\n"
        "analysis: en\n"
        "writing-systems:\n"
        "  ta:\n"
        "    font: Noto Sans Tamil\n"
        "    font-files:\n"
        "      path: fonts/\n"
        "      regular: NotoSansTamil-Regular.ttf\n"
        "      bold: NotoSansTamil-Bold.ttf\n"
        "      italic: NotoSansTamil-Italic.ttf\n"
        "      bold-italic: NotoSansTamil-BoldItalic.ttf\n"
        "  sw:\n"
        "    font-files:\n"
        "      path: vendor\\fonts\n"
        "      regular: Swahili-Regular.ttf\n"
        "  tr:\n"
        "    font-files:\n"
        "      regular: Turkish-Regular.ttf\n"
        "  fr:\n"
        "    font: DejaVu Sans\n"
        "    font-files:\n"
        "      path: fonts]\n"
        "      regular: Evil.ttf\n"
        "  de:\n"
        "    font: DejaVu Sans\n"
        "    font-files:\n"
        "      regular: Safe.ttf\n"
        "      bold: Bad,Scale=99.ttf\n"
        "  en:\n"
        "    font: DejaVu Sans\n"
        "---\n\n"
        "[தமிழ்]{.v} [habari]{lang=sw} [evda]{lang=tr} [bon]{lang=fr} [gut]{lang=de} [hello]{.a}\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    assert (
        "\\expandafter\\newfontfamily\\csname fwmdfont@ta\\endcsname"
        "[Path=fonts/,BoldFont=NotoSansTamil-Bold.ttf,ItalicFont=NotoSansTamil-Italic.ttf,BoldItalicFont=NotoSansTamil-BoldItalic.ttf]"
        "{NotoSansTamil-Regular.ttf}"
    ) in out, out
    assert (
        "\\expandafter\\newfontfamily\\csname fwmdfont@sw\\endcsname"
        "[Path=vendor/fonts/]"
        "{Swahili-Regular.ttf}"
    ) in out, out
    assert (
        "\\expandafter\\newfontfamily\\csname fwmdfont@tr\\endcsname"
        "{Turkish-Regular.ttf}"
    ) in out, out
    # Unsafe fontspec/TeX metacharacters reject font-files and fall back to font:
    assert "\\expandafter\\newfontfamily\\csname fwmdfont@fr\\endcsname{DejaVu Sans}" in out, out
    assert "fonts]" not in out and "Evil.ttf" not in out, out
    assert "\\expandafter\\newfontfamily\\csname fwmdfont@de\\endcsname{DejaVu Sans}" in out, out
    assert "Scale=99" not in out and "Safe.ttf" not in out, out
    assert (
        "\\expandafter\\newfontfamily\\csname fwmdfont@en\\endcsname{DejaVu Sans}"
    ) in out, out


def test_latex_code_ws_switch():
    """#296: inline Code with .v, .a or lang= switches to the WS font in LaTeX and breaks TeX ligatures; untagged/fontless stay \\texttt."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: tr\n"
        "analysis: en\n"
        "writing-systems:\n"
        "  tr: { font: DejaVu Sans }\n"
        "  en: { font: DejaVu Sans }\n"
        "  en-fonipa: { font: DejaVu Sans }\n"
        "---\n\n"
        "`evda`{.v} `a--b---c`{.v} ``` ``x'' ```{.a} `ʀ`{lang=en-fonipa} `note_1`{.a} `plain` `nope`{lang=x-unknown}\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    assert "{\\fwmdswitch{tr}evda}" in out, out
    assert "{\\fwmdswitch{tr}a-{}-b-{}-{}-c}" in out, out
    assert "{\\fwmdswitch{en}`{}`x'{}'}" in out, out
    assert "{\\fwmdswitch{en-fonipa}ʀ}" in out, out
    assert "{\\fwmdswitch{en}note\\_1}" in out, out
    assert "\\texttt{plain}" in out, out
    assert "\\texttt{nope}" in out, out
    assert "\\expandafter\\newfontfamily\\csname fwmdfont@en-fonipa\\endcsname{DejaVu Sans}" in out, out


def test_latex_spacing_and_glll_orders():
    """#296: no \\\\ before \\gll/\\glll/\\trans; \\\\ ends \\trans before \\nt; \\gll/\\glll handles \\ps and \\ge in any order."""
    source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: tr\n"
        "analysis: en\n"
        "---\n\n"
        "```{.gloss #ex-gll}\n"
        "\\tx-tr  evda\n"
        "\\mb-tr  ev-da\n"
        "\\ge-en  house-LOC\n"
        "\\ft-en  'at home'\n"
        "\\nt-en  Note text.\n"
        "```\n\n"
        "```{.gloss #ex-tx-ft}\n"
        "\\tx-tr  evda\n"
        "\\ft-en  'at home'\n"
        "```\n\n"
        "```{.gloss #ex-ps-first}\n"
        "\\tx-tr  evda\n"
        "\\ps-en  n-suf\n"
        "\\mb-tr  ev-da\n"
        "\\ge-en  house-LOC\n"
        "```\n\n"
        "```{.gloss #ex-ge-first}\n"
        "\\tx-tr  evda\n"
        "\\ge-en  house-LOC\n"
        "\\mb-tr  ev-da\n"
        "\\ps-en  n-suf\n"
        "\\ft-en  'at home'\n"
        "```\n\n"
        "```{.gloss #ex-lc-between}\n"
        "\\tx-tr  evda\n"
        "\\mb-tr  ev-da\n"
        "\\ge-en  house-LOC\n"
        "\\lc-tr  ev -da\n"
        "\\ps-en  n-suf\n"
        "\\ft-en  'at home'\n"
        "```\n"
    )
    out = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    assert (
        "\\ex\\label{ex-gll}\n"
        "{\\fwmdswitch{tr}evda}\n"
        "\\gll {\\fwmdswitch{tr}ev-} {\\fwmdswitch{tr}da}\\\\\n"
        "{\\fwmdswitch{en}house-} {\\fwmdswitch{en}LOC}\\\\\n"
        "\\trans {\\fwmdswitch{en}'at home'}\\\\\n"
        "\\textit{{\\fwmdswitch{en}Note text.}}"
    ) in out, out
    assert (
        "\\ex\\label{ex-tx-ft}\n"
        "{\\fwmdswitch{tr}evda}\\\\\n"
        "{\\fwmdswitch{en}'at home'}"
    ) in out, out
    assert (
        "\\ex\\label{ex-ps-first}\n"
        "{\\fwmdswitch{tr}evda}\n"
        "\\glll {\\fwmdswitch{tr}ev-} {\\fwmdswitch{tr}da}\\\\\n"
        "{\\fwmdswitch{en}house-} {\\fwmdswitch{en}LOC}\\\\\n"
        "{\\fwmdswitch{en}n-} {\\fwmdswitch{en}suf}\\\\"
    ) in out, out
    assert (
        "\\ex\\label{ex-ge-first}\n"
        "{\\fwmdswitch{tr}evda}\n"
        "\\glll {\\fwmdswitch{tr}ev-} {\\fwmdswitch{tr}da}\\\\\n"
        "{\\fwmdswitch{en}house-} {\\fwmdswitch{en}LOC}\\\\\n"
        "{\\fwmdswitch{en}n-} {\\fwmdswitch{en}suf}\\\\\n"
        "\\trans {\\fwmdswitch{en}'at home'}"
    ) in out, out
    assert (
        "\\ex\\label{ex-lc-between}\n"
        "{\\fwmdswitch{tr}evda}\n"
        "\\glll {\\fwmdswitch{tr}ev-} {\\fwmdswitch{tr}da}\\\\\n"
        "{\\fwmdswitch{en}house-} {\\fwmdswitch{en}LOC}\\\\\n"
        "{\\fwmdswitch{en}n-} {\\fwmdswitch{en}suf}\\\\\n"
        "{\\fwmdswitch{tr}ev -da}\n"
        "\\trans {\\fwmdswitch{en}'at home'}"
    ) in out, out
    assert not re.search(r"\\\\\s*\\glll?\b", out), out
    assert not re.search(r"\\\\\s*\\\\", out), out


def test_xelatex_compile(tmp_path):
    """#296: compile representative FWMD LaTeX output with real xelatex when available."""
    require_xelatex = os.environ.get("FWMD_REQUIRE_XELATEX") == "1"
    xelatex = shutil.which("xelatex")
    if not xelatex:
        if require_xelatex:
            pytest.fail("xelatex not on PATH and FWMD_REQUIRE_XELATEX=1")
        pytest.skip("xelatex not on PATH")
    dejavu_dir = Path("/usr/share/fonts/truetype/dejavu")
    fonts_dir = tmp_path / "fonts"
    fonts_dir.mkdir()
    font_files = (
        "DejaVuSans.ttf",
        "DejaVuSans-Bold.ttf",
        "DejaVuSansMono-Oblique.ttf",
        "DejaVuSansMono-BoldOblique.ttf",
    )
    for name in font_files:
        src_font = dejavu_dir / name
        if not src_font.exists():
            if require_xelatex:
                pytest.fail(f"missing system font {src_font} and FWMD_REQUIRE_XELATEX=1")
            pytest.skip(f"missing system font {src_font}")
        shutil.copy2(src_font, fonts_dir / name)

    valid_source = (
        "---\n"
        "fwmd: 1\n"
        "vernacular: tr\n"
        "analysis: en\n"
        "writing-systems:\n"
        "  tr:\n"
        "    font: DejaVu Sans\n"
        "    font-files:\n"
        "      path: fonts/\n"
        "      regular: DejaVuSans.ttf\n"
        "      bold: DejaVuSans-Bold.ttf\n"
        "      italic: DejaVuSansMono-Oblique.ttf\n"
        "      bold-italic: DejaVuSansMono-BoldOblique.ttf\n"
        "  sw:\n"
        "    font: DejaVu Sans\n"
        "    font-files:\n"
        "      path: fonts/\n"
        "      regular: DejaVuSans.ttf\n"
        "      bold: DejaVuSans-Bold.ttf\n"
        "  en:\n"
        "    font: DejaVu Sans\n"
        "  en-fonipa:\n"
        "    font: DejaVu Sans\n"
        "  he:\n"
        "    font: DejaVu Sans\n"
        "---\n\n"
        "Inline code: `evda`{.v}, `a--b`{.v}, `ʀʃˈə`{lang=en-fonipa}, `note`{.a}, `plain`.\n\n"
        "Styles: **kalın**{.v}, *italik*{.v}, ***kalın-italik***{.v}.\n\n"
        "```{.gloss #ex-glll}\n"
        "\\tx-sw  Watoto wanasoma\n"
        "\\mb-sw  wa-toto wa-na-som-a\n"
        "\\lc-sw  wa- toto wa- na- soma -a\n"
        "\\ge-en  2-child 2SBJ-PRS-read-FV\n"
        "\\ps-en  n:Any-n v:Any-v:Any-v-v:Any\n"
        "\\ft-en  'The children are reading.'\n"
        "\\nt-en  A note below the translation.\n"
        "```\n\n"
        "::: {.example #ex-grp}\n\n"
        "```{.gloss #ex-grp-a}\n"
        "\\tx-tr  evda\n"
        "\\mb-tr  ev-da\n"
        "\\ge-en  house-LOC\n"
        "\\ft-en  'at home'\n"
        "```\n\n"
        "```{.gloss #ex-grp-b}\n"
        "\\tx-tr  evde\n"
        "\\mb-tr  ev-de\n"
        "\\ge-en  house-LOC\n"
        "\\ft-en  'at home'\n"
        "```\n\n"
        ":::\n\n"
        "Refs: [(1)](#ex-glll) and [(2b)](#ex-grp-b).\n\n"
        "```{.gloss #ex-star judgement=\"*\"}\n"
        "\\tx-tr  evda\n"
        "\\mb-tr  ev-da\n"
        "\\ge-en  house-LOC\n"
        "\\ft-en  'ungrammatical'\n"
        "```\n\n"
        "```{.gloss #ex-hash judgement=\"#\"}\n"
        "\\tx-tr  evde\n"
        "\\mb-tr  ev-de\n"
        "\\ge-en  house-LOC\n"
        "\\ps-en  n-suf\n"
        "\\ft-en  'infelicitous'\n"
        "```\n"
    )
    # Valid examples must pass fwmd-check cleanly (no silent fallback to verbatim flushleft).
    chk = _pandoc_pipe(
        ["-f", DIALECT + "+sourcepos", "-L", str(FILTER), "-M", "fwmd-check=true", "-t", "native", "-o", "/dev/null"],
        valid_source.encode(),
    )
    assert chk == b"", chk.decode()

    source = (
        valid_source
        + "\n"
        "```{.gloss #ex-bad}\n"
        "\\tx-he  שלום\n"
        "\\mb-tr  evda\n"
        "\\end{verbatim}\n"
        "```\n"
    )
    tex = _pandoc_pipe(
        ["-s", "-f", DIALECT, "-L", str(FILTER), "-t", "latex", "-o", "-"],
        source.encode(),
    ).decode()
    # Positive structural assertions so misaligned glosses can never silently pass as flushleft.
    assert "\\ex\\label{ex-glll}\n" in tex, tex
    glll_block = tex.split("\\ex\\label{ex-glll}\n", 1)[1].split("\\end{exe}", 1)[0]
    assert "\\glll " in glll_block, glll_block
    assert "\\begin{flushleft}" not in glll_block, glll_block
    assert "wa- toto" in glll_block, glll_block
    assert "\\trans " in glll_block, glll_block
    assert "\\textit{" in glll_block, glll_block
    star_block = tex.split("\\ex[*]{\\label{ex-star}\n", 1)[1].split("\\end{exe}", 1)[0]
    assert "\\gll " in star_block and "\\begin{flushleft}" not in star_block, star_block
    hash_block = tex.split("\\ex[\\#]{\\label{ex-hash}\n", 1)[1].split("\\end{exe}", 1)[0]
    assert "\\glll " in hash_block and "\\begin{flushleft}" not in hash_block, hash_block
    assert "(\\ref{ex-glll})" in tex, tex
    assert "(\\ref{ex-grp-b})" in tex, tex
    assert tex.count("\\begin{flushleft}") == 1, tex

    tex_path = tmp_path / "doc.tex"
    tex_path.write_text(tex, encoding="utf-8")
    r = subprocess.run(
        [xelatex, "-interaction=nonstopmode", "-halt-on-error", tex_path.name],
        cwd=tmp_path,
        capture_output=True,
        text=True,
    )
    log_path = tmp_path / "doc.log"
    log = log_path.read_text(encoding="utf-8", errors="replace") if log_path.exists() else r.stdout + r.stderr
    assert r.returncode == 0, log[-4000:]
    missing = [line for line in log.splitlines() if line.startswith("Missing character:")]
    assert not missing, "\n".join(missing)
    underfull = [line for line in log.splitlines() if "Underfull \\hbox (badness 10000)" in line]
    assert not underfull, "\n".join(underfull)
    aux = (tmp_path / "doc.aux").read_text(encoding="utf-8")
    labels = dict(re.findall(r"\\newlabel\{([^}]+)\}\{\{([^}]*)\}", aux))
    for label_id in ("ex-glll", "ex-grp", "ex-grp-a", "ex-grp-b"):
        assert label_id in labels, f"missing \\newlabel{{{label_id}}} in doc.aux:\n{aux}"
        assert "(" not in labels[label_id] and ")" not in labels[label_id], (
            f"gb4e label {label_id}={labels[label_id]!r} unexpectedly contains parentheses"
        )
