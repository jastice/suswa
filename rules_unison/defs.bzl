"""Bazel rules for using a vendored Unison codebase at repo boundaries.

This is a v0 implementation. It intentionally uses UCM's existing `.usync`
format as the slice artifact rather than inventing a new closure format.
"""

load("@bazel_skylib//rules:common_settings.bzl", "BuildSettingInfo")

UnisonCodebaseInfo = provider(
    doc = "A vendored Unison codebase source.",
    fields = {
        "branch": "Project branch the slice was taken from.",
        "db": "The vendored SQLite database file.",
        "project": "UCM project name, or empty for the default project.",
        "slice": "`.usync` export of project/branch. Downstream actions read only this, so they rerun only when this project's code changes.",
    },
)

UnisonNamespaceInfo = provider(
    doc = "A dynamic namespace/test discovery scope.",
    fields = {
        "codebase": "UnisonCodebaseInfo.",
        "terms": "Namespace terms or scopes.",
    },
)

UnisonSliceInfo = provider(
    doc = "A `.usync` slice artifact.",
    fields = {
        "codebase": "Source UnisonCodebaseInfo.",
        "roots": "Root terms used for the slice.",
        "sync_file": "The generated .usync file.",
    },
)

UnisonBinaryInfo = provider(
    doc = "A compiled Unison binary plus the slice that produced it.",
    fields = {
        "binary": "Compiled `.uc` bytecode, runnable with `ucm run.compiled`.",
        "slice": "The `.usync` slice used as compile input.",
    },
)

UnisonGeneratedInfo = provider(
    doc = "Generated Unison source files and their intended namespace.",
    fields = {
        "files": "Generated .u files.",
        "namespace": "Namespace those files are expected to define.",
    },
)

UnisonToolchainInfo = provider(
    doc = "Resolved tools and configuration for rules_unison actions.",
    fields = {
        "ucm": "FilesToRunProvider for the UCM executable.",
        "ucm_executable": "UCM executable File.",
        "ucm_runfiles": "Runfiles needed by the UCM executable.",
    },
)

_UNISON_TOOLCHAIN_TYPE = Label("//rules_unison:toolchain_type")

def _shell_quote(value):
    return "'" + value.replace("'", "'\"'\"'") + "'"

def _rlocation_function():
    return """if [[ -z "${RUNFILES_DIR:-}" && -z "${RUNFILES_MANIFEST_FILE:-}" && -d "$0.runfiles" ]]; then
  export RUNFILES_DIR="$0.runfiles"
fi
rlocation() {
  local key="$1"
  if [[ -n "${RUNFILES_DIR:-}" ]]; then
    if [[ -e "${RUNFILES_DIR}/${key}" ]]; then
      printf '%s\\n' "${RUNFILES_DIR}/${key}"
      return 0
    fi
    if [[ -e "${RUNFILES_DIR}/${key#*/}" ]]; then
      printf '%s\\n' "${RUNFILES_DIR}/${key#*/}"
      return 0
    fi
  fi
  if [[ -n "${RUNFILES_MANIFEST_FILE:-}" ]]; then
    local resolved
    resolved="$(grep -m1 "^${key} " "${RUNFILES_MANIFEST_FILE}" | cut -d ' ' -f 2- || true)"
    if [[ -n "${resolved}" ]]; then
      printf '%s\\n' "${resolved}"
      return 0
    fi
  fi
  if [[ -e "${key}" ]]; then
    printf '%s\\n' "${key}"
    return 0
  fi
  printf 'runfile not found: %s\\n' "${key}" >&2
  return 1
}
"""

def _workspace_key(ctx, file):
    if file.short_path.startswith("../"):
        return file.short_path[3:]
    return ctx.workspace_name + "/" + file.short_path

def _toolchain(ctx):
    toolchain = ctx.toolchains[_UNISON_TOOLCHAIN_TYPE]
    if not hasattr(toolchain, "unison"):
        fail("Resolved %s did not provide rules_unison toolchain info" % _UNISON_TOOLCHAIN_TYPE)
    return toolchain.unison

