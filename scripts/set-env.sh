#!/usr/bin/env bash
# Sets one setting in ~/fitbit-hub/.env on the Pi and restarts the service.
#   npm run set-env -- GOOGLE_CLIENT_SECRET
# The value is read without echo and sent over ssh stdin: never printed, never in argv,
# never written on this machine. Every other line in the file is kept.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .deploy.env ] && . ./.deploy.env
PI="${PI:?set PI in .deploy.env}"
KEY="${1:-}"
case "$KEY" in
  GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|CF_ACCESS_TEAM_DOMAIN|CF_ACCESS_AUD|PUBLIC_URL|TZ|SYNC_INTERVAL_MIN|BACKFILL_DAYS|ANTHROPIC_API_KEY|AI_MODEL|OPENAI_API_KEY|OPENAI_MODEL|OPENAI_PRICE|LOCAL_AI_URL|LOCAL_AI_MODEL|AI_MONTHLY_BUDGET_USD) ;;
  *) echo "Usage: npm run set-env -- <GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|CF_ACCESS_TEAM_DOMAIN|CF_ACCESS_AUD|PUBLIC_URL|TZ|SYNC_INTERVAL_MIN|BACKFILL_DAYS|ANTHROPIC_API_KEY|AI_MODEL|OPENAI_API_KEY|OPENAI_MODEL|OPENAI_PRICE|LOCAL_AI_URL|LOCAL_AI_MODEL|AI_MONTHLY_BUDGET_USD>" >&2; exit 1 ;;
esac
read -rsp "Value for $KEY (input hidden), then Enter: " VAL
echo
VAL="${VAL#"${VAL%%[![:space:]]*}"}"; VAL="${VAL%"${VAL##*[![:space:]]}"}"
[ -n "$VAL" ] || { echo "Empty, nothing changed." >&2; exit 1; }
case "$VAL" in *$'\n'*|*\'*|*\"*) echo "Value must not contain quotes or newlines." >&2; exit 1 ;; esac

printf '%s' "$VAL" | ssh "$PI" "K=$KEY bash -c '
  set -euo pipefail
  umask 077
  F=\$HOME/fitbit-hub/.env
  test -f \"\$F\" || { echo \"No \$F yet: run npm run deploy first\" >&2; exit 1; }
  V=\$(cat)
  tmp=\$(mktemp \"\$F.XXXXXX\")
  V=\"\$V\" awk -v k=\"\$K\" '\''BEGIN{v=ENVIRON[\"V\"];d=0} \$0 ~ \"^\"k\"=\" {print k\"=\"v; d=1; next} {print} END{if(!d) print k\"=\"v}'\'' \"\$F\" > \"\$tmp\"
  chmod 600 \"\$tmp\" && mv \"\$tmp\" \"\$F\"
  systemctl --user restart fitbit-hub.service
'"
unset VAL
echo "Set $KEY on $PI and restarted fitbit-hub."
