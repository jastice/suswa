# Makes `edit` output load again, and fixes the IDs of unique types. Pass every
# file twice, `phase=1` then `phase=2`; the second writes each to `out`/<file
# name>.
#
# * UCM ends its output with a fold (`---`), which would hide whatever is
#   appended when files are joined.
# * A doc block above a `test>` line doesn't parse; it gets its name.
# * A doc can be printed both above its definition and on its own.
# * UCM doesn't print the ID of a unique type, so loading it would give it a
#   random one. Each gets its name as its ID: `unique[ns.T] type ns.T`.
# * `unique[` doesn't parse after a doc. So the declarations come first in each
#   file, and their docs follow by name.
FNR == 1 {
  finish()
  folded = 0; depth = 0; doc = ""; skip = 0; indecl = 0; after = ""
  if (phase == 2) { file = FILENAME; sub(/.*\//, "", file); file = out "/" file }
}
/^---- Anything below/ { folded = 1 }
folded { next }
depth > 0 { doc = doc "\n" $0; depth += braces($0); next }
indecl && /^[^ \t]/ { close_decl() }
/^\{\{/ { flush(); skip = 0; doc = $0; depth = braces($0); next }
doc != "" && /^[ \t]*$/ { next }
index($0, ns ".") == 1 && ($2 == ":" || $0 ~ /^[^ ]+ :$/) {
  if (phase == 1) { if (doc != "") documented[$1 ".doc"] = 1 }
  else skip = ($1 in documented) || printed["term " $1]++
}
/^(unique(\[[^]]*\])? |structural )?(type|ability) / {
  name = ($1 == "type" || $1 == "ability") ? $2 : $3
  if (phase == 1) { if (doc != "") documented[name ".doc"] = 1 }
  else skip = printed["decl " name]++
  if (index(name, ns ".") == 1 && $1 != "structural") {
    sub(/^unique(\[[^]]*\])? /, "")
    $0 = "unique[" name "] " $0
  }
  indecl = 1
  if (doc != "" && !skip) after = name ".doc = " doc
  doc = ""
}
/^test> / {
  skip = 0
  if (doc != "") { documented[$2 ".doc"] = 1; doc = $2 ".doc = " doc; emit(doc); emit(""); doc = "" }
}
{
  if (doc != "") { if (!skip) emit(doc); doc = "" }
  if (!skip) emit($0)
}
END { finish() }

# How far a line opens doc blocks, ignoring `code` spans.
function braces(line,   opened) {
  gsub(/`[^`]*`/, "", line)
  opened = gsub(/\{\{/, "", line)
  return opened - gsub(/\}\}/, "", line)
}
# A doc block that no definition followed.
function flush() { if (doc != "" && !skip) emit(doc); doc = "" }
# The end of a declaration: its doc goes with the other definitions.
function close_decl() {
  indecl = 0; skip = 0
  if (after != "") { emit(after); emit(""); after = "" }
}
function emit(line) {
  if (phase != 2) return
  if (indecl) decls[++declCount] = line
  else rest[++restCount] = line
}
# Write the file read so far, with no blank lines at the end or twice in a row.
function finish(   i) {
  flush()
  close_decl()
  if (phase != 2 || file == "") return
  blank = 0; wrote = 0
  for (i = 1; i <= declCount; i++) put(decls[i])
  if (declCount > 0) blank = 1
  for (i = 1; i <= restCount; i++) put(rest[i])
  close(file)
  declCount = 0; restCount = 0; file = ""
}
function put(line) {
  if (line == "") { blank = 1; return }
  if (blank && wrote) print "" > file
  print line > file
  blank = 0; wrote = 1
}