def _ucm_command(ctx):
    return _toolchain(ctx).ucm_executable.path

def _ucm_runfiles(ctx):
    return [_toolchain(ctx).ucm]

def _ucm_runfiles_for_runner(ctx):
    toolchain = _toolchain(ctx)
    runfiles = ctx.runfiles(files = [toolchain.ucm_executable])
    return runfiles.merge(toolchain.ucm_runfiles)

def _ucm_runfile_key(ctx):
    return _workspace_key(ctx, _toolchain(ctx).ucm_executable)

def _run_slice_action(ctx, codebase, roots_file, out_file):
    """Extracts a closure (or whole-branch) slice from a codebase's branch slice."""
    ctx.actions.run(
        executable = ctx.attr._slice_usync_tool[DefaultInfo].files_to_run,
        arguments = [
            "--ucm",
            _ucm_command(ctx),
            "--codebase",
            codebase.slice.path,
            "--roots-file",
            roots_file.path,
            "--out",
            out_file.path,
            "--strategy",
            ctx.attr.slice_strategy,
        ],
        inputs = [codebase.slice, roots_file],
        outputs = [out_file],
        tools = _ucm_runfiles(ctx),
        mnemonic = "UnisonSlice",
        progress_message = "Extracting Unison slice %{output}",
    )

_SLICE_TOOL_ATTR = attr.label(
    cfg = "exec",
    default = Label("//rules_unison:slice_usync_tool"),
    executable = True,
)

def _toolchain_impl(ctx):
    if not ctx.executable.ucm:
        fail("unison_toolchain requires an executable ucm target")

    default_info = ctx.attr.ucm[DefaultInfo]
    return [
        platform_common.ToolchainInfo(
            unison = UnisonToolchainInfo(
                ucm = default_info.files_to_run,
                ucm_executable = ctx.executable.ucm,
                ucm_runfiles = default_info.default_runfiles,
            ),
        ),
    ]

unison_toolchain = rule(
    implementation = _toolchain_impl,
    attrs = {
        "ucm": attr.label(
            mandatory = True,
            executable = True,
            allow_files = True,
            cfg = "exec",
            doc = "Executable UCM target for the execution platform.",
        ),
    },
    doc = "Defines a rules_unison toolchain implementation.",
)

def _codebase_impl(ctx):
    db = ctx.file.db
    branch = ctx.attr.branch
    if ctx.attr.branch_flag:
        branch = ctx.attr.branch_flag[BuildSettingInfo].value
    inputs = depset([db], transitive = [dep[DefaultInfo].files for dep in ctx.attr.srcs])

    # Export just this project's branch. The SQLite file changes whenever any
    # project in the codebase changes, but this export is byte-deterministic, so
    # Bazel short-circuits everything downstream when this project is unchanged.
    slice = ctx.actions.declare_file(ctx.label.name + ".usync")
    ctx.actions.run(
        executable = ctx.attr._slice_usync_tool[DefaultInfo].files_to_run,
        arguments = [
            "--ucm",
            _ucm_command(ctx),
            "--codebase",
            db.path,
            "--out",
            slice.path,
            "--strategy",
            "branch",
            "--project",
            ctx.attr.project,
            "--branch",
            branch,
        ],
        inputs = inputs,
        outputs = [slice],
        tools = _ucm_runfiles(ctx),
        mnemonic = "UnisonBranchSlice",
        progress_message = "Exporting Unison branch %{label}",
    )

    return [
        DefaultInfo(files = depset([slice])),
        UnisonCodebaseInfo(
            branch = branch,
            db = db,
            project = ctx.attr.project,
            slice = slice,
        ),
    ]

