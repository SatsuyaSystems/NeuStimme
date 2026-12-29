#!/usr/bin/env bash
set -euo pipefail
if systemctl --user is-active --quiet neustimme-studio.service; then
  systemctl --user stop neustimme-studio.service
fi
echo 'NeuStimme ist gestoppt.'
