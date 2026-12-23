#!/bin/sh
# Check the compiled demo MCP server end to end: 4 input lines, 3 replies.
# usage: check-demo.sh <ucm> <demo.uc>
#   <ucm>     the pinned UCM binary, e.g. the one under the bazel external dir
#             `+ucm+ucm_macos_arm64/unison/unison` (see `bazel info output_base`)
#   <demo.uc> from `compile suswa.mcp.demo.main demo` in transcript-io
ucm=$1; uc=$2
out=$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":"two","method":"tools/list"}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"echo","arguments":{"text":"hello"}}}' \
  | "$ucm" run.compiled "$uc" 2>/dev/null)
n=$(printf '%s\n' "$out" | wc -l | tr -d ' ')
[ "$n" = 3 ] || { echo "FAIL: expected 3 replies, got $n"; echo "$out"; exit 1; }
printf '%s\n' "$out" | sed -n 1p | grep -q '"id":1,"result":{"protocolVersion":"2025-03-26"' || { echo "FAIL initialize"; exit 1; }
printf '%s\n' "$out" | sed -n 2p | grep -q '"id":"two","result":{"tools":\[{"name":"echo"' || { echo "FAIL tools/list"; exit 1; }
printf '%s\n' "$out" | sed -n 3p | grep -q '"id":3,"result":{"content":\[{"type":"text","text":"hello"}\],"isError":false}' || { echo "FAIL tools/call"; exit 1; }
echo "OK"
