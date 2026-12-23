# Input: `debug.dump-namespace-simple`. Output: the UCM commands that leave one
# name under `ns` for each definition. `edit` prints a definition under only one
# of its names, but other code may use another, which then doesn't load.
/^Name Relative \(.*\),(Term|Type),#[^, ]+$/ {
  n = split($0, part, ",")
  kind = part[n - 1]
  hash = part[n]
  rest = $0
  name = ""
  while (match(rest, /toUnescapedText = "([^"\\]|\\.)*"/)) {
    segment = substr(rest, RSTART + 19, RLENGTH - 20)
    name = (name == "") ? segment : segment "." name
    rest = substr(rest, RSTART + RLENGTH)
  }
  if (index(name, ns ".") != 1 || name ~ /\.doc$/ || seen[kind, hash, name]++) next
  key = kind SUBSEP hash
  # Keep a name outside tests, then the shortest.
  rank = sprintf("%d %06d %s", name ~ /\.tests?\./, length(name), name)
  if (!(key in best)) { best[key] = name; bestRank[key] = rank; next }
  extra = name
  if (rank < bestRank[key]) { extra = best[key]; best[key] = name; bestRank[key] = rank }
  command = (kind == "Term") ? "delete.term.force" : "delete.type.force"
  print command " " extra
}