unison_codebase = rule(
    implementation = _codebase_impl,
    attrs = {
        "branch": attr.string(
            default = "main",
            doc = "Branch within the project.",
        ),
        "branch_flag": attr.label(
            providers = [BuildSettingInfo],
            doc = "A string_flag that names the branch, instead of `branch`, so that one build can use another branch.",
        ),
        "db": attr.label(
            allow_single_file = True,
            mandatory = True,
            doc = "Vendored .unison/v2/unison.sqlite3 file.",
        ),
        "project": attr.string(
            default = "",
            doc = "UCM project name. Empty means the codebase's default project.",
        ),
        "srcs": attr.label_list(
            allow_files = True,
            doc = "Additional codebase files, such as committed SQLite sidecar files.",
        ),
        "_slice_usync_tool": _SLICE_TOOL_ATTR,
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = "Declares one project/branch of a vendored Unison SQLite codebase.",
)

def _pinned_codebase_impl(ctx):
    slice = ctx.file.slice
    return [
        DefaultInfo(files = depset([slice])),
        UnisonCodebaseInfo(branch = "main", db = None, project = "", slice = slice),
    ]

unison_pinned_codebase = rule(
    implementation = _pinned_codebase_impl,
    attrs = {
        "slice": attr.label(
            allow_single_file = [".usync"],
            mandatory = True,
            doc = "`.usync` export of a project branch.",
        ),
    },
    doc = "A project branch that is already exported, as `ucm.share` does (extensions.bzl). Use it wherever a `unison_codebase` goes, except to run UCM on it.",
)

def _namespace_impl(ctx):
    return [
        UnisonNamespaceInfo(
            codebase = ctx.attr.codebase[UnisonCodebaseInfo],
            terms = ctx.attr.terms,
        ),
    ]

unison_namespace = rule(
    implementation = _namespace_impl,
    attrs = {
        "codebase": attr.label(
            mandatory = True,
            providers = [UnisonCodebaseInfo],
        ),
        "terms": attr.string_list(
            mandatory = True,
            doc = "Namespace scopes. v0 test execution supports plain namespaces and trailing .**.",
        ),
    },
    doc = "Names a dynamic Unison namespace/test discovery scope.",
)

def _slice_impl(ctx):
    roots_file = ctx.actions.declare_file(ctx.label.name + ".roots")
    ctx.actions.write(roots_file, "\n".join(ctx.attr.roots) + "\n")

    out = ctx.actions.declare_file(ctx.label.name + ".usync")
    codebase = ctx.attr.codebase[UnisonCodebaseInfo]
    _run_slice_action(ctx, codebase, roots_file, out)

    return [
        DefaultInfo(files = depset([out])),
        UnisonSliceInfo(
            codebase = codebase,
            roots = ctx.attr.roots,
            sync_file = out,
        ),
    ]

unison_slice = rule(
    implementation = _slice_impl,
    attrs = {
        "codebase": attr.label(
            mandatory = True,
            providers = [UnisonCodebaseInfo],
        ),
        "roots": attr.string_list(mandatory = True),
        "slice_strategy": attr.string(
            default = "closure",
            values = ["closure", "branch"],
            doc = "closure aliases root term hashes into an empty branch; branch syncs the whole branch.",
        ),
        "_slice_usync_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:slice_usync_tool"),
            executable = True,
        ),
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = "Extracts a `.usync` slice from a codebase.",
)

