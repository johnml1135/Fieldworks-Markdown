-- fwmd.lua: FieldWorks Markdown (FWMD) renderer and checker.
--
-- Render:  pandoc -f commonmark_x-smart-emoji-alerts-tex_math_dollars-definition_lists-task_lists-implicit_header_references \
--                 -L filters/fwmd.lua -t html file.md
-- Check:   same reader plus +sourcepos, and  -M fwmd-check=true -t native -o /dev/null
--          Diagnostics go to stderr as JSON lines; the exit status is 1 when any has severity "error".
--
-- Spec: spec/fwmd.md. The TypeScript twin is packages/markdown-it-fwmd (same output, same rules).

local stringify = pandoc.utils.stringify

---------------------------------------------------------------------------
-- Diagnostics
---------------------------------------------------------------------------

local diagnostics = {}
local check_mode = false
local quiet = false -- true in the render pass, so each problem is reported once

local function json_str(s)
  s = tostring(s):gsub('[%c"\\]', function(c)
    local map = { ['"'] = '\\"', ['\\'] = '\\\\', ['\n'] = '\\n', ['\r'] = '\\r', ['\t'] = '\\t' }
    return map[c] or string.format('\\u%04x', c:byte())
  end)
  return '"' .. s .. '"'
end

-- `at` (optional) is where the offending token is: { line, col, endcol } with col 0-based and endcol just past
-- the token, both in UTF-16 code units. The diagnostic then has that line, and column and endColumn (1-based).
local function report(severity, code, line, message, at)
  if quiet then return end
  local d = { seq = #diagnostics, severity = severity, code = code, line = line or 1, message = message }
  if at then
    d.line = at.line
    d.column = at.col + 1
    d.endcolumn = at.endcol + 1
  end
  diagnostics[#diagnostics + 1] = d
end

-- An input file's lines (CR removed), for columns and front matter lines: the first input file, or `source_path`
-- when the check of attribute values looks at another one. nil when it is not a file (stdin): no column then.
local sources, source_path = {}, nil
local function source_lines()
  local files = PANDOC_STATE and PANDOC_STATE.input_files
  local path = source_path or files and files[1]
  if not path then return nil end
  if sources[path] == nil then
    sources[path] = false
    local f = io.open(path, 'rb')
    if not f then return nil end
    local lines = {}
    -- Pandoc drops a byte order mark before it counts columns, so drop it here too.
    for l in (f:read('a'):gsub('^\239\187\191', '') .. '\n'):gmatch('(.-)\r?\n') do lines[#lines + 1] = l end
    f:close()
    sources[path] = lines
  end
  return sources[path] or nil
end

-- "path@10:6-10:23" -> 10, 6. A block inside a quote or list item has several ranges
-- ("path@9:3-10:1;10:3-11:1"): the first one is where it starts.
local function pos_of(el)
  local dp = el.attributes and el.attributes['data-pos']
  if not dp then return nil end
  local l, c = dp:match('^.*@(%d+):(%d+)%-%d+:%d+')
  if l then return tonumber(l), tonumber(c) end
  return nil
end

-- "path@10:6-10:23" -> 10, 6, 10, 23 (the first range). Columns are code points, a tab moves to the next
-- multiple of 4 plus 1 (commonmark-hs), so they are not byte or UTF-16 offsets.
local function range_of(el)
  local dp = el.attributes and el.attributes['data-pos']
  if not dp then return nil end
  local l1, c1, l2, c2 = dp:match('^.*@(%d+):(%d+)%-(%d+):(%d+)')
  if not l1 then l1, c1, l2, c2 = dp:match('^(%d+):(%d+)%-(%d+):(%d+)') end
  if l1 then return tonumber(l1), tonumber(c1), tonumber(l2), tonumber(c2) end
  return nil
end

-- For each text, its byte index at each pandoc column and the UTF-16 units before each byte. Built once.
local text_maps = {}
local function text_map(text)
  local m = text_maps[text]
  if not m then
    local cols, units, c, u = {}, { [0] = 0 }, 1, 0
    for p, cp in utf8.codes(text, true) do
      local next_c = cp == 9 and c + 4 - ((c - 1) % 4) or c + 1
      for k = c, next_c - 1 do cols[k] = p end
      c = next_c
      u = u + (cp >= 0x10000 and 2 or 1)
      for k = p, p + #utf8.char(cp) - 1 do units[k] = u end
    end
    m = { cols = cols, units = units }
    text_maps[text] = m
  end
  return m
end

-- Pandoc composes what it reads (NFC).
local composed_cache = {}
local function composed(s)
  if not s:find('[\128-\255]') then return s end
  -- the `|` keeps a text that starts with a space or a mark as it is
  composed_cache[s] = composed_cache[s] or pandoc.read('    |' .. s, 'commonmark').blocks[1].text:sub(2)
  return composed_cache[s]
end

-- Pandoc turns tabs into spaces (to the next multiple of 4 characters as written), then composes. Its columns
-- and text are of that line. Returns the line with tabs expanded and, when it has tabs, the written byte of each
-- of its bytes.
local function expand_tabs(text)
  if not text:find('\t', 1, true) then return text end
  local out, src, n = {}, {}, 0
  for p, cp in utf8.codes(text, true) do
    local ch = cp == 9 and string.rep(' ', 4 - n % 4) or utf8.char(cp)
    n = n + (cp == 9 and #ch or 1)
    for k = 1, #ch do src[#src + 1] = cp == 9 and p or p + k - 1 end
    out[#out + 1] = ch
  end
  src[#src + 1] = #text + 1
  return table.concat(out), src
end

-- For a source line: { composed, to }, where composed is the line as Pandoc counts it and to[b] is the byte of
-- the source line at byte b of composed (nil inside what has no exact place). `composed` is the line itself and
-- `to` is nil when the line is written composed. false when the two forms cannot be matched.
local line_maps = {}
local function line_map(text)
  local m = line_maps[text]
  if m ~= nil then return m end
  local plain, src = expand_tabs(text)
  local whole = composed(plain)
  if whole == plain then
    m = { composed = text }
  else
    -- Walk both forms together: each step is the shortest run of source characters that composes to what comes
    -- next. One character mostly; more where marks join a letter or change places (Unicode allows 30 marks).
    local to, i, j = {}, 1, 1
    while i <= #plain do
      local stop, n, c, found = i, 0, nil, false
      repeat
        stop, n = utf8.offset(plain, 2, stop), n + 1
        c = composed(plain:sub(i, stop - 1))
        found = whole:sub(j, j + #c - 1) == c
      until found or n == 32 or stop > #plain
      if not found then break end
      to[j] = src and src[i] or i
      i, j = stop, j + #c
    end
    to[j] = #text + 1
    m = i > #plain and j == #whole + 1 and { composed = whole, to = to }
  end
  line_maps[text] = m
  return m
end

-- The byte of the source line at byte b of its composed form; nil when there is no exact one.
local function source_byte(m, b)
  if not m.to then return b end
  return m.to[b]
end

-- 1-based byte index in the source line `text` of the character at pandoc column col (1-based). #text + 1 when
-- past the end; nil when the column has no exact place in the line.
local function byte_of(text, col)
  local m = line_map(text)
  if not m then return nil end
  local b = text_map(m.composed).cols[col]
  if not b then return #text + 1 end
  return source_byte(m, b)
end

-- UTF-16 code units in the first n bytes of text (n may be 0).
local function u16_len(text, n)
  local units = text_map(text).units
  return units[n] or units[#text]
end

-- A token of one source line, bytes [b1, b2) (1-based, b2 exclusive), as a position for report().
local function at_bytes(line, b1, b2)
  local lines = source_lines()
  local text = lines and lines[line]
  if not text then return nil end
  return { line = line, col = u16_len(text, b1 - 1), endcol = u16_len(text, b2 - 1) }
end

-- Attribute block `{...}` at text[open] == '{' (a well-formed one, as in markdown-it-fwmd's locate.ts):
-- returns { open, close (just after the }), toks = { { kind, name, s, e, vs, ve, value } } } with byte indices
-- into text, or nil. Tokens: #id, .class, key=value (value bare or in double quotes).
local function block_at(text, open)
  if text:sub(open, open) ~= '{' then return nil end
  local close, j = nil, open + 1
  while j <= #text and not close do
    local c = text:sub(j, j)
    if c == '"' then j = text:find('"', j + 1, true) or #text -- a `}` in quotes does not close the block
    elseif c == '}' then close = j end
    j = j + 1
  end
  if not close or text:sub(open, close):find('\n', 1, true) then return nil end
  local toks = {}
  local i = open + 1
  while i < close do
    if text:sub(i, i):match('%s') then
      i = i + 1
    else
      local s = i
      while i < close and not text:sub(i, i):match('%s') do
        if text:sub(i, i) == '"' then
          local q = text:find('"', i + 1, true)
          if not q or q > close then return nil end
          i = q
        end
        i = i + 1
      end
      local t = text:sub(s, i - 1)
      local c1 = t:sub(1, 1)
      if c1 == '#' and #t > 1 and not t:find('[%s}]') then
        toks[#toks + 1] = { kind = 'id', name = t:sub(2), s = s, e = i }
      elseif c1 == '.' and #t > 1 then
        toks[#toks + 1] = { kind = 'class', name = t:sub(2), s = s, e = i }
      else
        local key, val = t:match('^([^%s=}"\']+)=(.+)$')
        if not key then return nil end
        local vs = s + #key + 1
        local ve = i
        if val:sub(1, 1) == '"' then
          if val:sub(-1) ~= '"' or #val < 2 then return nil end
          vs, ve = vs + 1, ve - 1
        elseif val:find('["\'=]') then
          return nil
        end
        toks[#toks + 1] = { kind = 'kv', name = key, s = s, e = i, vs = vs, ve = ve, value = text:sub(vs, ve - 1),
          quoted = vs > s + #key + 1 }
      end
    end
  end
  if #toks == 0 then return nil end
  return { open = open, close = close + 1, toks = toks }
end

-- The source text of an element's data-pos range (lines joined with \n), with a function that maps an index
-- of that text to (file line, byte index in that line). nil without a source file.
local function range_text(el)
  local lines = source_lines()
  local l1, c1, l2, c2 = range_of(el)
  if not lines or not l1 or not lines[l1] or not lines[l2] then return nil end
  local parts, starts, n = {}, {}, 0
  for l = l1, l2 do
    starts[#starts + 1] = n
    parts[#parts + 1] = lines[l]
    n = n + #lines[l] + 1
  end
  local text = l1 == l2 and lines[l1] or table.concat(parts, '\n') -- no copy of a long line
  local b1, b2 = byte_of(lines[l1], c1), byte_of(lines[l2], c2)
  if not b1 or not b2 then return nil end
  local s = starts[1] + b1
  local e = starts[#starts] + b2 -- exclusive
  local function map(idx)
    local k = #starts
    while k > 1 and starts[k] >= idx do k = k - 1 end
    return l1 + k - 1, idx - starts[k]
  end
  return { text = text, s = s, e = e, map = map, lines = lines, l1 = l1, l2 = l2, e_line_byte = b2 }
end

---------------------------------------------------------------------------
-- Context: front matter
---------------------------------------------------------------------------

local ctx = { vernacular = nil, analysis = nil, ws = {}, ws_declared = false }

local function meta_str(m)
  if m == nil then return nil end
  local s = stringify(m)
  if s == '' then return nil end
  return s
end

-- keyboard: `keyman:<id>` (id is [a-z0-9_]+) or `system:<layout>` (opaque, not empty). Spec R-L1-16.
local function valid_keyboard(v)
  return v:match('^keyman:[a-z0-9_]+$') ~= nil or v:match('^system:.*%S') ~= nil
end

local function unquote(v)
  v = v:match('^%s*(.-)%s*$')
  while v:match('^[!&]') do v = v:gsub('^%S+%s*', '') end -- tags and anchors say nothing here
  if #v > 1 and ((v:sub(1, 1) == '"' and v:sub(-1) == '"') or (v:sub(1, 1) == "'" and v:sub(-1) == "'")) then
    return v:sub(2, -2)
  end
  return v
end

-- A front matter line without its YAML comment: `#` at the start or after whitespace, outside a quoted scalar.
-- A quote opens a scalar only where one can start, so `it's` stays plain text. Twin of stripComment in yaml.ts.
local function strip_comment(line)
  local quote, prev, flow, i = nil, '', false, 1 -- prev: the last character that is not a space
  while i <= #line do
    local c = line:sub(i, i)
    local spaced = i > 1 and line:sub(i - 1, i - 1):match('[ \t]') ~= nil
    if quote then
      if quote == '"' and c == '\\' then i = i + 1
      elseif c == quote then
        if quote == "'" and line:sub(i + 1, i + 1) == "'" then i = i + 1 else quote = nil end
      end
    elseif c == '#' and (i == 1 or spaced) then
      return (line:sub(1, i - 1):gsub('%s+$', ''))
    elseif (c == '!' or c == '&') and (prev == '' or prev == ':' or (flow and prev:match('[{,%[]'))) then
      while i < #line and not line:sub(i + 1, i + 1):match('[ \t]') do i = i + 1 end -- a tag or anchor
      goto continue
    elseif (c == '"' or c == "'") and (prev == '' or (prev == ':' and (flow or spaced)) or (flow and prev:match('[{,%[]'))) then
      quote = c
    elseif (c == '{' or c == '[') and (prev == '' or prev == ':') then
      flow = true
    end
    if not c:match('%s') then prev = c end
    ::continue::
    i = i + 1
  end
  return line
end

-- The keyboard values under front matter writing-systems: with their line, in document order (block maps and
-- one-line flow maps). Read from the source lines, like markdown-it-fwmd, so both give the same line.
local function scan_keyboards(lines)
  local out = {}
  if #lines == 0 or not lines[1]:match('^%-%-%-[ \t]*$') then return out end
  local in_ws, child_indent, tag = false, -1, ''
  for i = 2, #lines do
    local raw = lines[i]
    if raw:match('^%-%-%-[ \t]*$') or raw:match('^%.%.%.[ \t]*$') then break end
    raw = strip_comment(raw)
    if raw:match('%S') then
      local indent = #raw:match('^%s*')
      if indent == 0 then
        in_ws = raw:match('^writing%-systems%s*:%s*$') ~= nil
        child_indent = -1
      elseif in_ws then
        if child_indent < 0 then child_indent = indent end
        if indent == child_indent then
          local key, rest = raw:match('^%s*"([^"]*)"%s*:%s*(.*)$')
          if not key then key, rest = raw:match("^%s*'([^']*)'%s*:%s*(.*)$") end
          if not key then key, rest = raw:match('^%s*([^:%s][^:]-)%s*:%s*(.*)$') end
          if key then
            tag = key
            if rest:match('^{.*}%s*$') then
              local v = rest:match('[{,]%s*keyboard%s*:%s*("[^"]*")') or rest:match("[{,]%s*keyboard%s*:%s*('[^']*')")
                or rest:match('[{,]%s*keyboard%s*:%s*([^,}]*)')
              if v and unquote(v) ~= '' then out[#out + 1] = { tag = tag, value = unquote(v), line = i } end
            end
          end
        elseif indent > child_indent then
          local v = raw:match('^%s*keyboard%s*:%s*(.*)$')
          if v and unquote(v) ~= '' then out[#out + 1] = { tag = tag, value = unquote(v), line = i } end
        end
      end
    end
  end
  return out
end

local function font_file_val(m, is_path)
  local s = meta_str(m)
  if not s then return nil, false end
  if is_path then s = s:gsub('\\', '/') end
  -- Reject control chars, fontspec option delimiters, and TeX metacharacters.
  if s:find('[%c,%[%]{}\\%%#$~^&]') then return nil, true end
  return s, false
end

local function meta_font_files(m)
  if not m or type(m) ~= 'table' then return nil end
  local regular, bad_r = font_file_val(m.regular, false)
  if not regular or bad_r then return nil end
  local path, bad_p = font_file_val(m.path, true)
  local bold, bad_b = font_file_val(m.bold, false)
  local italic, bad_i = font_file_val(m.italic, false)
  local bold_italic, bad_bi = font_file_val(m['bold-italic'], false)
  if bad_p or bad_b or bad_i or bad_bi then return nil end
  return {
    path = path,
    regular = regular,
    bold = bold,
    italic = italic,
    bold_italic = bold_italic,
  }
end

local function read_meta(meta)
  ctx.vernacular = meta_str(meta.vernacular)
  ctx.analysis = meta_str(meta.analysis)
  local wsm = meta['writing-systems']
  if wsm and type(wsm) == 'table' then
    for tag, props in pairs(wsm) do
      -- a list or a scalar in place of the map has numbers for keys
      if type(tag) == 'string' then
        ctx.ws_declared = true
        ctx.ws[tag:lower()] = {
          name = meta_str(props.name),
          font = meta_str(props.font),
          font_files = meta_font_files(props['font-files']),
          keyboard = meta_str(props.keyboard),
          direction = meta_str(props.direction),
        }
      end
    end
  end
  local lines = source_lines()
  if lines then
    for _, k in ipairs(scan_keyboards(lines)) do
      if not valid_keyboard(k.value) then
        report('warning', 'fwmd.ws.bad-keyboard', k.line,
          'keyboard of ' .. k.tag .. ' is not keyman:<id> or system:<layout>: ' .. k.value)
      end
    end
  end
  local v = meta_str(meta.fwmd)
  if v and v ~= '1' then
    report('error', 'fwmd.version.unsupported', 1, 'fwmd: ' .. v .. ' is not supported (expected 1)')
  end
end

---------------------------------------------------------------------------
-- BCP 47 shape, script and direction
---------------------------------------------------------------------------

local function split(s, sep)
  local out = {}
  for part in (s .. sep):gmatch('(.-)' .. sep:gsub('%p', '%%%0')) do out[#out + 1] = part end
  return out
end

local function valid_tag(tag)
  local parts = split(tag, '-')
  local first = parts[1]
  if #parts == 1 and first:lower() ~= 'x' then
    return first:match('^%a%a%a?$') ~= nil
  end
  if first:match('^%a%a%a?$') == nil and first:lower() ~= 'x' then return false end
  for i = 2, #parts do
    if not parts[i]:match('^%w+$') or #parts[i] > 8 then return false end
  end
  return #parts >= 1 and (first:lower() ~= 'x' or #parts >= 2)
end

-- Step 4 of the resolution order: script defaults from a built-in table (spec L1, "Script defaults").
local RTL_SCRIPTS = { Arab = 1, Hebr = 1, Syrc = 1, Thaa = 1, Nkoo = 1, Adlm = 1, Rohg = 1, Mand = 1, Samr = 1 }
-- An SIL font where one exists for the script; otherwise the Noto family (Noto Sans where there is no Noto Serif).
local SCRIPT_FONT = {
  Latn = 'Charis SIL', Cyrl = 'Charis SIL', Grek = 'Gentium Plus',
  Arab = 'Scheherazade New', Hebr = 'Ezra SIL', Ethi = 'Abyssinica SIL', Deva = 'Annapurna SIL',
  Mymr = 'Padauk', Khmr = 'Mondulkiri',
  Taml = 'Noto Serif Tamil', Telu = 'Noto Serif Telugu', Knda = 'Noto Serif Kannada', Mlym = 'Noto Serif Malayalam',
  Beng = 'Noto Serif Bengali', Gujr = 'Noto Serif Gujarati', Guru = 'Noto Serif Gurmukhi', Orya = 'Noto Sans Oriya',
  Sinh = 'Noto Serif Sinhala', Thai = 'Noto Serif Thai', Laoo = 'Noto Serif Lao', Tibt = 'Noto Serif Tibetan',
  Hans = 'Noto Serif CJK SC', Hant = 'Noto Serif CJK TC', Jpan = 'Noto Serif CJK JP', Kore = 'Noto Serif CJK KR',
  Armn = 'Noto Serif Armenian', Geor = 'Noto Serif Georgian',
}
local IPA_FONT = 'Doulos SIL'

-- Step 3: the likely script of the language (in its region) from SIL langtags (generated: fwmd-likely-script.lua, next to this
-- filter), turned into a lookup on first use.
local likely
local function likely_script(lang, region)
  if not likely then
    likely = {}
    local dir = (PANDOC_SCRIPT_FILE or ''):match('^(.*)[/\\][^/\\]*$') or '.'
    for script, langs in pairs(dofile(dir .. '/fwmd-likely-script.lua')) do
      for l in langs:gmatch('%S+') do likely[l] = script end
    end
  end
  lang = lang:lower()
  -- The region is the two letters or three digits directly after the language.
  local r = (region or ''):upper()
  local in_region = (r:match('^%u%u$') or r:match('^%d%d%d$')) and likely[lang .. '-' .. r]
  return in_region or likely[lang]
end

-- Returns script (or nil) and whether the tag has the fonipa variant.
local function script_of(tag)
  local parts = split(tag, '-')
  if parts[1]:lower() == 'x' then return nil, false end -- private use: nothing is known
  local script, ipa = nil, false
  for i = 2, #parts do
    local p = parts[i]
    if p:lower() == 'x' then break end
    if #p == 4 and p:match('^%a+$') and not script then
      script = p:sub(1, 1):upper() .. p:sub(2):lower()
    elseif p:lower() == 'fonipa' then
      ipa = true
    end
  end
  -- a private-use script (Qaaa to Qabx) is no known script, and the language's usual one is not the tag's
  if script and script:match('^Qa[ab][a-x]$') then return nil, ipa end
  if not script then script = likely_script(parts[1], parts[2]) end
  return script, ipa
end

-- The parts of a tag that matching compares, lower-cased; script is the written one, else the likely one, else ''.
-- nil for a private-use tag, which matches only as a whole.
local function tag_parts(tag)
  local p = split(tag:lower(), '-')
  if p[1] == 'x' then return nil end
  local i, script, region = 2, nil, ''
  if p[i] and p[i]:match('^%a%a%a%a$') then script, i = p[i], i + 1 end
  if p[i] and (p[i]:match('^%a%a$') or p[i]:match('^%d%d%d$')) then region, i = p[i], i + 1 end
  script = script or (likely_script(p[1], region) or ''):lower()
  -- qaa to qtz, mis, mul and und name no language: the first subtag after x does (qaa-x-kal).
  local lang = p[1]
  if lang:match('^q[a-t][a-z]$') or lang == 'mis' or lang == 'mul' or lang == 'und' then
    for j = i, #p do
      if p[j] == 'x' then lang = lang .. '-x-' .. (p[j + 1] or ''); break end
    end
  end
  return { lang = lang, script = script, region = region, rest = table.concat(p, '-', i) }
end

-- Which of `ids` (lower-cased tags) a tag uses (spec R-L1-29 to R-L1-31): returns id and reason ('exact',
-- 'implied-script', 'region-ignored'), or nil, nil and the sorted ids of the same language. Twin of
-- matchWritingSystem in ws.ts.
local function match_ws(tag, ids)
  local lower = tag:lower()
  for _, id in ipairs(ids) do if id == lower then return id, 'exact' end end
  local t = tag_parts(tag)
  if not t then return nil, nil, {} end
  local same, fits, plain = {}, {}, {}
  for _, id in ipairs(ids) do
    local p = tag_parts(id)
    if p and p.lang == t.lang then
      same[#same + 1] = id
      if p.script == t.script and p.rest == t.rest then
        if p.region == t.region then return id, 'implied-script' end
        fits[#fits + 1] = id
        if p.region == '' then plain[#plain + 1] = id end
      end
    end
  end
  if #fits == 1 then return fits[1], 'region-ignored' end
  if #plain == 1 then return plain[1], 'region-ignored' end
  table.sort(same)
  return nil, nil, same
end

local function ws_ids()
  local ids = {}
  for id in pairs(ctx.ws) do ids[#ids + 1] = id end
  return ids
end

-- Returns direction (ltr, rtl or nil when unknown), font (or nil), and font_files (or nil) for a tag.
-- Per property: the matching front matter entry first, then the script defaults (step 4).
local function resolve_ws(tag)
  local id = match_ws(tag, ws_ids())
  local fm = id and ctx.ws[id] or {} -- only font, font_files and direction are read, which a region match gives too
  local script, ipa = script_of(tag)
  local dir = fm.direction
  if dir ~= 'ltr' and dir ~= 'rtl' then
    dir = nil
    if script then dir = RTL_SCRIPTS[script] and 'rtl' or 'ltr'
    elseif ipa then dir = 'ltr' end
  end
  local font = fm.font
  if not font then
    if ipa then font = IPA_FONT elseif script then font = SCRIPT_FONT[script] end
  end
  return dir, font, fm.font_files
end

-- A font name may only ever set font-family: drop quotes, backslashes, semicolons, angle brackets, braces, ampersands and control characters.
local function css_font(s)
  return (s:gsub("[%c'\"\\;<>&{}]", ''))
end

local function esc(s)
  return (s:gsub('&', '&amp;'):gsub('<', '&lt;'):gsub('>', '&gt;'):gsub('"', '&quot;'))
end

-- lang/dir/style attribute string for raw HTML
local function html_lang_attrs(tag)
  if not tag then return '' end
  local dir, font = resolve_ws(tag)
  local s = ' lang="' .. esc(tag) .. '"'
  if dir then s = s .. ' dir="' .. dir .. '"' end
  if font then s = s .. ' style="font-family: \'' .. esc(css_font(font)) .. '\'"' end
  return s
end

---------------------------------------------------------------------------
-- Spans and divs
---------------------------------------------------------------------------

local function has_class(el, c)
  for _, k in ipairs(el.classes) do if k == c then return true end end
  return false
end

local function drop_class(el, c)
  local out = {}
  for _, k in ipairs(el.classes) do if k ~= c then out[#out + 1] = k end end
  el.classes = out
end

-- Position of a token of a gloss tier line: bytes [b1, b2) of `raw`, the tier line as Pandoc gives it (container
-- prefix removed), found at the end of the source line. nil when the source is not available.
local function gloss_at(line, raw, b1, b2)
  local lines = source_lines()
  local text = lines and lines[line]
  local m = text and line_map(text)
  if not m or raw == nil or m.composed:sub(#m.composed - #raw + 1) ~= raw then return nil end
  local base = #m.composed - #raw
  local x, y = source_byte(m, base + b1), source_byte(m, base + b2)
  return x and y and at_bytes(line, x, y)
end

-- Position of the opening fence of a code block: the backticks (or tildes) to the end of the line.
local function fence_at(line)
  local lines = source_lines()
  local text = lines and lines[line]
  if not text then return nil end
  local s = text:find('[`~][`~][`~]')
  if not s then return nil end
  return at_bytes(line, s, #(text:gsub('%s+$', '')) + 1)
end

-- Whether `id` names the writing system of the tag: the same tag, or one that differs by the implied script only.
local function same_ws(tag, id)
  if not id then return false end
  local _, reason = match_ws(tag, { id:lower() })
  return reason == 'exact' or reason == 'implied-script'
end

-- fwmd.ws.region-ignored: a tag that borrows the entry of another region. fwmd.ws.undeclared: one with no entry
-- under writing-systems that names neither the vernacular's nor the analysis' writing system.
local function check_declared(tag, line, at)
  local id, reason, near = match_ws(tag, ws_ids())
  if reason == 'region-ignored' then
    report('info', 'fwmd.ws.region-ignored', line,
      'writing system ' .. tag .. ' uses the font, direction and keyboard of ' .. id, at)
  elseif not id and ctx.ws_declared and not same_ws(tag, ctx.vernacular) and not same_ws(tag, ctx.analysis) then
    local missed = near and #near > 0 and ' (not used for it: ' .. table.concat(near, ', ') .. ')' or ''
    report('warning', 'fwmd.ws.undeclared', line, 'writing system ' .. tag .. ' is not in writing-systems' .. missed, at)
  end
end

-- Where the attribute block of a Span is: it ends the span's source range (`[..]{..}`). Returns { block, at }
-- where at(a, b) maps bytes [a, b) of the block's text to a report position. {} when it cannot be found.
local function span_loc(el)
  local r = range_text(el)
  if not r or r.text:sub(r.e - 1, r.e - 1) ~= '}' then return {} end
  local T, block = r.text, nil
  local i = T:find(']{', r.s, true) -- the leftmost `]{` whose block ends the span: a value may hold `]{` or `}`
  while i and i < r.e and not block do
    local b = block_at(T, i + 1)
    if b and b.close == r.e then block = b end
    i = T:find(']{', i + 1, true)
  end
  if not block then return {} end
  return {
    block = block,
    at = function(x, y) local l, bi = r.map(x); return at_bytes(l, bi, bi + (y - x)) end,
  }
end

-- The same for a Div: its attribute block is on its opening line, `::: {attrs}` or `::: word` (a class).
local function div_loc(el)
  local lines = source_lines()
  local l = pos_of(el)
  local text = lines and l and lines[l]
  if not text then return {} end
  local at = function(x, y) return at_bytes(l, x, y) end
  local _, e = text:find(':::+%s*{')
  if e then return { block = block_at(text, e), at = at } end
  local ws, word = text:match(':::+%s*()([^%s{}]+)%s*$')
  if not ws then return {} end
  return { block = { open = ws, close = ws + #word, toks = { { kind = 'class', name = word, s = ws, e = ws + #word } } }, at = at }
end

-- Attributes written on their own line above a block sit on the element (or on a wrapper around it, see
-- has_own_attrs), but their source is above the element's position. Returns a loc like div_loc's whose tokens
-- come from `own` (the block on the element's own line, or nil) and then from the attribute lines above `line`,
-- nearest first. A token's s and e also hold its line.
local LINE = 1 << 24
local function attr_loc(line, own)
  local lines = source_lines()
  if not lines then return {} end
  local found = {}
  local function add(l, b)
    for _, t in ipairs(b.toks) do
      t.s, t.e = l * LINE + t.s, l * LINE + t.e
      if t.vs then t.vs, t.ve = l * LINE + t.vs, l * LINE + t.ve end
    end
    b.open, b.close = l * LINE + b.open, l * LINE + b.close
    found[#found + 1] = b
  end
  if own then add(line, own) end
  local above = false -- an attribute line was found: a blank line ends the lines that count with it
  for l = line - 1, 1, -1 do
    local text = lines[l] or ''
    local i = 1
    while true do -- quote, list and footnote markers
      local e = text:match('^[ \t]*>()', i) or text:match('^[ \t]*[-*+][ \t]+()', i)
        or text:match('^[ \t]*%d+[.)][ \t]+()', i) or text:match('^[ \t]*%[%^[^%]]*%]:[ \t]*()', i)
      if not e then break end
      i = e
    end
    i = text:match('^[ \t]*()', i)
    if i > #text then
      if above then break end
    else
      local blocks = {}
      while i <= #text do
        local b = block_at(text, i)
        if not b then break end
        blocks[#blocks + 1] = b
        i = text:match('^[ \t]*()', b.close)
      end
      if #blocks == 0 or i <= #text then break end
      for _, b in ipairs(blocks) do add(l, b) end
      above = true
    end
  end
  if #found == 0 then return {} end
  -- the block a "duplicate" diagnostic points at: the nearest one that names a role
  local main = found[1]
  local toks = {}
  for _, b in ipairs(found) do
    for _, t in ipairs(b.toks) do
      toks[#toks + 1] = t
      if main == found[1] and t.kind == 'class' and (t.name == 'v' or t.name == 'a') then main = b end
    end
  end
  return {
    block = { open = main.open, close = main.close, toks = toks },
    at = function(x, y) return at_bytes(x // LINE, x % LINE, y % LINE) end,
  }
end

-- A Span around a word, a space or an element that takes no attributes: its attribute block follows it.
local function wrapper_span_loc(el)
  local r = range_text(el)
  local open = r and r.text:find('{', r.s, true)
  if not open then return {} end
  return {
    block = block_at(r.text, open),
    at = function(x, y) local l, bi = r.map(x); return at_bytes(l, bi, bi + (y - x)) end,
  }
end

-- With +sourcepos a wrapper around a line break has an empty data-pos. Its attribute block is on the next line.
local function place_line_breaks(inlines)
  for i = 2, #inlines do
    local el, prev = inlines[i], inlines[i - 1]
    if el.t == 'Span' and el.attributes['data-pos'] == '' and prev.t == 'Span' then
      local file, l = (prev.attributes['data-pos'] or ''):match('^(.*@)%d+:%d+%-(%d+):%d+')
      if l then
        l = tonumber(l) + 1
        el.attributes['data-pos'] = file .. l .. ':1-' .. l .. ':1'
      end
    end
  end
  return inlines
end

-- Pandoc wraps a Div or Span around an element that takes no attributes of its own (and, with +sourcepos,
-- around nearly every element). A wrapper that carries only its position is dropped; any other is kept.
local function has_own_attrs(el)
  if el.identifier ~= '' or #el.classes > 0 then return true end
  for k in pairs(el.attributes) do
    if k ~= 'wrapper' and k ~= 'data-pos' then return true end
  end
  return false
end

-- Resolve .v/.a/lang/dir/font on a Span, Div or gloss CodeBlock. Returns the language tag or nil. loc is
-- span_loc, div_loc, wrapper_span_loc or attr_loc of el.
local function resolve_element(el, line, loc)
  el.attributes['data-pos'] = nil
  local has_v, has_a = has_class(el, 'v'), has_class(el, 'a')
  local tag = el.attributes.lang
  local function tok(pred)
    if not loc.block then return nil end
    for _, t in ipairs(loc.block.toks) do if pred(t) then return loc.at(t.s, t.e) end end
    return nil
  end
  local function cls(name) return tok(function(t) return t.kind == 'class' and t.name == name end) end
  local tag_at
  if (has_v or has_a) and tag then
    report('error', 'fwmd.lang.duplicate', line, '.v/.a and lang= on the same element',
      loc.block and loc.at(loc.block.open, loc.block.close))
    return nil
  elseif has_v and has_a then
    report('error', 'fwmd.lang.duplicate', line, '.v and .a on the same element',
      loc.block and loc.at(loc.block.open, loc.block.close))
    return nil
  elseif has_v then
    if not ctx.vernacular then
      report('error', 'fwmd.lang.no-vernacular', line, '.v used but front matter has no vernacular:', cls('v'))
      return nil
    end
    tag = ctx.vernacular
    tag_at = cls('v')
    drop_class(el, 'v')
  elseif has_a then
    if not ctx.analysis then
      report('error', 'fwmd.lang.no-analysis', line, '.a used but front matter has no analysis:', cls('a'))
      return nil
    end
    tag = ctx.analysis
    tag_at = cls('a')
    drop_class(el, 'a')
  elseif tag and loc.block then
    for _, t in ipairs(loc.block.toks) do
      if t.kind == 'kv' and t.name == 'lang' and composed(t.value) == tag then tag_at = loc.at(t.vs, t.ve) break end
    end
  end
  if not tag then return nil end
  if not valid_tag(tag) then
    report('error', 'fwmd.lang.invalid-tag', line, 'not a BCP 47 tag: ' .. tag, tag_at)
    return nil
  end
  check_declared(tag, line, tag_at)
  el.attributes.lang = tag
  local dir, font = resolve_ws(tag)
  if dir and not el.attributes.dir then el.attributes.dir = dir end
  if font then
    local st = "font-family: '" .. css_font(font) .. "'"
    if el.attributes.style then st = st .. '; ' .. el.attributes.style end
    el.attributes.style = st
  end
  return tag
end

-- babel-known tags that Pandoc's LaTeX writer handles itself
local BABEL = { en = 1, fr = 1, de = 1, es = 1, it = 1, pt = 1, ru = 1, ar = 1, he = 1, fa = 1, el = 1, nl = 1 }

local function is_latex()
  return FORMAT:match('latex') or FORMAT:match('beamer')
end

local uses_gb4e = false
local latex_fonts = {} -- lower-case tag -> font name string, font_files table, or false

local function latex_switch_needed(tag)
  if not tag or not is_latex() then return false end
  local _, font, font_files = resolve_ws(tag)
  local needed = font_files ~= nil or font ~= nil or not BABEL[split(tag, '-')[1]:lower()]
  if needed then
    if font_files then
      latex_fonts[tag:lower()] = font_files
    elseif latex_fonts[tag:lower()] == nil then
      latex_fonts[tag:lower()] = font or false
    end
  end
  return needed
end

local function on_span(el)
  local wrapper = el.attributes.wrapper
  if wrapper then
    if not has_own_attrs(el) then return el.content end
    el.attributes.wrapper = nil -- Pandoc's mark, which its HTML writer would show as data-wrapper
  end
  local line = pos_of(el) or 1
  local tag = resolve_element(el, line, (wrapper and wrapper_span_loc or span_loc)(el))
  if latex_switch_needed(tag) then
    local out = { pandoc.RawInline('latex', '{\\fwmdswitch{' .. tag:lower() .. '}') }
    for _, i in ipairs(el.content) do out[#out + 1] = i end
    out[#out + 1] = pandoc.RawInline('latex', '}')
    return pandoc.Span(out) -- a plain Span keeps the walk going into the content
  end
  return el
end


local function on_div(el)
  -- a wrapper keeps its mark: Pandoc's writers then put its attributes on the block inside
  local wrapper = el.attributes.wrapper
  if wrapper and not has_own_attrs(el) then return el.content end
  local line = pos_of(el) or 1
  local num = el.attributes['fwmd-num']
  el.attributes['fwmd-num'] = nil
  if num then
    local id = el.identifier ~= '' and el.identifier or nil
    if is_latex() then
      uses_gb4e = true
      local out = { pandoc.RawBlock('latex', '\\begin{exe}\\ex' .. (id and ('\\label{' .. id .. '}') or '') .. '\\begin{xlist}') }
      -- an invalid first member is verbatim text, which a list takes only after an item; [] takes no letter
      local first = el.content[1]
      if first and first.t == 'CodeBlock' and first.attributes['fwmd-bad'] then
        out[#out + 1] = pandoc.RawBlock('latex', '\\item[]')
      end
      for _, b in ipairs(el.content) do out[#out + 1] = b end
      out[#out + 1] = pandoc.RawBlock('latex', '\\end{xlist}\\end{exe}')
      return pandoc.Div(out) -- a Div, not a list, so the walk still descends into the children
    end
    local head
    if FORMAT:match('html') or FORMAT:match('epub') then
      head = pandoc.RawBlock('html', '<span class="example-number">(' .. num .. ')</span>')
    else
      head = pandoc.Para({ pandoc.Str('(' .. num .. ')') })
    end
    table.insert(el.content, 1, head)
  end
  local own = not wrapper and div_loc(el).block or nil
  local own_dir = el.attributes.dir
  local tag = resolve_element(el, line, attr_loc(line, own))
  if latex_switch_needed(tag) then
    local out = { pandoc.RawBlock('latex', '\\begingroup\\fwmdswitch{' .. tag:lower() .. '}') }
    for _, b in ipairs(el.content) do out[#out + 1] = b end
    out[#out + 1] = pandoc.RawBlock('latex', '\\endgroup')
    el.content = out -- the Div keeps its id, classes and language for Pandoc's writer
    el.attributes.dir = own_dir -- a resolved dir would add an environment that needs the bidi package
  end
  return el
end

---------------------------------------------------------------------------
-- Gloss fences
---------------------------------------------------------------------------

local FALLBACK = {
  tx = 'vernacular', mb = 'vernacular', lc = 'vernacular',
  ge = 'analysis', ps = 'analysis', wg = 'analysis', wc = 'analysis', wt = 'analysis',
  ft = 'analysis', lt = 'analysis', nt = 'analysis',
}

local KNOWN = {
  tx = true, mb = true, lc = true, ge = true, ps = true, wg = true, wc = true, wt = true,
  ap = true, wa = true, am = true, ms = true, sn = true, wq = true, ft = true, lt = true, nt = true,
}
local SINGLE = {
  tx = true, mb = true, lc = true, ge = true, ps = true, wg = true, wc = true, wt = true,
  ap = true, wa = true, am = true, ms = true, sn = true, wq = true,
}
local NO_LANG = { ap = true, wa = true, am = true, ms = true, sn = true, wq = true }
local HIDDEN = { wa = true, am = true, ms = true, sn = true, wq = true }
local PHRASE = { ft = true, lt = true, nt = true }
local GUID_TIERS = { wa = true, am = true, ms = true, sn = true }
local APPROVAL = { approved = true, unapproved = true, parser = true, none = true, ['*'] = true }
local GUID_PAT = '^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$'

local function flat_tokens(text)
  local out = {}
  for tok in text:gmatch('%S+') do out[#out + 1] = tok end
  return out
end

local function ap_visible(apwords)
  if not apwords then return false end
  for _, v in ipairs(apwords) do
    if v ~= 'approved' and v ~= '*' then return true end
  end
  return false
end

-- tokens -> words -> morphemes. A token joins its neighbour when it ends with
-- "-" or "=" or the neighbour starts with one. Inside a token, "-" and "=" separate morphemes.
local function is_sep(ch) return ch == '-' or ch == '=' end

local function morphs_of_token(tok)
  local out = {}
  local n = #tok
  local i = 1
  while i <= n do
    while i <= n and is_sep(tok:sub(i, i)) do i = i + 1 end
    if i > n then break end
    local s = i
    while i <= n and not is_sep(tok:sub(i, i)) do i = i + 1 end
    local e = i - 1
    local from = s
    if s > 1 and is_sep(tok:sub(s - 1, s - 1)) and s - 1 == 1 then from = 1 end
    local to = e
    if e < n and is_sep(tok:sub(e + 1, e + 1)) then to = e + 1 end
    out[#out + 1] = tok:sub(from, to)
  end
  -- a token of only "-" or "=" is one morpheme: the author wrote something there
  if #out == 0 and n > 0 then out[1] = tok end
  return out
end

local function words_of_line(text)
  local words, cur, prev_join = {}, nil, false
  for tok in text:gmatch('%S+') do
    local starts_join = is_sep(tok:sub(1, 1))
    if cur and not (prev_join or starts_join) then
      words[#words + 1] = cur
      cur = nil
    end
    cur = cur or {}
    for _, m in ipairs(morphs_of_token(tok)) do cur[#cur + 1] = m end
    prev_join = is_sep(tok:sub(-1))
  end
  if cur then words[#words + 1] = cur end
  return words
end

-- Matches JavaScript /\s/ (ECMA-262 WhiteSpace + LineTerminator), including NBSP and Unicode spaces.
local function is_js_space(cp)
  return cp == 0x20 or (cp >= 0x09 and cp <= 0x0D) or cp == 0xA0 or cp == 0x1680
    or (cp >= 0x2000 and cp <= 0x200A) or cp == 0x2028 or cp == 0x2029
    or cp == 0x202F or cp == 0x205F or cp == 0x3000 or cp == 0xFEFF
end

local function valid_judgement(j)
  if j == nil or j == '' then return false end
  for _, cp in utf8.codes(j) do
    if is_js_space(cp) then return false end
  end
  return true
end

-- Parse the fence body. Returns gloss table (or nil when structurally invalid) and records diagnostics.
-- A tier has marker, tag (nil when absent), invalid (the written tag is not BCP 47), text and line.
local function parse_gloss(text, fence_line, judgement)
  local tiers, ok = {}, true
  local seen = {}
  local lineno = fence_line
  for raw in (text .. '\n'):gmatch('(.-)\r?\n') do
    lineno = lineno + 1
    if raw:match('%S') then
      local mk, rest = raw:match('^\\(%a%a)(.*)$')
      local f1, f2 = raw:find('%S+')
      local first_tok = gloss_at(lineno, raw, f1, f2 + 1)
      if not mk then
        report('error', 'fwmd.gloss.bad-line', lineno, 'a gloss line must start with a tier marker such as \\tx-seh', first_tok)
        ok = false
      else
        local tag, body = rest:match('^%-([^%s]*)%s+(.*)$')
        if not tag then
          local b = rest:match('^%s+(.*)$')
          if b then body = b elseif rest == '' then body = '' end
        end
        if body == nil then
          report('error', 'fwmd.gloss.bad-line', lineno, 'malformed tier marker', first_tok)
          ok = false
        elseif not KNOWN[mk] then
          report('error', 'fwmd.gloss.unknown-tier', lineno, 'unknown tier marker \\' .. mk, gloss_at(lineno, raw, 1, 4))
          ok = false
        elseif NO_LANG[mk] and tag then
          -- \sn, \wa, \am, \ms hold GUIDs and \ap holds approval tokens, not language text: no language suffix.
          report('error', 'fwmd.gloss.bad-line', lineno, '\\' .. mk .. ' takes no language suffix', first_tok)
          ok = false
        else
          local invalid = false
          if GUID_TIERS[mk] then
            local pos = 4
            while true do
              local a, b = raw:find('%S+', pos)
              if not a then break end
              local tok = raw:sub(a, b)
              if tok ~= '*' and not tok:match(GUID_PAT) then
                report('error', 'fwmd.gloss.bad-guid', lineno, '\\' .. mk .. ': not a GUID or *: ' .. tok, gloss_at(lineno, raw, a, b + 1))
                ok = false
              end
              pos = b + 1
            end
          elseif mk == 'ap' then
            local pos = 4
            while true do
              local a, b = raw:find('%S+', pos)
              if not a then break end
              local tok = raw:sub(a, b)
              if not APPROVAL[tok] then
                report('error', 'fwmd.gloss.bad-approval', lineno,
                  '\\ap: not approved, unapproved, parser, none or *: ' .. tok, gloss_at(lineno, raw, a, b + 1))
                ok = false
              end
              pos = b + 1
            end
          end
          local marker_at = gloss_at(lineno, raw, 1, tag and (5 + #tag) or 4)
          local tag_at
          if tag then tag_at = gloss_at(lineno, raw, tag == '' and 4 or 5, math.max(5 + #tag, 5)) end
          if tag and not valid_tag(tag) then
            report('error', 'fwmd.lang.invalid-tag', lineno, 'not a BCP 47 tag: ' .. tag, tag_at)
            invalid = true
          elseif tag then
            check_declared(tag, lineno, tag_at)
          elseif not NO_LANG[mk] then
            local def = ctx[FALLBACK[mk]]
            if not def then
              report('error', 'fwmd.gloss.missing-lang', lineno,
                'tier \\' .. mk .. ' has no language suffix and the front matter has no ' .. FALLBACK[mk] .. ':',
                gloss_at(lineno, raw, 1, 4))
            end
          end
          local key = SINGLE[mk] and mk or (mk .. '-' .. ((tag or ctx[FALLBACK[mk]] or ''):lower()))
          if seen[key] then
            report('error', 'fwmd.gloss.duplicate-tier', lineno, 'tier \\' .. mk .. ' appears twice', marker_at)
            ok = false
          end
          seen[key] = true
          local text_start = #raw - #body + 1
          tiers[#tiers + 1] = {
            marker = mk, tag = tag, invalid = invalid, text = body:gsub('%s+$', ''),
            line = lineno, at = marker_at, raw = raw, text_start = text_start,
          }
        end
      end
    end
  end
  if not ok then return nil end
  local by = {}
  for _, t in ipairs(tiers) do if SINGLE[t.marker] then by[t.marker] = t end end
  if not by.tx then
    report('error', 'fwmd.gloss.missing-tx', fence_line, 'a gloss needs a \\tx tier', fence_at(fence_line))
    return nil
  end
  if (by.mb == nil) ~= (by.ge == nil) then
    report('error', 'fwmd.gloss.missing-tier', (by.mb or by.ge).line, '\\mb and \\ge go together', (by.mb or by.ge).at)
    return nil
  end
  local g = { tiers = tiers, txwords = {}, by = by }
  for w in by.tx.text:gmatch('%S+') do g.txwords[#g.txwords + 1] = w end
  if by.ps and not by.mb then
    report('error', 'fwmd.gloss.missing-tier', by.ps.line, '\\ps needs \\mb and \\ge: it aligns to the morphemes', by.ps.at)
    return nil
  end
  if by.sn and not by.mb then
    report('error', 'fwmd.gloss.missing-tier', by.sn.line, '\\sn needs \\mb and \\ge: it aligns to the morphemes', by.sn.at)
    return nil
  end
  for _, mk in ipairs({ 'lc', 'am', 'ms' }) do
    if by[mk] and not by.mb then
      report('error', 'fwmd.gloss.missing-tier', by[mk].line,
        '\\' .. mk .. ' needs \\mb and \\ge: it aligns to the morphemes', by[mk].at)
      return nil
    end
  end
  if by.mb then
    g.mbwords = words_of_line(by.mb.text)
    g.gewords = words_of_line(by.ge.text)
    if by.ps then g.pswords = words_of_line(by.ps.text) end
    if #g.mbwords ~= #g.txwords then
      report('error', 'fwmd.gloss.misaligned', by.mb.line,
        '\\mb has ' .. #g.mbwords .. ' words, \\tx has ' .. #g.txwords, by.mb.at)
      return nil
    end
    if #g.gewords ~= #g.mbwords then
      report('error', 'fwmd.gloss.misaligned', by.ge.line,
        '\\ge has ' .. #g.gewords .. ' words, \\mb has ' .. #g.mbwords, by.ge.at)
      return nil
    end
    for i = 1, #g.mbwords do
      if #g.mbwords[i] ~= #g.gewords[i] then
        report('error', 'fwmd.gloss.misaligned', by.ge.line,
          'word ' .. i .. ': \\ge has ' .. #g.gewords[i] .. ' morphemes, \\mb has ' .. #g.mbwords[i], by.ge.at)
        return nil
      end
    end
    local nmorph = 0
    for _, w in ipairs(g.mbwords) do nmorph = nmorph + #w end
    if by.sn then
      g.snmorphs = flat_tokens(by.sn.text)
      if #g.snmorphs ~= nmorph then
        report('error', 'fwmd.gloss.misaligned', by.sn.line,
          '\\sn has ' .. #g.snmorphs .. ' senses, \\mb has ' .. nmorph .. ' morphemes', by.sn.at)
        return nil
      end
    end
    if g.pswords then
      if #g.pswords ~= #g.mbwords then
        report('error', 'fwmd.gloss.misaligned', by.ps.line,
          '\\ps has ' .. #g.pswords .. ' words, \\mb has ' .. #g.mbwords, by.ps.at)
        return nil
      end
      for i = 1, #g.mbwords do
        if #g.mbwords[i] ~= #g.pswords[i] then
          report('error', 'fwmd.gloss.misaligned', by.ps.line,
            'word ' .. i .. ': \\ps has ' .. #g.pswords[i] .. ' morphemes, \\mb has ' .. #g.mbwords[i], by.ps.at)
          return nil
        end
      end
    end
    for _, spec in ipairs({
      { 'lc', 'lcmorphs', 'entries' },
      { 'am', 'ammorphs', 'allomorphs' },
      { 'ms', 'msmorphs', 'MSAs' },
    }) do
      local mk, field, noun = spec[1], spec[2], spec[3]
      if by[mk] then
        local toks = flat_tokens(by[mk].text)
        g[field] = toks
        if #toks ~= nmorph then
          report('error', 'fwmd.gloss.misaligned', by[mk].line,
            '\\' .. mk .. ' has ' .. #toks .. ' ' .. noun .. ', \\mb has ' .. nmorph .. ' morphemes', by[mk].at)
          return nil
        end
      end
    end
  end
  if by.wq and not by.wt then
    report('error', 'fwmd.gloss.missing-tier', by.wq.line, '\\wq needs \\wt: it annotates the word translations', by.wq.at)
    return nil
  end
  for _, spec in ipairs({
    { 'wg', 'wgwords', 'words' },
    { 'wc', 'wcwords', 'words' },
    { 'wt', 'wtwords', 'words' },
    { 'ap', 'apwords', 'words' },
    { 'wa', 'wawords', 'analyses' },
    { 'wq', 'wqwords', 'metadata' },
  }) do
    local mk, field, noun = spec[1], spec[2], spec[3]
    if by[mk] then
      local toks = flat_tokens(by[mk].text)
      g[field] = toks
      if #toks ~= #g.txwords then
        report('error', 'fwmd.gloss.misaligned', by[mk].line,
          '\\' .. mk .. ' has ' .. #toks .. ' ' .. noun .. ', \\tx has ' .. #g.txwords, by[mk].at)
        return nil
      end
    end
  end
  if valid_judgement(judgement) and #g.txwords > 0 and g.txwords[1]:match('^[*?#]') then
    local w1 = g.txwords[1]
    report('warning', 'fwmd.gloss.duplicate-judgement', by.tx.line,
      'gloss has judgement="' .. judgement .. '" and \\tx starts with "' .. w1:sub(1, 1) .. '"',
      gloss_at(by.tx.line, by.tx.raw, by.tx.text_start, by.tx.text_start + #w1))
  end
  return g
end


-- The tag a tier is rendered in: its own, else the default for its type; none when the tag is invalid or non-language.
local function tier_tag(t)
  if t.invalid then return nil end
  local kind = FALLBACK[t.marker]
  return t.tag or (kind and ctx[kind] or nil)
end

-- The attributes of a gloss fence, or of a line above it, other than id: its classes besides gloss, lang, dir
-- and style as they are, and extension attributes (anything but those and our own marks) as data-*.
local HTML_ATTRS = { lang = true, dir = true, style = true }
local function ext_attrs(el, class, skip_judgement)
  local classes = { class }
  for _, c in ipairs(el.classes) do if c ~= 'gloss' then classes[#classes + 1] = c end end
  local keys = {}
  for k in pairs(el.attributes) do
    if not k:match('^fwmd%-') and k ~= 'data-pos' and not (skip_judgement and k == 'judgement') then keys[#keys + 1] = k end
  end
  table.sort(keys)
  local s = ' class="' .. esc(table.concat(classes, ' ')) .. '"'
  for _, k in ipairs(keys) do
    local name = (HTML_ATTRS[k] or k:match('^data%-') or k:match('^aria%-')) and k or ('data-' .. k)
    s = s .. ' ' .. name .. '="' .. esc(el.attributes[k]) .. '"'
  end
  return s
end

-- kind is 'top' (a numbered example) or 'member' (a lettered member of an .example group).
local function gloss_html(g, id, label, kind, ext, judgement)
  local out = {}
  out[#out + 1] = '<div' .. (id and (' id="' .. esc(id) .. '"') or '') .. ext .. '>'
  if kind == 'member' then
    out[#out + 1] = '<span class="example-letter">' .. label .. '.</span>'
  else
    out[#out + 1] = '<span class="example-number">(' .. label .. ')</span>'
  end
  if judgement then
    out[#out + 1] = '<div class="gloss" data-judgement="' .. esc(judgement) .. '">'
    out[#out + 1] = '<span class="gloss-judgement">' .. esc(judgement) .. '</span>'
  else
    out[#out + 1] = '<div class="gloss">'
  end
  local in_table = false
  for _, t in ipairs(g.tiers) do
   if not HIDDEN[t.marker] and (t.marker ~= 'ap' or ap_visible(g.apwords)) then
    local a = html_lang_attrs(tier_tag(t))
    if PHRASE[t.marker] then
      if in_table then
        out[#out + 1] = '</table>'
        in_table = false
      end
      out[#out + 1] = '<p class="' .. t.marker .. '"' .. a .. '>' .. esc(t.text) .. '</p>'
    else
      if not in_table then
        out[#out + 1] = '<table class="gloss">'
        in_table = true
      end
      local row = '<tr class="' .. t.marker .. '">'
      if t.marker == 'tx' then
        local words = g.txwords
        for i, w in ipairs(words) do
          local span = g.mbwords and math.max(#g.mbwords[i], 1) or 1
          local wa = (g.wawords and g.wawords[i] ~= '*') and (' data-analysis="' .. esc(g.wawords[i]) .. '"') or ''
          row = row .. '<td' .. (span > 1 and (' colspan="' .. span .. '"') or '') .. wa .. a .. '>' .. esc(w) .. '</td>'
        end
      elseif t.marker == 'mb' then
        local mi = 1
        for wi, w in ipairs(g.mbwords) do
          for _, m in ipairs(w) do
            local blank = g.apwords and g.apwords[wi] == '*' and m == '*'
            local ids = ''
            if g.ammorphs and g.ammorphs[mi] ~= '*' then ids = ids .. ' data-allomorph="' .. esc(g.ammorphs[mi]) .. '"' end
            if g.msmorphs and g.msmorphs[mi] ~= '*' then ids = ids .. ' data-msa="' .. esc(g.msmorphs[mi]) .. '"' end
            if g.snmorphs and g.snmorphs[mi] ~= '*' then ids = ids .. ' data-sense="' .. esc(g.snmorphs[mi]) .. '"' end
            row = row .. '<td' .. ids .. a .. '>' .. (blank and '' or esc(m)) .. '</td>'
            mi = mi + 1
          end
        end
      elseif t.marker == 'lc' then
        local mi = 1
        for wi, w in ipairs(g.mbwords) do
          for _ = 1, #w do
            local v = g.lcmorphs[mi]
            local blank = g.apwords and g.apwords[wi] == '*' and v == '*'
            row = row .. '<td' .. a .. '>' .. (blank and '' or esc(v)) .. '</td>'
            mi = mi + 1
          end
        end
      elseif t.marker == 'ge' or t.marker == 'ps' then
        for wi, w in ipairs(t.marker == 'ge' and g.gewords or g.pswords) do
          for _, m in ipairs(w) do
            local blank = g.apwords and g.apwords[wi] == '*' and m == '*'
            row = row .. '<td' .. a .. '>' .. (blank and '' or esc(m)) .. '</td>'
          end
        end
      elseif t.marker == 'wg' or t.marker == 'wc' or t.marker == 'wt' then
        local words = t.marker == 'wg' and g.wgwords or (t.marker == 'wc' and g.wcwords or g.wtwords)
        for wi, v in ipairs(words) do
          local span = g.mbwords and math.max(#g.mbwords[wi], 1) or 1
          local blank = g.apwords and g.apwords[wi] == '*' and v == '*'
          local wq = (t.marker == 'wt' and g.wqwords and g.wqwords[wi] ~= '*')
            and (' data-wt-meta="' .. esc(g.wqwords[wi]) .. '"') or ''
          row = row .. '<td' .. (span > 1 and (' colspan="' .. span .. '"') or '') .. wq .. a .. '>' .. (blank and '' or esc(v)) .. '</td>'
        end
      elseif t.marker == 'ap' then
        for wi, v in ipairs(g.apwords) do
          local span = g.mbwords and math.max(#g.mbwords[wi], 1) or 1
          row = row .. '<td' .. (span > 1 and (' colspan="' .. span .. '"') or '') .. '>' ..
            ((v == 'approved' or v == '*') and '' or esc(v)) .. '</td>'
        end
      end
      out[#out + 1] = row .. '</tr>'
    end
   end
  end
  if in_table then out[#out + 1] = '</table>' end
  out[#out + 1] = '</div></div>'
  return table.concat(out, '\n')
end

local function latex_lang(tag, s)
  if tag and latex_switch_needed(tag) then return '{\\fwmdswitch{' .. tag:lower() .. '}' .. s .. '}' end
  return s
end

local LATEX_ESC = {
  ['\\'] = '\\textbackslash{}',
  ['{'] = '\\{',
  ['}'] = '\\}',
  ['$'] = '\\$',
  ['&'] = '\\&',
  ['#'] = '\\#',
  ['%'] = '\\%',
  ['_'] = '\\_',
  ['~'] = '\\textasciitilde{}',
  ['^'] = '\\textasciicircum{}',
  ['['] = '{[}',
  [']'] = '{]}',
  [' '] = '\\ ',
  ['\t'] = '\\ \\ \\ \\ ',
}

local function latex_esc(s)
  return (s:gsub('[\\{}$&#%%_~^%[%]\t ]', LATEX_ESC))
end

local function invalid_gloss_latex(text, id, fallback_tag)
  local lab = id and ('\\phantomsection\\label{' .. id .. '}\n') or ''
  local out = {}
  for raw in (text .. '\n'):gmatch('(.-)\r?\n') do
    local line
    if raw:match('^%s*$') then
      line = '\\mbox{}'
    else
      local mk, tag, ws, body = raw:match('^\\(%a%a)%-([^%s]+)([ \t]+)(.*)$')
      if mk then
        if NO_LANG[mk] then
          line = latex_esc(raw)
        else
          local ltag = valid_tag(tag) and tag or (FALLBACK[mk] and ctx[FALLBACK[mk]] or fallback_tag)
          line = latex_esc('\\' .. mk .. '-' .. tag .. ws) .. (body ~= '' and latex_lang(ltag, latex_esc(body)) or '')
        end
      else
        local mk2, ws2, body2 = raw:match('^\\(%a%a)([ \t]+)(.*)$')
        if mk2 then
          if NO_LANG[mk2] then
            line = latex_esc(raw)
          else
            local ltag = (FALLBACK[mk2] and ctx[FALLBACK[mk2]]) or fallback_tag
            line = latex_esc('\\' .. mk2 .. ws2) .. (body2 ~= '' and latex_lang(ltag, latex_esc(body2)) or '')
          end
        else
          local bare = raw:match('^\\(%a%a)$') or raw:match('^\\(%a%a)%-')
          line = (bare and NO_LANG[bare]) and latex_esc(raw) or latex_lang(fallback_tag, latex_esc(raw))
        end
      end
      if line:sub(1, 1) == '*' then line = '{*}' .. line:sub(2) end
    end
    out[#out + 1] = line
  end
  return lab .. '\\begin{flushleft}\\ttfamily\n' .. table.concat(out, '\\\\\n') .. '\n\\end{flushleft}'
end

local function break_run(run, ch)
  if #run <= 1 then return run end
  return ch .. string.rep('{}' .. ch, #run - 1)
end

-- Escape LaTeX specials and break TeX ligatures (--, ---, ``, '', <<, >>, ?`, !`) in inline code spans.
local function latex_esc_code(s)
  local e = latex_esc(s)
  e = e:gsub('%-%-+', function(r) return break_run(r, '-') end)
  e = e:gsub('``+', function(r) return break_run(r, '`') end)
  e = e:gsub("''+", function(r) return break_run(r, "'") end)
  e = e:gsub('<<+', function(r) return break_run(r, '<') end)
  e = e:gsub('>>+', function(r) return break_run(r, '>') end)
  e = e:gsub('%?`', '?{}`')
  e = e:gsub('!`', '!{}`')
  return e
end

local function on_code(el)
  if not is_latex() then return nil end
  local has_v, has_a = has_class(el, 'v'), has_class(el, 'a')
  local tag = el.attributes.lang
  if not has_v and not has_a and not tag then return nil end
  if ((has_v or has_a) and tag) or (has_v and has_a) then return nil end
  if has_v then
    tag = ctx.vernacular
  elseif has_a then
    tag = ctx.analysis
  end
  if not tag or not valid_tag(tag) then return nil end
  local _, font, font_files = resolve_ws(tag)
  if (font or font_files) and latex_switch_needed(tag) then
    return pandoc.RawInline('latex', '{\\fwmdswitch{' .. tag:lower() .. '}' .. latex_esc_code(el.text) .. '}')
  end
  return nil
end

local function gloss_latex(g, id, kind, judgement)
  local lab = id and ('\\label{' .. id .. '}') or ''
  local o = {}
  if kind ~= 'member' then o[#o + 1] = '\\begin{exe}' end
  if judgement then
    o[#o + 1] = '\\ex[' .. latex_esc(judgement) .. ']{' .. lab
  else
    o[#o + 1] = '\\ex' .. lab
  end
  local function join(words, tag)
    local t = {}
    for _, w in ipairs(words) do for _, m in ipairs(w) do t[#t + 1] = latex_lang(tag, m) end end
    return table.concat(t, ' ')
  end
  local has_mb = g.by.mb ~= nil
  local has_ps = g.by.ps ~= nil
  local gll_done = false
  local has_prev = false
  local ended_break = false
  local prev_nonempty = false
  local function emit_line(text, no_break_before, nonempty)
    if has_prev and not ended_break and not no_break_before and prev_nonempty then
      o[#o] = o[#o] .. '\\\\'
    end
    o[#o + 1] = text
    has_prev = true
    ended_break = false
    prev_nonempty = nonempty
  end
  local function emit_tier(t)
    local tag = tier_tag(t)
    if t.marker == 'tx' or t.marker == 'lc' or t.marker == 'wg' or t.marker == 'wc' or t.marker == 'wt' or t.marker == 'ap' or t.marker == 'lt' then
      emit_line(latex_lang(tag, t.text), false, t.text ~= '')
    elseif t.marker == 'ft' then
      if gll_done then
        emit_line('\\trans ' .. latex_lang(tag, t.text), true, t.text ~= '')
      else
        emit_line(latex_lang(tag, t.text), false, t.text ~= '')
      end
    else
      emit_line('\\textit{' .. latex_lang(tag, t.text) .. '}', false, t.text ~= '')
    end
  end
  for _, t in ipairs(g.tiers) do
    local tag = tier_tag(t)
    if HIDDEN[t.marker] or (t.marker == 'ap' and not ap_visible(g.apwords)) then
      -- not shown
    elseif has_mb and (t.marker == 'ge' or t.marker == 'ps') then
      -- emitted immediately after \mb inside \gll/\glll
    elseif t.marker == 'mb' then
      emit_line((has_ps and '\\glll ' or '\\gll ') .. join(g.mbwords, tag) .. '\\\\', true, true)
      o[#o + 1] = join(g.gewords, tier_tag(g.by.ge)) .. '\\\\'
      if has_ps then
        o[#o + 1] = join(g.pswords, tier_tag(g.by.ps)) .. '\\\\'
      end
      gll_done = true
      ended_break = true
      prev_nonempty = true
    else
      emit_tier(t)
    end
  end
  if judgement then o[#o + 1] = '}' end
  if kind ~= 'member' then o[#o + 1] = '\\end{exe}' end
  return table.concat(o, '\n')
end

local gloss_numbers = {} -- id -> label ("2" for an example, "2b" for a member)
local gloss_counter = 0
local seen_ids = {}

local function letter(i) -- 1 -> a, 26 -> z, 27 -> aa
  local s = ''
  while i > 0 do
    local r = (i - 1) % 26
    s = string.char(97 + r) .. s
    i = (i - r - 1) // 26
  end
  return s
end

-- The `#id` of an attribute block on the opening line of a div or gloss fence.
local function id_at(line, id)
  local lines = source_lines()
  local text = lines and lines[line]
  if not text then return nil end
  local i = text:find('{', 1, true)
  while i do
    local b = block_at(text, i)
    if b then
      for _, t in ipairs(b.toks) do
        if t.kind == 'id' and composed(t.name) == id then return at_bytes(line, t.s, t.e) end
      end
    end
    i = text:find('{', i + 1, true)
  end
  return nil
end

local function register_id(id, label, line)
  if id == '' then return end
  if seen_ids[id] then
    report('error', 'fwmd.gloss.duplicate-id', line, 'duplicate id ' .. id, id_at(line, id))
  end
  seen_ids[id] = true
  if label then gloss_numbers[id] = label end
end

-- Pass 1 (numbering). Parses every gloss once, reports its problems, and marks each block:
-- fwmd-label on a valid gloss (the number it takes), fwmd-bad on an invalid one (no number),
-- fwmd-member on a member of an .example group, fwmd-num on a group that has a number.
local function number_div(d)
  if not has_class(d, 'example') then return nil end
  local line = pos_of(d) or 1
  local members = {}
  for i, b in ipairs(d.content) do
    if b.t == 'CodeBlock' and has_class(b, 'gloss') then
      members[#members + 1] = { idx = i, g = parse_gloss(b.text, pos_of(b) or 1, b.attributes.judgement) }
    end
  end
  if #members == 0 then
    report('error', 'fwmd.example.empty', line, 'an .example group has no gloss block')
    return nil
  end
  local nvalid = 0
  for _, m in ipairs(members) do if m.g then nvalid = nvalid + 1 end end
  local num
  if nvalid > 0 then
    gloss_counter = gloss_counter + 1
    num = gloss_counter
    d.attributes['fwmd-num'] = tostring(num)
  end
  register_id(d.identifier, num and tostring(num) or nil, line)
  local k = 0
  for _, m in ipairs(members) do
    local b = d.content[m.idx]
    b.attributes['fwmd-member'] = '1'
    if m.g then
      k = k + 1
      b.attributes['fwmd-letter'] = letter(k)
      b.attributes['fwmd-label'] = tostring(num) .. letter(k)
      register_id(b.identifier, b.attributes['fwmd-label'], pos_of(b) or 1)
    else
      b.attributes['fwmd-bad'] = '1'
      register_id(b.identifier, nil, pos_of(b) or 1)
    end
    d.content[m.idx] = b
  end
  return d
end

local function number_codeblock(cb)
  if not has_class(cb, 'gloss') or cb.attributes['fwmd-member'] then return nil end
  local line = pos_of(cb) or 1
  local g = parse_gloss(cb.text, line, cb.attributes.judgement)
  if g then
    gloss_counter = gloss_counter + 1
    cb.attributes['fwmd-label'] = tostring(gloss_counter)
    register_id(cb.identifier, tostring(gloss_counter), line)
  else
    cb.attributes['fwmd-bad'] = '1'
    register_id(cb.identifier, nil, line)
  end
  return cb
end

-- Pandoc's HTML slide writers, whose names do not say html
local HTML_SLIDES = { revealjs = true, slidy = true, slideous = true, dzslides = true, s5 = true }

local function check_gloss_judgement(el, line, loc)
  local j = el.attributes.judgement
  if j == nil or valid_judgement(j) then return end
  local at
  if loc.block then
    for _, t in ipairs(loc.block.toks) do
      if t.kind == 'kv' and t.name == 'judgement' and composed(t.value:gsub('\t', ' ')) == j then
        at = j == '' and loc.at(t.vs - 1, t.ve + 1) or loc.at(t.vs, t.ve)
        break
      end
    end
  end
  local msg = j == '' and 'judgement must not be empty' or ('judgement must not contain whitespace: ' .. j)
  report('error', 'fwmd.gloss.bad-judgement', line, msg, at)
end

-- Pass 2 (rendering) of a gloss block marked by pass 1.
local function on_codeblock(el)
  if not has_class(el, 'gloss') then el.attributes['data-pos'] = nil; return nil end
  local line = pos_of(el) or 1
  local lines = source_lines()
  local fence = lines and lines[line]
  local brace = fence and fence:find('{', 1, true)
  local loc = attr_loc(line, brace and block_at(fence, brace))
  local fence_tag = resolve_element(el, line, loc)
  check_gloss_judgement(el, line, loc)
  local raw_j = el.attributes.judgement
  local judgement = valid_judgement(raw_j) and raw_j or nil
  local label = el.attributes['fwmd-label']
  local member = el.attributes['fwmd-member'] ~= nil
  local letter_ = el.attributes['fwmd-letter']
  quiet = true -- pass 1 reported the problems inside the gloss
  local g = label and parse_gloss(el.text, 1) or nil
  quiet = false
  local ext = ext_attrs(el, not g and 'gloss-invalid' or member and 'example-member' or 'example', g ~= nil or judgement == nil)
  local html = FORMAT:match('html') or FORMAT:match('epub')
  if not g then
    if is_latex() then
      local id = el.identifier ~= '' and el.identifier or nil
      return pandoc.RawBlock('latex', invalid_gloss_latex(el.text, id, fence_tag or ctx.vernacular))
    end
    -- only HTML, slides included, keeps raw HTML. Elsewhere a code block
    if not (html or HTML_SLIDES[FORMAT]) then
      local block = pandoc.CodeBlock(el.text, pandoc.Attr(el.identifier))
      -- these two writers give a code block no id, so a Div carries it
      if el.identifier ~= '' and (FORMAT == 'gfm' or FORMAT == 'commonmark') then
        return pandoc.Div({ block }, pandoc.Attr(el.identifier))
      end
      return block
    end
    return pandoc.RawBlock('html', '<pre' ..
      (el.identifier ~= '' and (' id="' .. esc(el.identifier) .. '"') or '') .. ext .. '><code>' ..
      esc(el.text) .. '</code></pre>')
  end
  local id = el.identifier ~= '' and el.identifier or nil
  local kind = member and 'member' or 'top'
  if is_latex() then
    uses_gb4e = true
    return pandoc.RawBlock('latex', gloss_latex(g, id, kind, judgement))
  elseif html then
    return pandoc.RawBlock('html', gloss_html(g, id, member and letter_ or label, kind, ext, judgement))
  else
    local lines = {}
    for _, t in ipairs(g.tiers) do
      if not HIDDEN[t.marker] and (t.marker ~= 'ap' or ap_visible(g.apwords)) then
        local txt = (#lines == 0 and judgement) and (judgement .. t.text) or t.text
        lines[#lines + 1] = { pandoc.Str(txt) }
      end
    end
    local classes, attributes = { member and 'example-member' or 'example' }, {}
    for _, c in ipairs(el.classes) do if c ~= 'gloss' then classes[#classes + 1] = c end end
    for k, v in pairs(el.attributes) do
      if not k:match('^fwmd%-') and not (k == 'judgement' and judgement == nil) then attributes[k] = v end
    end
    return pandoc.Div({ pandoc.Para({ pandoc.Str('(' .. label .. ')') }), pandoc.LineBlock(lines) },
      pandoc.Attr(id or '', classes, attributes))
  end
end

-- Where a Link's destination and attribute block are in the source. { dest = {s, e} (indices of text), text,
-- at(x, y), block, block_at(x, y) }; {} without a source file.
local function link_loc(el)
  local r = range_text(el)
  if not r then return {} end
  local T = r.text
  local R = T:sub(r.s, r.e - 1)
  local ds, de
  if R:sub(1, 1) == '<' then
    ds, de = r.s + 1, r.e - 1
  else
    local last, i = nil, R:find(']%(')
    while i do last = i; i = R:find(']%(', i + 1) end
    if last and R:sub(-1) == ')' then
      ds, de = r.s + last + 1, r.e - 1
      while ds < de and T:sub(ds, ds):match('%s') do ds = ds + 1 end
      if T:sub(ds, ds) == '<' then
        local g = T:find('>', ds, true)
        if g and g < de then ds, de = ds + 1, g end
      else
        local w = T:find('%s', ds)
        if w and w < de then de = w end
      end
    end
  end
  return {
    text = T, ds = ds, de = de,
    at = function(x, y) local l, bi = r.map(x); return at_bytes(l, bi, bi + (y - x)) end,
    block = block_at(r.lines[r.l2], r.e_line_byte),
    block_at = function(x, y) return at_bytes(r.l2, x, y) end,
  }
end

local function on_link(el, line, loc)
  el.attributes['data-pos'] = nil
  local id = el.target:match('^#(.+)$')
  if not id then return nil end
  local n = gloss_numbers[id]
  if n then
    if is_latex() then return pandoc.RawInline('latex', '(\\ref{' .. id .. '})') end
    el.content = { pandoc.Str('(' .. n .. ')') }
    return el
  end
  local text = stringify(el.content)
  if text:match('^%(%d+%l*%)$') then
    local at
    if loc.ds and loc.text:sub(loc.ds, loc.ds) == '#' then at = loc.at(loc.ds, loc.de) end
    report('error', 'fwmd.ref.unknown', line, 'no gloss example has id ' .. id, at)
  end
  return nil
end

-- L3: checked only for shape
local function on_link_l3(el, loc, is_image)
  local g = el.attributes.guid
  if g and not g:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$') then
    local at
    if loc.block then
      for _, t in ipairs(loc.block.toks) do
        if t.kind == 'kv' and t.name == 'guid' and composed(t.value) == g then at = loc.block_at(t.vs, t.ve) break end
      end
    end
    report('error', 'fwmd.link.bad-guid', pos_of(el) or 1, 'guid= is not a GUID: ' .. g, at)
  end
  if is_image then return end
  local oid = el.target:match('^/objects/(.*)$')
  if oid and not oid:match('^%x%x%x%x%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%-%x%x%x%x%x%x%x%x%x%x%x%x$') then
    local at
    if loc.ds then
      local j = loc.text:sub(loc.ds, loc.de - 1):find('/objects/', 1, true)
      if j then at = loc.at(loc.ds + j - 1 + 9, loc.de) end
    end
    report('error', 'fwmd.link.bad-guid', pos_of(el) or 1, '/objects/ path is not a GUID: ' .. oid, at)
  end
end

---------------------------------------------------------------------------
-- Attribute values (R-L0-1): bare, or in double quotes. fwmd.attr.bad-value is found in what Pandoc parsed:
-- in the attributes of its elements, and in the text where it left a block as text.
---------------------------------------------------------------------------

local refusals = {} -- reported in order of line and column; a line above a list item is on each of its blocks (R-L1-20)
local function bad_value(line, why, at)
  local d = { line = line, why = why, at = at, col = at and at.col or -1 }
  local key = table.concat({ source_path or '', d.line, d.col, why }, ':')
  if not refusals[key] then
    refusals[key] = d
    refusals[#refusals + 1] = d
  end
end

-- Points source_lines at the file an element is from; returns the element's line.
local function at_source(el)
  source_path = (el.attributes and el.attributes['data-pos'] or ''):match('^(.-)@%d')
  return pos_of(el) or 1
end

local function has_control(v)
  return v:find('[%z\1-\31\127]') ~= nil or v:find('\194[\128-\159]') ~= nil
end

-- Why a value in quotes, or one with no source to look at, is refused whatever was written.
local function refused_value(v)
  if v == '' then return 'a quoted value is not empty' end
  if has_control(v) then return 'a quoted value is on one line, with no tab or control character' end
  if v:find('\\', 1, true) then return 'a quoted value has no escapes and no backslash' end
  if v:find('"', 1, true) then return 'a quoted value holds no "' end
end

-- Where the attributes of an element are written, as a list of { block, at }: the fence, div or attribute lines
-- of a block; else every block in the element's source range and those that follow it.
local function value_locs(el, line)
  local lines = source_lines()
  if not lines then return {} end
  if el.t == 'Div' or el.t == 'Table' then
    return { attr_loc(line, el.t == 'Div' and not el.attributes.wrapper and div_loc(el).block or nil) }
  end
  if el.t == 'CodeBlock' then
    local brace = (lines[line] or ''):find('{', 1, true)
    return { attr_loc(line, brace and block_at(lines[line], brace)) }
  end
  local out = el.t == 'Header' and { attr_loc(line) } or {}
  local r = range_text(el)
  if not r then return out end
  local function at(x, y) local l, bi = r.map(x); return at_bytes(l, bi, bi + y - x) end
  local i, close = r.text:find('{', r.s, true), nil
  while i and (i <= r.e or i == close) do
    local b = block_at(r.text, i)
    if b then out[#out + 1] = { block = b, at = at } end
    close = b and b.close
    i = r.text:find('{', close or i + 1, true)
  end
  return out
end

local function check_element(el)
  local locs, line
  for name, v in pairs(el.attributes) do
    if name ~= 'data-pos' and name ~= 'wrapper' and not v:find('^[%w%-_.:#/]+$') then
      line = line or at_source(el)
      locs = locs or value_locs(el, line)
      local found, written, control = nil, false, false
      for _, loc in ipairs(locs) do
        for _, t in ipairs(loc.block and loc.block.toks or {}) do
          if t.kind == 'kv' and t.name == name then
            local raw = t.value
            if raw:find('\\|', 1, true) and not v:find('\\', 1, true) then raw = raw:gsub('\\|', '|') end
            -- a bare value is never reported, character references and all; a quoted one is written as Pandoc read it
            if (not t.quoted and (composed(t.value) == v or t.value:find('&', 1, true))) or (t.quoted and not refused_value(v) and not has_control(raw)
                and composed(raw) == v) then
              written = true
            end
            control = control or (t.quoted and has_control(raw))
            found = { t = t, loc = loc }
          end
        end
      end
      local why = not written and (refused_value(control and '\t' or v)
        or found and 'a quoted value holds no character reference, escape or line break')
      if has_class(el, 'gloss') and v:find('`', 1, true) then why = 'a value on a gloss fence holds no backtick' end
      if why then
        local t, at = found and found.t, nil
        if t and t.quoted then at = found.loc.at(t.vs - 1, t.ve + 1) end
        bad_value(at and at.line or line, why, at)
      end
    end
  end
end

-- A `{...}` that Pandoc left as text, at w[1]: the refused value in it as (from, to, why), when the block is
-- otherwise well formed. nil when there is none or the case is unclear.
local function literal_block(w)
  local i, from, to, why = 2
  while true do
    i = w:match('^%s*()', i)
    if w:sub(i, i) == '}' then return from, to, why, i end
    local e = w:match('^[#.][^%s{}"\'=]+()', i)
    if not e then
      local v = w:match('^[^%s={}"\'#.]+=()', i)
      if not v then return end
      if w:sub(v, v) == "'" then
        e = w:match("^'[^'}\n]*'()", v)
        from, to, why = v, e, 'single quotes do not quote a value'
      elseif w:sub(v, v) == '"' then
        e = w:match('^"[^"\n]*"()', v)
        if not (e and w:find('^[%s}]', e)) then
          e = w:match('^"[^}\n]*"()%s*}', v) -- `"a"b"` holds a quote; `"a"k="b"` is only malformed
          if not e then return end
          local inner = w:sub(v + 1, e - 2)
          if not inner:find('"', 1, true) or inner:find('"[^%s"=]*=') then return end
          from, to, why = v, e, 'a quoted value holds no "'
        end
      else
        e = w:match('^[^%s{}"\'=<>`]+()', v)
      end
    end
    if not e or not w:find('^[%s}]', e) then return end
    i = e
  end
end

-- The text of a paragraph, plain block or heading, with where each piece is written. "\1" stands for the end of
-- an element (a span, link, picture, code span or emphasis), "\2" for anything else that is not text.
local function flatten(inlines, out, pos)
  local function add(s)
    out.parts[#out.parts + 1] = s
    out.pieces[#out.pieces + 1] = { from = out.length + 1, text = s, pos = pos }
    out.length = out.length + #s
  end
  for _, el in ipairs(inlines) do
    if el.t == 'Str' then add(el.text)
    elseif el.t == 'Space' then add(' ')
    elseif el.t == 'SoftBreak' or el.t == 'LineBreak' then add('\n')
    elseif el.t == 'Code' or el.t == 'Link' or el.t == 'Image' then add('\1')
    elseif el.t == 'Span' and not has_own_attrs(el) then flatten(el.content, out, el.attributes['data-pos'])
    elseif el.t == 'Span' or el.t == 'Emph' or el.t == 'Strong' or el.t == 'Strikeout' or el.t == 'Superscript'
        or el.t == 'Subscript' then
      add('\2'); flatten(el.content, out, pos); add('\1')
    else add('\2') end
  end
end

-- Where byte p of the flattened text is written: line, and byte in it when the source has the same text there.
local function written_at(out, p)
  local lo, hi = 1, #out.pieces
  while lo < hi do
    local mid = (lo + hi + 1) // 2
    if out.pieces[mid].from <= p then lo = mid else hi = mid - 1 end
  end
  local piece = out.pieces[lo]
  local path, l, c = (piece.pos or ''):match('^(.-)@(%d+):(%d+)')
  if not l then return end
  source_path, l = path, tonumber(l)
  local text = (source_lines() or {})[l]
  local m = text and line_map(text)
  local b = m and text_map(m.composed).cols[tonumber(c)]
  if b and m.composed:sub(b, b + #piece.text - 1) == piece.text then
    return l, source_byte(m, b + p - piece.from), text
  end
  return l
end

local function check_text(block)
  local plain = stringify(block) -- cheap, unlike the walk through the content below
  if not (plain:find('{', 1, true) and plain:find('[\'"]')) then return end
  local out = { parts = {}, pieces = {}, length = 0 }
  flatten(block.content, out)
  local s = table.concat(out.parts)
  local last = #s:match('^(.-)%s*$')
  local i = s:find('{', 1, true)
  while i do
    local before = s:sub(i - 1, i - 1)
    local starts = i == 1 or before == ']' or before == '\1'
    -- a window keeps the whole walk linear; a longer block is not looked at
    local w = s:sub(i, i + 500)
    if (starts or before:find('^[%s%.,:;!?%)]')) and w:find('^{[^{}]-[\'"]') then
      local from, to, why, close = literal_block(w)
      if why and (starts or i + close - 1 == last) then
        local l, b, text = written_at(out, i)
        if l and not (b and text:sub(b - 1, b - 1) == '\\') then
          local l1, b1 = written_at(out, i + from - 1)
          local l2, b2 = written_at(out, i + to - 2)
          bad_value(l1, why, b1 and b2 and l1 == l2 and at_bytes(l1, b1, b2 + 1) or nil)
        end
      end
    end
    i = s:find('{', i + 1, true)
  end
end

local function check_values(doc)
  doc:walk({
    Span = check_element, Div = check_element, Link = check_element, Image = check_element, Code = check_element,
    CodeBlock = check_element, Table = check_element, Para = check_text, Plain = check_text,
    Header = function(el) check_element(el); check_text(el) end,
  })
  table.sort(refusals, function(a, b) if a.line ~= b.line then return a.line < b.line end return a.col < b.col end)
  for _, d in ipairs(refusals) do report('error', 'fwmd.attr.bad-value', d.line, d.why, d.at) end
  source_path = nil
end

---------------------------------------------------------------------------
-- Entry point
---------------------------------------------------------------------------

-- Packages the generated LaTeX needs. gb4e is for the examples, fontspec for the font switches;
-- both need xelatex or lualatex. The output is not compiled by the test suite (see spec, L2-9).
local function latex_header()
  local lines = {}
  if uses_gb4e then lines[#lines + 1] = '\\usepackage{gb4e}' end
  local tags = {}
  for tag, font in pairs(latex_fonts) do if font then tags[#tags + 1] = tag end end
  table.sort(tags)
  if next(latex_fonts) then
    lines[#lines + 1] = '\\usepackage{fontspec}'
    lines[#lines + 1] = '\\providecommand{\\fwmdswitch}[1]{\\ifcsname fwmdfont@#1\\endcsname\\csname fwmdfont@#1\\endcsname\\fi}'
  end
  for _, tag in ipairs(tags) do
    local entry = latex_fonts[tag]
    if type(entry) == 'table' then
      local opts = {}
      if entry.path then
        local p = entry.path:gsub('\\', '/')
        if p:sub(-1) ~= '/' then p = p .. '/' end
        opts[#opts + 1] = 'Path=' .. p
      end
      if entry.bold then opts[#opts + 1] = 'BoldFont=' .. entry.bold end
      if entry.italic then opts[#opts + 1] = 'ItalicFont=' .. entry.italic end
      if entry.bold_italic then opts[#opts + 1] = 'BoldItalicFont=' .. entry.bold_italic end
      local opt_str = #opts > 0 and ('[' .. table.concat(opts, ',') .. ']') or ''
      lines[#lines + 1] = '\\expandafter\\newfontfamily\\csname fwmdfont@' .. tag .. '\\endcsname' .. opt_str .. '{' .. entry.regular .. '}'
    else
      lines[#lines + 1] = '\\expandafter\\newfontfamily\\csname fwmdfont@' .. tag .. '\\endcsname{' .. entry .. '}'
    end
  end
  if #lines == 0 then return nil end
  return pandoc.RawBlock('latex', table.concat(lines, '\n'))
end

function Pandoc(doc)
  check_mode = doc.meta['fwmd-check'] ~= nil and stringify(doc.meta['fwmd-check']) == 'true'
  read_meta(doc.meta)
  if check_mode then check_values(doc) end

  -- pass 1: parse and number the gloss examples in document order, collect ids, report problems
  doc = doc:walk({ traverse = 'topdown', Div = number_div, CodeBlock = number_codeblock })

  -- pass 2: render. Quiet, because pass 1 already reported; spans, divs and links report here.
  quiet = false
  local rendering = {
    traverse = 'topdown',
    Span = on_span,
    Code = on_code,
    Div = on_div,
    CodeBlock = on_codeblock,
    Image = function(el)
      on_link_l3(el, link_loc(el), true)
      return nil
    end,
    Link = function(el)
      local line = pos_of(el) or 1
      local loc = link_loc(el)
      on_link_l3(el, loc)
      local tag = resolve_element(el, line, { block = loc.block, at = loc.block_at })
      local res = on_link(el, line, loc)
      if res and res.t == 'RawInline' then return res end
      el = res or el
      if latex_switch_needed(tag) then
        local out = { pandoc.RawInline('latex', '{\\fwmdswitch{' .. tag:lower() .. '}') }
        for _, i in ipairs(el.content) do out[#out + 1] = i end
        out[#out + 1] = pandoc.RawInline('latex', '}')
        el.content = out
        return el
      end
      return res or el
    end,
  }
  if check_mode then doc = doc:walk({ Inlines = place_line_breaks }) end
  local out = doc:walk(rendering)

  if is_latex() then
    local hi = out.meta['header-includes']
    local list = {}
    if hi then
      if pandoc.utils.type(hi) == 'List' or pandoc.utils.type(hi) == 'Inlines' then
        for _, x in ipairs(hi) do list[#list + 1] = x end
      else
        list[#list + 1] = hi
      end
    end
    local h = latex_header()
    if h then list[#list + 1] = h end
    out.meta['header-includes'] = pandoc.MetaList(list)
  end

  if check_mode then
    table.sort(diagnostics, function(a, b) if a.line ~= b.line then return a.line < b.line end return a.seq < b.seq end)
    local failed = false
    for _, d in ipairs(diagnostics) do
      local cols = d.column and string.format(',"column":%d,"endColumn":%d', d.column, d.endcolumn) or ''
      io.stderr:write(string.format('{"severity":%s,"code":%s,"line":%d%s,"message":%s}\n',
        json_str(d.severity), json_str(d.code), d.line, cols, json_str(d.message)))
      if d.severity == 'error' then failed = true end
    end
    if failed then
      io.stderr:flush()
      os.exit(1)
    end
  end
  return out
end
