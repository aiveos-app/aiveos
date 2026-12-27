#!/bin/sh
# Substituted by scripts/release.mjs when publishing a release.
role=@ROLE@
channel=@CHANNEL@
repository=@REPOSITORY@
manifest_url=@MANIFEST_URL@
manager_url=@MANAGER_URL@
manager_sha256=@MANAGER_SHA256@
mirror_urls=@MIRROR_URLS@
public_key=@MANIFEST_PUBLIC_KEY@
node_version=@NODE_VERSION@

die() {
    printf 'AiveOS: %s\n' "$*" >&2
    exit 1
}

download() {
    rm -f -- "$2"
    curl -fLsS --connect-timeout 10 --speed-limit 20480 --speed-time 15 --max-time 180 -o "$2" "$1"
}

checksum() {
    if command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    elif command -v shasum >/dev/null 2>&1; then
        shasum -a 256 "$1" | awk '{print $1}'
    else
        die 'sha256sum or shasum is required'
    fi
}

verify() {
    [ "$(checksum "$1")" = "$2" ] || die "SHA-256 verification failed: $1"
}

verify_quiet() {
    [ -f "$1" ] && [ "$(checksum "$1")" = "$2" ]
}

# Interleaved cross-mirror download for the independent manager archive.
download_manager() {
    target_file=$1
    expected_sha=$2
    rel_path=""
    case "$manager_url" in
        */releases/download/*) rel_path="releases/download/${manager_url#*/releases/download/}" ;;
    esac
    urls="$manager_url"
    if [ -n "$mirror_urls" ] && [ "$mirror_urls" != "undefined" ] && [ -n "$rel_path" ]; then
        old_ifs=$IFS
        IFS=,
        for base in $mirror_urls; do
            base=${base%/}
            [ -n "$base" ] && urls="$urls
$base/$rel_path"
        done
        IFS=$old_ifs
    fi

    round=1
    while [ "$round" -le 2 ]; do
        old_ifs=$IFS
        IFS='
'
        for candidate in $urls; do
            [ -n "$candidate" ] || continue
            if download "$candidate" "$target_file" 2>/dev/null && verify_quiet "$target_file" "$expected_sha"; then
                IFS=$old_ifs
                return 0
            fi
            rm -f -- "$target_file"
            printf 'Download from %s failed or was too slow, trying next mirror...\n' "$candidate" >&2
        done
        IFS=$old_ifs
        round=$((round + 1))
    done
    die "Could not download and verify manager archive ($expected_sha)"
}

node_ready() {
    command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 &&
        node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major > 22 || (major === 22 && minor >= 13) ? 0 : 1)' >/dev/null 2>&1
}

ensure_node() {
    if node_ready; then
        return
    fi
    case "$(uname -s)" in
        Linux) platform=linux ;;
        Darwin) platform=darwin ;;
        *) die 'Install Node.js 22.13 or newer with npm first on this platform.' ;;
    esac
    case "$(uname -m)" in
        x86_64|amd64) arch=x64 ;;
        aarch64|arm64) arch=arm64 ;;
        *) die 'Install Node.js 22.13 or newer with npm first on this architecture.' ;;
    esac

    dist="node-$node_version-$platform-$arch"
    runtime="${XDG_DATA_HOME:-$HOME/.local/share}/aiveos/runtime"
    if [ ! -x "$runtime/$dist/bin/node" ]; then
        printf 'Installing Node.js %s for the current user...\n' "$node_version"
        default_node_mirrors="https://nodejs.org/dist/,https://npmmirror.com/mirrors/node/"
        node_mirror_list="${AIVEOS_NODE_MIRRORS:-${NODEJS_ORG_MIRROR:-$default_node_mirrors}}"
        downloaded_node=0
        old_ifs=$IFS
        IFS=,
        for node_base in $node_mirror_list; do
            node_base=${node_base%/}
            [ -n "$node_base" ] || continue
            node_url="$node_base/$node_version"
            if download "$node_url/SHASUMS256.txt" "$tmp/node-checksums" 2>/dev/null; then
                hash=$(awk -v file="$dist.tar.gz" '$2 == file {print $1}' "$tmp/node-checksums")
                if [ -n "$hash" ] && download "$node_url/$dist.tar.gz" "$tmp/node.tar.gz" 2>/dev/null && verify_quiet "$tmp/node.tar.gz" "$hash"; then
                    downloaded_node=1
                    break
                fi
            fi
            rm -f -- "$tmp/node-checksums" "$tmp/node.tar.gz"
            printf 'Node.js download from %s failed, trying next mirror...\n' "$node_base" >&2
        done
        IFS=$old_ifs
        [ "$downloaded_node" = 1 ] || die "Node.js distribution is unavailable: $dist"
        tar -xzf "$tmp/node.tar.gz" -C "$tmp"
        mkdir -p "$runtime"
        # The versioned runtime is shared by both roles. A concurrent installer
        # may have finished the same download while this one was extracting.
        if [ ! -d "$runtime/$dist" ]; then
            mv "$tmp/$dist" "$runtime/" || [ -x "$runtime/$dist/bin/node" ]
        fi
    fi
    PATH="$runtime/$dist/bin:$PATH"
    export PATH
    node_ready || die 'The downloaded Node.js runtime could not start. Install a compatible Node.js 22.13+ and npm.'

    mkdir -p "$HOME/.local/bin"
    for command in node npm npx; do
        if [ ! -e "$HOME/.local/bin/$command" ] && [ ! -L "$HOME/.local/bin/$command" ]; then
            ln -s "$runtime/$dist/bin/$command" "$HOME/.local/bin/$command"
        fi
    done
    printf 'For management commands in new terminals, add %s to PATH.\n' "$HOME/.local/bin"
}

