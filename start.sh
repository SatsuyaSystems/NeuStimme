#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
url=http://127.0.0.1:7860
unit=neustimme-studio.service
if [[ ! -x build/s2 || ! -r models/s2-pro-q4_k_m.gguf ]]; then
  echo 'Bitte zuerst ./install.sh ausführen.' >&2
  exit 1
fi
if ! systemctl --user is-active --quiet "$unit"; then
  if ! systemctl --user show-environment >/dev/null 2>&1; then
    echo "Vordergrundbetrieb. Öffne $url und stoppe mit Strg+C."
    exec /usr/bin/python3 -I server.py
  fi
  systemd-run --user --quiet --collect --unit="$unit" --working-directory="$PWD" \
    --property=UMask=0077 --property=LimitCORE=0 --property=NoNewPrivileges=yes \
    --property=KillMode=control-group --property=TimeoutStopSec=10s \
    /usr/bin/python3 -I "$PWD/server.py"
fi
for i in {1..50}; do
  # Read the full response so curl cannot fail on a closed pipe under pipefail.
  if curl -fsS --noproxy '*' --max-time 2 "$url/" 2>/dev/null | grep -F '<title>NeuStimme' >/dev/null; then
    echo "NeuStimme läuft auf $url"
    if [[ "${1:-}" != --no-browser ]] && command -v xdg-open >/dev/null && [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]]; then
      xdg-open "$url/" >/dev/null 2>&1 || true
    fi
    exit 0
  fi
  sleep .1
done
echo 'Start fehlgeschlagen. Prüfe Port 7860 oder journalctl --user -u neustimme-studio -n 20' >&2
exit 1