def _binary_impl(ctx):
    roots_file = ctx.actions.declare_file(ctx.label.name + ".roots")
    ctx.actions.write(roots_file, ctx.attr.main + "\n")

    slice_file = ctx.actions.declare_file(ctx.label.name + ".slice.usync")
    codebase = ctx.attr.codebase[UnisonCodebaseInfo]
    _run_slice_action(ctx, codebase, roots_file, slice_file)

    bytecode = ctx.actions.declare_file(ctx.label.name + ".uc")

    ctx.actions.run(
        executable = ctx.attr._compile_usync_tool[DefaultInfo].files_to_run,
        arguments = [
            "--ucm",
            _ucm_command(ctx),
            "--slice",
            slice_file.path,
            "--main",
            ctx.attr.main,
            "--out",
            bytecode.path,
        ],
        inputs = [slice_file],
        outputs = [bytecode],
        tools = _ucm_runfiles(ctx),
        mnemonic = "UnisonCompile",
        progress_message = "Compiling Unison binary %{output}",
    )

    launcher = ctx.actions.declare_file(ctx.label.name)
    ctx.actions.write(launcher, """#!/usr/bin/env bash
set -euo pipefail
%s
# Without a locale, Linux can't name a file outside ASCII. Bazel's tests and
# services often have none.
if [[ -z "${LC_ALL:-}${LC_CTYPE:-}${LANG:-}" ]]; then
  export LC_CTYPE=C.UTF-8
fi
# So that the program can compile code for its own runtime.
export UNISON_UCM="$(rlocation %s)"
exec "${UNISON_UCM}" run.compiled "$(rlocation %s)" "$@"
""" % (
        _rlocation_function(),
        _shell_quote(_ucm_runfile_key(ctx)),
        _shell_quote(_workspace_key(ctx, bytecode)),
    ), is_executable = True)

    runfiles = ctx.runfiles(files = [bytecode] + getattr(ctx.files, "data", [])).merge(_ucm_runfiles_for_runner(ctx))
    for data in getattr(ctx.attr, "data", []):
        runfiles = runfiles.merge(data[DefaultInfo].default_runfiles)

    return [
        DefaultInfo(
            executable = launcher,
            files = depset([launcher, bytecode]),
            runfiles = runfiles,
        ),
        UnisonBinaryInfo(
            binary = bytecode,
            slice = slice_file,
        ),
        UnisonSliceInfo(
            codebase = codebase,
            roots = [ctx.attr.main],
            sync_file = slice_file,
        ),
    ]

unison_binary = rule(
    implementation = _binary_impl,
    executable = True,
    attrs = {
        "codebase": attr.label(
            mandatory = True,
            providers = [UnisonCodebaseInfo],
        ),
        "main": attr.string(mandatory = True),
        "slice_strategy": attr.string(
            default = "closure",
            values = ["closure", "branch"],
        ),
        "_compile_usync_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:compile_usync_tool"),
            executable = True,
        ),
        "_slice_usync_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:slice_usync_tool"),
            executable = True,
        ),
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = "Compiles a Unison main term from a `.usync` slice to `.uc` bytecode plus a launcher.",
)

unison_program_test = rule(
    implementation = _binary_impl,
    test = True,
    attrs = {
        "codebase": attr.label(
            mandatory = True,
            providers = [UnisonCodebaseInfo],
        ),
        "main": attr.string(mandatory = True),
        "slice_strategy": attr.string(
            default = "closure",
            values = ["closure", "branch"],
        ),
        "data": attr.label_list(
            allow_files = True,
            doc = "Files the program reads or runs; pass their paths in `args` with `$(rootpath)`.",
        ),
        "_compile_usync_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:compile_usync_tool"),
            executable = True,
        ),
        "_slice_usync_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:slice_usync_tool"),
            executable = True,
        ),
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = "A test that is a compiled Unison program: it gets `args` and passes unless it raises.",
)

def _database_impl(ctx):
    codebase = ctx.attr.codebase[UnisonCodebaseInfo]
    out = ctx.actions.declare_file(ctx.label.name + ".sqlite3")
    ctx.actions.run(
        executable = ctx.attr._import_usync_tool[DefaultInfo].files_to_run,
        arguments = ["--ucm", _ucm_command(ctx), "--slice", codebase.slice.path, "--out", out.path],
        inputs = [codebase.slice],
        outputs = [out],
        tools = _ucm_runfiles(ctx),
        mnemonic = "UnisonDatabase",
        progress_message = "Importing Unison codebase %{output}",
    )
    return [DefaultInfo(files = depset([out]), runfiles = ctx.runfiles(files = [out]))]

unison_database = rule(
    implementation = _database_impl,
    attrs = {
        "codebase": attr.label(
            mandatory = True,
            providers = [UnisonCodebaseInfo],
        ),
        "_import_usync_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:import_usync_tool"),
            executable = True,
        ),
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = "A codebase with one project branch as `scratch/main`, for programs that compile Unison code. UCM needs a writable copy.",
)

