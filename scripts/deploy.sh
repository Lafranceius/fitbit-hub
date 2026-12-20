#!/usr/bin/env bash
# npm run deploy: test, bundle, copy to the Pi, (re)start, health-check.
# On the Pi this writes only ~/fitbit-hub, ~/.local/node (if Node 24 is missing) and
# ~/.config/systemd/user/fitbit-hub.service. It never uses sudo and never touches cloudflared.
# Settings come from .deploy.env (git-ignored): PI=<ssh host>, PUBLIC_URL=https://...
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .deploy.env ] && . ./.deploy.env
PI="${PI:?set PI in .deploy.env (ssh host of the Raspberry Pi)}"
PUBLIC_URL="${PUBLIC_URL:?set PUBLIC_URL in .deploy.env}"
PORT="${PORT:-8096}"
TZ_NAME="${TZ:-UTC}"

echo "→ tests"
npm test
echo "→ bundle"
npm run build

echo "→ prepare ~/fitbit-hub on $PI"
ssh "$PI" 'mkdir -p ~/fitbit-hub/dist ~/fitbit-hub/data ~/fitbit-hub/backups ~/.config/systemd/user && chmod 700 ~/fitbit-hub ~/fitbit-hub/data ~/fitbit-hub/backups'

# If something else already holds the port, stop rather than pick another one.
if ssh "$PI" "ss -ltnH 'sport = :$PORT' | grep -q . && ! systemctl --user is-active -q fitbit-hub.service"; then
  echo "✗ 127.0.0.1:$PORT is already in use on $PI by something else. Stopping." >&2
  exit 1
fi

echo "→ node"
ssh "$PI" 'bash -s' < scripts/install-node-pi.sh

# First deploy only: an .env with the non-secret settings. Secrets are added with `npm run set-env`.
if ! ssh "$PI" 'test -s ~/fitbit-hub/.env'; then
  echo "→ create ~/fitbit-hub/.env (no secrets yet)"
  printf 'PUBLIC_URL=%s\nPORT=%s\nHOST=127.0.0.1\nTZ=%s\nSYNC_INTERVAL_MIN=15\nBACKFILL_DAYS=30\nGOOGLE_CLIENT_ID=\nGOOGLE_CLIENT_SECRET=\nCF_ACCESS_TEAM_DOMAIN=\nCF_ACCESS_AUD=\n' "$PUBLIC_URL" "$PORT" "$TZ_NAME" \
    | ssh "$PI" 'umask 077; cat > ~/fitbit-hub/.env; chmod 600 ~/fitbit-hub/.env'
fi

echo "→ copy dist/ and unit"
rsync -a --delete dist/ "$PI:fitbit-hub/dist/"
rsync -a deploy/fitbit-hub.service "$PI:.config/systemd/user/"

echo "→ restart"
ssh "$PI" 'systemctl --user daemon-reload && systemctl --user enable -q fitbit-hub.service && systemctl --user restart fitbit-hub.service'

echo "→ health"
ssh "$PI" "for i in \$(seq 1 30); do
  if curl -fsS --max-time 2 http://127.0.0.1:$PORT/healthz >/dev/null 2>&1; then echo '✓ http://127.0.0.1:$PORT/healthz is 200'; exit 0; fi
  sleep 0.5
done
echo '✗ healthz did not answer' >&2
journalctl --user-unit=fitbit-hub.service -n 40 --no-pager >&2
exit 1"
