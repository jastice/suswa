load("@bazel_skylib//rules:copy_file.bzl", "copy_file")
load("@rules_foreign_cc//foreign_cc:defs.bzl", "make")

# Build file for @ds4 (MODULE.bazel). rules_foreign_cc runs ds4's own Makefile,
# so the flags stay the ones its author tests with, except two:
#   - DEBUG_FLAGS is empty, because -g writes the sandbox's path into the output.
#   - the CPU is named, because with -mcpu=native the result depends on the
#     machine and the cache can't see that. apple-m4 is what `native` means to
#     Apple clang 21 on an M5. It needs an M4 or later; the GPU does the real work.
# The compiler is the one xcode-select points to. It isn't an input: after an
# Xcode update the cached binaries stay until the pin or this file changes.

package(default_visibility = ["//visibility:public"])

_BINARIES = [
    "ds4",
    "ds4-bench",
    "ds4-server",
]

filegroup(
    name = "sources",
    srcs = ["Makefile"] + glob([
        "*.c",
        "*.h",
        "*.inc",
        "*.m",
        "third_party/**",
    ]),
)

_MACOS_ARM64 = [
    "@platforms//cpu:aarch64",
    "@platforms//os:macos",
]

# The Makefile has no install target, so the programs are copied out after it.
make(
    name = "make",
    args = [
        "-j8",
        "DEBUG_FLAGS=",
        "NATIVE_CPU_FLAG=-mcpu=apple-m4",
    ],
    lib_source = ":sources",
    out_binaries = _BINARIES,
    postfix_script = "mkdir -p $$INSTALLDIR/bin && cp %s $$INSTALLDIR/bin/" % " ".join(_BINARIES),
    target_compatible_with = _MACOS_ARM64,
    targets = [" ".join(_BINARIES)],
    # rules_foreign_cc exports the toolchain's flags, which would replace the
    # Makefile's own (-O3 and so on).
    tool_prefix = "env -u CFLAGS -u CXXFLAGS -u LDFLAGS",
)

# Each program at bin/, next to metal/, where run.sh looks for it.
[
    filegroup(
        name = binary + "_output",
        srcs = [":make"],
        output_group = binary,
        target_compatible_with = _MACOS_ARM64,
    )
    for binary in _BINARIES
]

[
    copy_file(
        name = "copy_" + binary,
        src = binary + "_output",
        out = "bin/" + binary,
        allow_symlink = True,
        is_executable = True,
        target_compatible_with = _MACOS_ARM64,
    )
    for binary in _BINARIES
]

filegroup(
    name = "build",
    srcs = ["bin/" + binary for binary in _BINARIES],
    target_compatible_with = _MACOS_ARM64,
)

# Compiled by the program when it starts, from metal/ in its working directory.
filegroup(
    name = "metal",
    srcs = glob(["metal/*.metal"]),
)