def _test_impl(ctx):
    namespace = ctx.attr.namespace[UnisonNamespaceInfo]
    terms_file = ctx.actions.declare_file(ctx.label.name + ".terms")
    ctx.actions.write(terms_file, "\n".join(namespace.terms) + "\n")

    runner = ctx.actions.declare_file(ctx.label.name)
    tool = ctx.executable._run_tests_tool
    ucm_key = _ucm_runfile_key(ctx)

    content = """#!/usr/bin/env bash
set -euo pipefail
%s
HELPER="$(rlocation %s)"
DB="$(rlocation %s)"
TERMS_FILE="$(rlocation %s)"
UCM="$(rlocation %s)"
exec "${HELPER}" \\
  --ucm "${UCM}" \\
  --codebase "${DB}" \\
  --terms-file "${TERMS_FILE}"
""" % (
        _rlocation_function(),
        _shell_quote(_workspace_key(ctx, tool)),
        _shell_quote(_workspace_key(ctx, namespace.codebase.slice)),
        _shell_quote(_workspace_key(ctx, terms_file)),
        _shell_quote(ucm_key),
    )
    ctx.actions.write(runner, content, is_executable = True)

    runfiles = ctx.runfiles(
        files = [terms_file, tool, namespace.codebase.slice],
    )
    runfiles = runfiles.merge(ctx.attr._run_tests_tool[DefaultInfo].default_runfiles)
    runfiles = runfiles.merge(_ucm_runfiles_for_runner(ctx))

    return [DefaultInfo(executable = runner, runfiles = runfiles)]

unison_test = rule(
    implementation = _test_impl,
    test = True,
    attrs = {
        "namespace": attr.label(
            mandatory = True,
            providers = [UnisonNamespaceInfo],
        ),
        "_run_tests_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:run_tests_tool"),
            executable = True,
        ),
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = "Runs UCM pure tests for a namespace scope.",
)

def _generated_sources_impl(ctx):
    files = depset(transitive = [dep[DefaultInfo].files for dep in ctx.attr.srcs])
    return [
        DefaultInfo(files = files),
        UnisonGeneratedInfo(
            files = files,
            namespace = ctx.attr.namespace,
        ),
    ]

unison_generated_sources = rule(
    implementation = _generated_sources_impl,
    attrs = {
        "namespace": attr.string(mandatory = True),
        "srcs": attr.label_list(
            allow_files = [".u"],
            mandatory = True,
        ),
    },
    doc = "Wraps generated `.u` files for freshness checking.",
)

def _generated_files(deps):
    files = []
    namespace = None
    for dep in deps:
        if UnisonGeneratedInfo in dep:
            info = dep[UnisonGeneratedInfo]
            files.extend(info.files.to_list())
            if namespace == None:
                namespace = info.namespace
        else:
            files.extend(dep[DefaultInfo].files.to_list())
    return files, namespace

def _freshness_test_impl(ctx):
    generated_files, provider_namespace = _generated_files(ctx.attr.generated)
    namespace = ctx.attr.namespace or provider_namespace
    if not namespace:
        fail("unison_codegen_freshness_test requires namespace or generated providers with a namespace")

    runner = ctx.actions.declare_file(ctx.label.name)
    tool = ctx.executable._freshness_test_tool
    ucm_key = _ucm_runfile_key(ctx)

    generated_lines = []
    for file in generated_files:
        generated_lines.append("GENERATED_KEYS+=(%s)" % _shell_quote(_workspace_key(ctx, file)))

    content = """#!/usr/bin/env bash
set -euo pipefail
%s
HELPER="$(rlocation %s)"
DB="$(rlocation %s)"
UCM="$(rlocation %s)"
GENERATED_KEYS=()
%s
ARGS=()
for key in "${GENERATED_KEYS[@]}"; do
  ARGS+=(--generated "$(rlocation "${key}")")
done
exec "${HELPER}" \\
  --ucm "${UCM}" \\
  --codebase "${DB}" \\
  --namespace %s \\
  "${ARGS[@]}"
""" % (
        _rlocation_function(),
        _shell_quote(_workspace_key(ctx, tool)),
        _shell_quote(_workspace_key(ctx, ctx.attr.codebase[UnisonCodebaseInfo].slice)),
        _shell_quote(ucm_key),
        "\n".join(generated_lines),
        _shell_quote(namespace),
    )
    ctx.actions.write(runner, content, is_executable = True)

    runfiles = ctx.runfiles(
        files = generated_files + [tool, ctx.attr.codebase[UnisonCodebaseInfo].slice],
    )
    runfiles = runfiles.merge(ctx.attr._freshness_test_tool[DefaultInfo].default_runfiles)
    runfiles = runfiles.merge(_ucm_runfiles_for_runner(ctx))

    return [DefaultInfo(executable = runner, runfiles = runfiles)]

