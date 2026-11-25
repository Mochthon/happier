#!/usr/bin/env bash
set -euo pipefail

image=happier-desktop-local
profile=happier-desktop-profile

case "${1:-}" in
    build)
        if [[ $# != 2 || ! -f $2 || $2 != *.deb ]]; then
            echo "Usage: $0 build /path/to/happier-linux-x86_64.deb" >&2
            exit 2
        fi
        script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
        context=$(mktemp -d)
        trap 'rm -rf -- "$context"' EXIT
        cp -- "$script_dir/Dockerfile" "$script_dir/entrypoint.sh" "$context/"
        cp -- "$2" "$context/happier.deb"
        docker build --platform linux/amd64 --pull --tag "$image" "$context"
        ;;
    run)
        shift
        if [[ ! ${DISPLAY:-} =~ ^(unix)?:([0-9]+)(\.[0-9]+)?$ ]]; then
            echo "Start Happier from a graphical session with a local X11 display." >&2
            exit 2
        fi
        display_number="${BASH_REMATCH[2]}"
        if [[ ! -S /tmp/.X11-unix/X$display_number ]]; then
            echo "The X11 socket for DISPLAY=$DISPLAY is unavailable." >&2
            exit 2
        fi
        if ! command -v xauth >/dev/null; then
            echo "Install xauth to read the current session's X11 authorization cookie." >&2
            exit 2
        fi
        # Xauthority normally binds local cookies to the host name. Docker uses a different host name.
        cookies=$(xauth nlist "$DISPLAY" | sed 's/^..../ffff/')
        if [[ -z $cookies ]]; then
            echo "No X11 authorization cookie found for DISPLAY=$DISPLAY." >&2
            exit 2
        fi
        printf '%s\n' "$cookies" | docker run --rm --interactive --init --pull=never --name "$image" \
            --cap-drop ALL --security-opt no-new-privileges \
            --env "DISPLAY=$DISPLAY" \
            --mount "type=bind,src=/tmp/.X11-unix/X$display_number,dst=/tmp/.X11-unix/X$display_number,readonly" \
            --mount "type=volume,src=$profile,dst=/home/happier" \
            "$image" "$@"
        ;;
    *)
        echo "Usage: $0 {build /path/to/happier-linux-x86_64.deb|run [desktop arguments]}" >&2
        exit 2
        ;;
esac
