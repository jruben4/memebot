#!/bin/bash
# Moves memebot from Docker Compose to an Unraid template. Safe to run again.
set -euo pipefail
cd "$(dirname "$0")"
TEMPLATES=${TEMPLATES:-/boot/config/plugins/dockerMan/templates-user}
fail() { echo "STOPPED: $1" >&2; exit 1; }

[ -d "$(dirname "$TEMPLATES")" ] || fail "This doesn't look like Unraid ($TEMPLATES not found)."
[ -f .env ] || fail ".env is missing, so there is no Discord token."
# Docker's --env-file takes the line literally, unlike Compose.
grep -qE '^DISCORD_TOKEN=[A-Za-z0-9._-]+$' .env ||
  fail "In .env, the token line must be DISCORD_TOKEN=yourtoken with no quotes, spaces or comments after it."

echo "Building the image (the bot keeps running meanwhile)..."
docker build -q -t memebot:latest . >/dev/null

if [ -f docker-compose.yml ]; then
  echo "Stopping the Compose version..."
  docker compose down
fi

if [ ! -d data ]; then
  if old=$(docker volume inspect -f '{{.Mountpoint}}' memebot_memebot-data 2>/dev/null); then
    echo "Copying the speech model, Codex login and settings..."
    rm -rf data.partial
    cp -a "$old" data.partial
  else
    mkdir data.partial
  fi
  chown 99:100 data.partial
  chmod 700 data.partial
  mv data.partial data
fi

mkdir -p "$TEMPLATES"
mine="$TEMPLATES/my-memebot.xml"
if [ -e "$mine" ]; then
  # Keep your settings; add only what newer versions introduced.
  missing=$(for key in 8080 NVIDIA_VISIBLE_DEVICES; do
    grep -q "Target=\"$key\"" "$mine" || grep "Target=\"$key\"" unraid-template.xml
  done)
  if [ -n "$missing" ]; then
    echo "Adding new settings to your memebot template..."
    cp "$mine" template-backup.xml.old
    missing="$missing" webui=$(grep '<WebUI>' unraid-template.xml) awk '
      /<WebUI\/>|<WebUI><\/WebUI>/ { print ENVIRON["webui"]; next }
      /<\/Container>/ { print ENVIRON["missing"] }
      { print }' "$mine" > "$mine.new"
    mv "$mine.new" "$mine"
  fi
else
  cp unraid-template.xml "$mine"
fi
# With the Nvidia Driver plugin installed, let the container use the card. It only
# does so once the "NVIDIA GPU" setting is filled in.
if docker info 2>/dev/null | grep -qi 'runtimes:.*nvidia' && ! grep -q '<ExtraParams>.*--runtime=nvidia' "$mine"; then
  echo "Found the Nvidia Driver plugin; adding --runtime=nvidia to the template."
  sed -i 's/<ExtraParams>/<ExtraParams>--runtime=nvidia /' "$mine"
fi

# So a stray "docker compose up" can't start a second bot.
if [ -f docker-compose.yml ]; then mv docker-compose.yml docker-compose.yml.old; fi

echo
echo "Done. In Unraid, on the Docker tab:"
echo "  New install: Add Container > Template: memebot > Apply"
echo "  Updating:    click memebot > Edit > Apply"