unison_codegen_freshness_test = rule(
    implementation = _freshness_test_impl,
    test = True,
    attrs = {
        "codebase": attr.label(
            mandatory = True,
            providers = [UnisonCodebaseInfo],
        ),
        "generated": attr.label_list(
            allow_files = [".u"],
            mandatory = True,
            doc = "Generated .u files or unison_generated_sources targets.",
        ),
        "namespace": attr.string(
            doc = "Namespace expected to contain generated definitions. Optional when generated provider supplies it.",
        ),
        "_freshness_test_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:freshness_test_tool"),
            executable = True,
        ),
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = "Verifies generated Unison source hashes are present under a codebase namespace.",
)


def _export_impl(ctx):
    codebase = ctx.attr.codebase[UnisonCodebaseInfo]
    out = ctx.actions.declare_directory(ctx.label.name + ".d")
    args = ["--ucm", _ucm_command(ctx), "--codebase", codebase.slice.path, "--out", out.path]
    args += ["--namespace", ctx.attr.namespace]

    ctx.actions.run(
        executable = ctx.attr._export_tool[DefaultInfo].files_to_run,
        arguments = args,
        inputs = [codebase.slice],
        outputs = [out],
        tools = _ucm_runfiles(ctx),
        mnemonic = "UnisonExport",
        progress_message = "Exporting a Unison namespace to %{output}",
    )
    return [DefaultInfo(files = depset([out]))]

unison_export = rule(
    implementation = _export_impl,
    attrs = {
        "codebase": attr.label(
            mandatory = True,
            providers = [UnisonCodebaseInfo],
        ),
        "namespace": attr.string(mandatory = True),
        "_export_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:export_namespace_tool"),
            executable = True,
        ),
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = "Pretty-prints a namespace from a codebase into a directory of `.u` files, one per child namespace.",
)

def _export_script(ctx, body):
    script = ctx.actions.declare_file(ctx.label.name)
    ctx.actions.write(script, """#!/usr/bin/env bash
set -euo pipefail
%s
EXPORTED="$(rlocation %s)"
%s
""" % (_rlocation_function(), _shell_quote(_workspace_key(ctx, ctx.file.export)), body), is_executable = True)
    return script

def _export_test_impl(ctx):
    src_dir = ctx.label.package + "/" + ctx.attr.src_dir if ctx.label.package else ctx.attr.src_dir
    script = _export_script(ctx, """COMMITTED="$(rlocation %s)"
if ! diff -ruN "${COMMITTED}" "${EXPORTED}"; then
  printf '\\nrules_unison: %s is out of sync with the codebase.\\n' >&2
  printf 'Run: bazel run %s\\n' >&2
  exit 1
fi""" % (
        _shell_quote(ctx.workspace_name + "/" + src_dir),
        src_dir,
        ctx.attr.update_target,
    ))
    return [DefaultInfo(
        executable = script,
        runfiles = ctx.runfiles(files = [ctx.file.export] + ctx.files.srcs),
    )]

_unison_export_test = rule(
    implementation = _export_test_impl,
    test = True,
    attrs = {
        "export": attr.label(allow_single_file = True, mandatory = True),
        "src_dir": attr.string(mandatory = True),
        "srcs": attr.label_list(allow_files = [".u"]),
        "update_target": attr.string(mandatory = True),
    },
)

