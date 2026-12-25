"""Module extension that downloads a pinned UCM release and registers it.

Usage in MODULE.bazel:

    ucm = use_extension("//rules_unison:extensions.bzl", "ucm")
    ucm.toolchain(version = "2.0.2")
    use_repo(ucm, "ucm_toolchains")
    register_toolchains("@ucm_toolchains//:all")

`ucm.share` adds a project on Unison Share, pinned by hash (README.md).

Only the archive for the execution platform is downloaded. To add a UCM
version, add its release asset digests to _RELEASES (from
`gh release view release/<version> --repo unisonweb/unison --json assets`).
"""

_URL = "https://github.com/unisonweb/unison/releases/download/release/{version}/ucm-{platform}.tar.gz"

# platform -> (os constraint, cpu constraint)
_PLATFORMS = {
    "linux-arm64": ("linux", "aarch64"),
    "linux-x64": ("linux", "x86_64"),
    "macos-arm64": ("macos", "aarch64"),
    "macos-x64": ("macos", "x86_64"),
}

_RELEASES = {
    "2.0.2": {
        "linux-arm64": "1ee5883fd5234d6e752c805f4355d6779c259dd0df0c33a1087ee41459512ad4",
        "linux-x64": "fbac62b4ef3938a35f18e75d6af2548836e8967ec5c91cddf0502f95816823fe",
        "macos-arm64": "b412164f26c2bae9187a7b22c4fe30928e590617571562d32b94a96b50cf29ee",
        "macos-x64": "1bf3995374b4bf4a53d281061372e5f6ea1bc81ce74d896a367454a63de81174",
    },
    "2.0.1": {
        "linux-arm64": "9d2064e454db4a8fbc0afa03160884e6696e79a85c8d054826a14ecd8ccd5788",
        "linux-x64": "72336ddc2d94b23ebcb12233ce03abb62c0fb7bf351371f48628a21400f151b3",
        "macos-arm64": "834205a61376c5c1573b329ae303643a8003df4cd9370922863d76a4cbf0f4a3",
        "macos-x64": "afaf4593a86e156997f34306d62d7ff7231e3e91abf8dfdce9ff91684ba50fd1",
    },
}

_UCM_BUILD = """load("@rules_shell//shell:sh_binary.bzl", "sh_binary")

# `ucm` is the release's launcher script; it runs unison/unison next to itself.
sh_binary(
    name = "launcher",
    srcs = ["ucm"],
    data = glob(["unison/**", "ui/**"]),
    visibility = ["//visibility:public"],
)
"""

def _ucm_release_impl(rctx):
    rctx.download_and_extract(
        url = _URL.format(version = rctx.attr.version, platform = rctx.attr.platform),
        sha256 = rctx.attr.sha256,
    )
    rctx.file("BUILD.bazel", _UCM_BUILD)

_ucm_release = repository_rule(
    implementation = _ucm_release_impl,
    attrs = {
        "platform": attr.string(mandatory = True),
        "sha256": attr.string(mandatory = True),
        "version": attr.string(mandatory = True),
    },
)

def _toolchains_impl(rctx):
    lines = ['load("%s", "unison_toolchain")' % Label("//rules_unison:defs.bzl"), ""]
    for platform, (os, cpu) in _PLATFORMS.items():
        name = platform.replace("-", "_")
        lines.append("""unison_toolchain(
    name = "{name}_impl",
    ucm = "@{repo}//:launcher",
)

toolchain(
    name = "{name}",
    exec_compatible_with = ["@platforms//os:{os}", "@platforms//cpu:{cpu}"],
    toolchain = ":{name}_impl",
    toolchain_type = "{type}",
)
""".format(name = name, repo = rctx.attr.repos[platform], os = os, cpu = cpu, type = Label("//rules_unison:toolchain_type")))
    rctx.file("BUILD.bazel", "\n".join(lines))

_ucm_toolchains = repository_rule(
    implementation = _toolchains_impl,
    attrs = {"repos": attr.string_dict(mandatory = True)},
)

_SHARE_BUILD = """load("{defs}", "unison_pinned_codebase")

unison_pinned_codebase(
    name = "codebase",
    slice = "codebase.usync",
    visibility = ["//visibility:public"],
)
"""

def _host_platform(rctx):
    os = "macos" if rctx.os.name.startswith("mac") else "linux"
    cpu = "arm64" if rctx.os.arch in ["aarch64", "arm64"] else "x64"
    return "%s-%s" % (os, cpu)

def _share_project_impl(rctx):
    hashes = [
        line.split(" ")[1]
        for line in rctx.read(rctx.attr.pins).splitlines()
        if line.split(" ")[0] == rctx.attr.project
    ]
    if len(hashes) != 1:
        fail("rules_unison: %s must have one line for %s" % (rctx.attr.pins, rctx.attr.project))

    platform = _host_platform(rctx)
    ucm = [label for label, name in rctx.attr.ucms.items() if name == platform][0]
    rctx.watch(rctx.attr._common)
    result = rctx.execute([
        "bash",
        rctx.path(rctx.attr._fetch),
        "--ucm",
        rctx.path(ucm),
        "--remote",
        rctx.attr.project,
        "--hash",
        hashes[0],
        "--out",
        "codebase.usync",
    ], timeout = 3600)
    if result.return_code != 0:
        fail("rules_unison: could not fetch %s %s\n%s" % (rctx.attr.project, hashes[0], result.stderr))
    rctx.file("BUILD.bazel", _SHARE_BUILD.format(defs = Label("//rules_unison:defs.bzl")))
    return rctx.repo_metadata(reproducible = True)

_share_project = repository_rule(
    implementation = _share_project_impl,
    attrs = {
        "pins": attr.label(mandatory = True),
        "project": attr.string(mandatory = True),
        "ucms": attr.label_keyed_string_dict(mandatory = True),
        "_common": attr.label(default = "//rules_unison:tools/common.sh"),
        "_fetch": attr.label(default = "//rules_unison:tools/share_fetch.sh"),
    },
)

def _ucm_impl(mctx):
    versions = [tag.version for mod in mctx.modules for tag in mod.tags.toolchain]
    if len(versions) != 1:
        fail("rules_unison: declare exactly one ucm.toolchain(version = ...), got %s" % versions)
    version = versions[0]
    if version not in _RELEASES:
        fail("rules_unison: unknown UCM version %s; known: %s" % (version, sorted(_RELEASES)))

    repos = {}
    for platform, sha256 in _RELEASES[version].items():
        repo = "ucm_" + platform.replace("-", "_")
        _ucm_release(name = repo, platform = platform, sha256 = sha256, version = version)
        repos[platform] = repo
    _ucm_toolchains(name = "ucm_toolchains", repos = repos)

    for mod in mctx.modules:
        for tag in mod.tags.share:
            _share_project(
                name = tag.name,
                pins = tag.pins,
                project = tag.project,
                ucms = {"@%s//:ucm" % repo: platform for platform, repo in repos.items()},
            )

ucm = module_extension(
    implementation = _ucm_impl,
    tag_classes = {
        "share": tag_class(
            attrs = {
                "name": attr.string(mandatory = True),
                "pins": attr.label(mandatory = True, doc = "A file with a line `@user/project/branch #hash` for each project."),
                "project": attr.string(mandatory = True, doc = "The first field of the project's line in `pins`."),
            },
            doc = "`@NAME//:codebase`: a Unison Share project at the hash in `pins`.",
        ),
        "toolchain": tag_class(attrs = {"version": attr.string(mandatory = True)}),
    },
)
