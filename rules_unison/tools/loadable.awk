# Makes `edit` output load again. Pass every file twice, `phase=1` then
# `phase=2`; the second writes each to `out`/<file name>.
#
# * UCM ends its output with a fold (`---`), which would hide whatever is
#   appended when files are joined.
# * A doc block above a `test>` line doesn't parse; it gets its name.
# * A doc can be printed both above its definition and on its own.
FNR == 1 {
  flush()
  folded = 0; depth = 0; doc = ""; skip = 0; blanks = 0
  if (phase == 2) { file = FILENAME; sub(/.*\//, "", file); file = out "/" file }
}
/^---- Anything below/ { folded = 1 }
folded { next }
depth > 0 { doc = doc "\n" $0; depth += braces($0); next }
/^\{\{/ { flush(); skip = 0; doc = $0; depth = braces($0); next }
doc != "" && /^[ \t]*$/ { next }
index($0, ns ".") == 1 && ($2 == ":" || $0 ~ /^[^ ]+ :$/) {
  if (phase == 1) { if (doc != "") documented[$1 ".doc"] = 1 }
  else skip = ($1 in documented) || printed["term " $1]++
}
/^(unique |structural )?(type|ability) / {
  name = ($1 == "unique" || $1 == "structural") ? $3 : $2
  if (phase == 1) { if (doc != "") documented[name ".doc"] = 1 }
  else skip = printed["decl " name]++
}
/^test> / {
  skip = 0
  if (doc != "") { documented[$2 ".doc"] = 1; doc = $2 ".doc = " doc; emit(doc); emit(""); doc = "" }
}
{
  if (doc != "") { if (!skip) emit(doc); doc = "" }
  if (!skip) emit($0)
}
END { flush() }

# How far a line opens doc blocks, ignoring `code` spans.
function braces(line,   opened) {
  gsub(/`[^`]*`/, "", line)
  opened = gsub(/\{\{/, "", line)
  return opened - gsub(/\}\}/, "", line)
}
# A doc block that no definition followed.
function flush() { if (doc != "" && !skip) emit(doc); doc = "" }
# Write a line, holding blank ones back so that no file ends with them.
function emit(line) {
  if (phase != 2) return
  if (line == "") { blanks++; return }
  while (blanks > 0) { print "" > file; blanks-- }
  print line > file
}