def _export_update_impl(ctx):
    dest = ctx.label.package + "/" + ctx.attr.src_dir if ctx.label.package else ctx.attr.src_dir
    script = _export_script(ctx, """: "${BUILD_WORKSPACE_DIRECTORY:?run this with bazel run}"
DEST="${BUILD_WORKSPACE_DIRECTORY}/%s"
mkdir -p "${DEST}"
rm -f "${DEST}"/*.u
cp "${EXPORTED}"/*.u "${DEST}/"
chmod 644 "${DEST}"/*.u
printf 'rules_unison: wrote %%s\\n' "${DEST}"
""" % dest)
    return [DefaultInfo(
        executable = script,
        runfiles = ctx.runfiles(files = [ctx.file.export]),
    )]

_unison_export_update = rule(
    implementation = _export_update_impl,
    executable = True,
    attrs = {
        "export": attr.label(allow_single_file = True, mandatory = True),
        "src_dir": attr.string(mandatory = True),
    },
)

def unison_source(name, codebase, namespace, src_dir, **kwargs):
    """Keeps a committed `.u` export of a codebase in sync, for reading, search and diffs.

    Defines:
    - `name`: a directory with one `.u` file per child of `namespace`, rebuilt
      only when the codebase changes.
    - `name_test`: fails if `src_dir` differs from a fresh export.
    - `name_update`: `bazel run` it to replace the `.u` files in `src_dir`.
    - `name_rebuild_test`: fails if the export does not load back into the
      codebase with `namespace` deleted, with the same names, the same type
      hashes and passing tests. For that, declare unique types with their name
      as ID: `unique[demo.T] type demo.T`.

    Args:
      name: target name.
      codebase: a `unison_codebase`.
      namespace: namespace to export, e.g. `"demo"`.
      src_dir: package-relative directory that holds only the export.
      **kwargs: common attributes such as `visibility`.
    """
    update = name + "_update"
    unison_export(name = name, codebase = codebase, namespace = namespace, **kwargs)
    _unison_export_update(name = update, export = name, src_dir = src_dir, **kwargs)
    _unison_export_test(
        name = name + "_test",
        size = "small",
        export = name,
        src_dir = src_dir,
        srcs = native.glob([src_dir + "/*.u"], allow_empty = True),
        update_target = "//%s:%s" % (native.package_name(), update),
        **kwargs
    )
    _unison_rebuild_test(
        name = name + "_rebuild_test",
        size = "large",
        codebase = codebase,
        export = name,
        namespace = namespace,
        **kwargs
    )

def _rebuild_test_impl(ctx):
    codebase = ctx.attr.codebase[UnisonCodebaseInfo]
    tool = ctx.executable._rebuild_test_tool
    runner = ctx.actions.declare_file(ctx.label.name)
    ctx.actions.write(runner, """#!/usr/bin/env bash
set -euo pipefail
%s
exec "$(rlocation %s)" --ucm "$(rlocation %s)" --codebase "$(rlocation %s)" --namespace %s --export "$(rlocation %s)"
""" % (
        _rlocation_function(),
        _shell_quote(_workspace_key(ctx, tool)),
        _shell_quote(_ucm_runfile_key(ctx)),
        _shell_quote(_workspace_key(ctx, codebase.slice)),
        _shell_quote(ctx.attr.namespace),
        _shell_quote(_workspace_key(ctx, ctx.file.export)),
    ), is_executable = True)

    runfiles = ctx.runfiles(files = [tool, codebase.slice, ctx.file.export])
    runfiles = runfiles.merge(ctx.attr._rebuild_test_tool[DefaultInfo].default_runfiles)
    runfiles = runfiles.merge(_ucm_runfiles_for_runner(ctx))
    return [DefaultInfo(executable = runner, runfiles = runfiles)]

