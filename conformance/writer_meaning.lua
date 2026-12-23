-- For test_writer_meaning.py: renders each before and after text as pandoc-fwmd does, all in one Pandoc process.
-- stdin: JSON [{before, after}]; argument: the filter. stdout: JSON [[before HTML, after HTML]].
local dialect = 'commonmark_x-smart-emoji-alerts-tex_math_dollars-definition_lists-task_lists-implicit_header_references'
FORMAT, PANDOC_SCRIPT_FILE = 'html', arg[1]

local function html(text)
  local doc = pandoc.read(text:gsub('\n?$', '\n'), dialect)
  doc = pandoc.utils.run_lua_filter(doc, PANDOC_SCRIPT_FILE)
  return pandoc.write(doc, 'html', { highlight_method = 'none' })
end

local out = {}
for i, pair in ipairs(pandoc.json.decode(io.read('a'), false)) do out[i] = { html(pair.before), html(pair.after) } end
io.write(pandoc.json.encode(out))