main() {
    set -eu
    umask 077
    PATH="$HOME/.local/bin:$PATH"
    export PATH
    if [ "${1:-}" = --help ]; then
        cat <<EOF
AiveOS $role installer
  --target=<directory>       Installation directory
  --workspace=<directory>    Workspace (default: service user's home directory)
  --yes                      Approve upgrades without prompting
  --non-interactive          Install without prompts; use --hub-ca for a private CA
  --pm2-name=<name>          PM2 application name
  --port=<port>              Hub HTTP port (default: 24770)
  --runner-port=<port>       Private runner service port (Hub: 24771, Runner: 24780)
  --codex-port=<port>        Codex sidecar port (Hub: 24772, Runner: 24781)
  --opencode-port=<port>     OpenCode sidecar port (Hub: 24773, Runner: 24782)
  --tls                      Enable native Hub HTTPS
  --public-origin=<origins>  Allowed browser origins for Hub (comma-separated, first install)
  --mirrors=<urls>           Comma-separated mirror URLs (or "none" to disable)
  --no-start                 Prepare the deployment without starting PM2
  --hub-url=<url>             Hub address for a runner
  --runner-id=<id>            Runner ID
  --runner-token-file=<file>  Read runner credentials from a private file
  --hub-ca=<file>             CA certificate for a private Hub CA
  --allow-root               Allow Hub installation as root

Unspecified occupied ports are replaced with available ports in 24770-24999.
Explicit ports must be available and distinct. Upgrades retain configured ports.
EOF
        return
    fi

    tmp=$(mktemp -d "${TMPDIR:-/tmp}/aiveos-install.XXXXXX")
    trap 'rm -rf -- "$tmp"' 0
    trap 'exit 130' INT
    trap 'exit 143' TERM

    printf 'Downloading AiveOS %s manager (%s)...\n' "$role" "$channel"
    download_manager "$tmp/manager.tar.gz" "$manager_sha256"
    mkdir "$tmp/manager"
    tar -xzf "$tmp/manager.tar.gz" -C "$tmp/manager"
    [ -f "$tmp/manager/manager.mjs" ] || die 'Invalid manager package.'

    ensure_node
    case "$manifest_url" in
        */releases/download/*) source=${manifest_url%%/releases/download/*} ;;
        *) source=${manifest_url%/manifest.json} ;;
    esac
    # The manager is installed outside the application releases. The same
    # command handles both a fresh installation and an interactive upgrade.
    set -- install "$@" "--role=$role" "--channel=$channel" "--source=$source" "--manifest-url=$manifest_url" "--public-key=$public_key"
    if [ -n "$mirror_urls" ] && [ "$mirror_urls" != "undefined" ]; then
        set -- "$@" "--mirrors=$mirror_urls"
    fi
    NODE_USE_ENV_PROXY=1
    export NODE_USE_ENV_PROXY
    # In a curl | sh pipeline stdin carries the installer itself. Interactive
    # questions must read the controlling terminal, never the script stream.
    if ( : </dev/tty ) 2>/dev/null; then
        node "$tmp/manager/manager.mjs" "$@" </dev/tty
    else
        node "$tmp/manager/manager.mjs" "$@" </dev/null
    fi
}

# Execute only after the complete script has arrived.
main "$@"