_unison_rebuild_test = rule(
    implementation = _rebuild_test_impl,
    test = True,
    attrs = {
        "codebase": attr.label(mandatory = True, providers = [UnisonCodebaseInfo]),
        "export": attr.label(allow_single_file = True, mandatory = True),
        "namespace": attr.string(mandatory = True),
        "_rebuild_test_tool": attr.label(
            cfg = "exec",
            default = Label("//rules_unison:rebuild_test_tool"),
            executable = True,
        ),
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
)

def _codebase_root(db):
    if not db:
        fail("a pinned codebase can't be opened in UCM: name a unison_codebase")
    path = db.short_path
    for suffix in ["/.unison/v2/unison.sqlite3", "/v2/unison.sqlite3"]:
        if path.endswith(suffix):
            return path[:-len(suffix)]
    fail("codebase db must end in .unison/v2/unison.sqlite3 or v2/unison.sqlite3: " + path)

_SHARE_WITH_WORKTREES = attr.bool(
    doc = "In a linked git worktree, open the codebase of the main checkout instead of the worktree's copy.",
)

def _workspace_ucm_script(ctx, extra_args):
    if ctx.attr.codebase:
        root = _codebase_root(ctx.attr.codebase[UnisonCodebaseInfo].db)
        codebase_args = """WORKSPACE="${BUILD_WORKSPACE_DIRECTORY:?run this with bazel run}"
"""
        if ctx.attr.share_with_worktrees:
            codebase_args += """GIT_COMMON="$(git -C "${WORKSPACE}" rev-parse --path-format=absolute --git-common-dir 2> /dev/null || true)"
if [[ "${GIT_COMMON}" == */.git && "${GIT_COMMON%/.git}" != "${WORKSPACE}" ]]; then
  WORKSPACE="${GIT_COMMON%/.git}"
  printf 'rules_unison: using the codebase of the main checkout, %s\\n' "${WORKSPACE}" >&2
fi
"""
        codebase_args += "CODEBASE_ARGS=(--codebase \"${WORKSPACE}/%s\")" % root
    else:
        codebase_args = "CODEBASE_ARGS=()"
    script = ctx.actions.declare_file(ctx.label.name)
    ctx.actions.write(script, """#!/usr/bin/env bash
set -euo pipefail
%s
%s
exec "$(rlocation %s)" ${CODEBASE_ARGS[@]+"${CODEBASE_ARGS[@]}"} %s"$@"
""" % (_rlocation_function(), codebase_args, _shell_quote(_ucm_runfile_key(ctx)), extra_args), is_executable = True)
    return [DefaultInfo(executable = script, runfiles = _ucm_runfiles_for_runner(ctx))]

def _mcp_impl(ctx):
    return _workspace_ucm_script(ctx, "mcp ")

def _ucm_impl(ctx):
    return _workspace_ucm_script(ctx, "")

unison_ucm = rule(
    implementation = _ucm_impl,
    executable = True,
    attrs = {
        "codebase": attr.label(
            providers = [UnisonCodebaseInfo],
            doc = "Any unison_codebase target on the codebase to open. Omit for a plain UCM launcher.",
        ),
        "share_with_worktrees": _SHARE_WITH_WORKTREES,
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = """Runs the toolchain's UCM on the live workspace codebase.

`bazel run //codebase:ucm -- -p my_project/main` opens an interactive session
with the same pinned UCM that Bazel builds with. Without `codebase`, it is a
plain launcher for the toolchain's UCM.""",
)

unison_mcp = rule(
    implementation = _mcp_impl,
    executable = True,
    attrs = {
        "codebase": attr.label(
            mandatory = True,
            providers = [UnisonCodebaseInfo],
            doc = "Any unison_codebase target on the codebase to serve.",
        ),
        "share_with_worktrees": _SHARE_WITH_WORKTREES,
    },
    toolchains = [_UNISON_TOOLCHAIN_TYPE],
    doc = """Runs UCM's MCP server (stdio) on the live workspace codebase.

`bazel run` it from an agent's MCP config. It serves the source-tree codebase,
not a sandbox copy, so edits made through MCP land in the repo.""",
)
