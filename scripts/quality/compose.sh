#!/usr/bin/env bash
# Render without local operator credentials, inherited profiles or registry access.
set -euo pipefail
render() {
  env -i HOME="$HOME" PATH="$PATH" POSTGRES_PASSWORD=fixture AUTHZED_TOKEN=fixture \
    AUTHZED_DATABASE_PASSWORD=fixture HUB_IMAGE=example.invalid/hub:ci \
    TAXONOMY_IMAGE=example.invalid/taxonomy:ci \
    docker compose --env-file /dev/null -f "$file" "$@" config --format json
}

for file in docker/docker-compose.yml docker-compose.dev.yml; do
  render | jq -e '.services | has("cube") and ([keys[] | select(startswith("hub") or . == "taxonomy")] | length == 0)'
  for profile in hub taxonomy; do
    render --profile "$profile" | jq -e --arg profile "$profile" '
      .services as $s |
      all("hub", "hub-worker", "hub-migrate"; $s[.].image == "example.invalid/hub:ci") and
      (if $profile == "taxonomy" then $s.taxonomy.image == "example.invalid/taxonomy:ci"
      else ($s | has("taxonomy") | not) end)'
  done
done
file=docker/docker-compose.yml
render | jq -e '
  .services as $s |
  $s["formbricks-migrate"].image == "ghcr.io/archivv-nptel/fmgmake:latest" and
  $s["formbricks-migrate"].build.dockerfile == "apps/web/Dockerfile" and
  $s.formbricks.image == $s["formbricks-migrate"].image and
  $s.cube.image == "ghcr.io/archivv-nptel/fmgmake-cube:latest" and
  ($s.cube.build.context | endswith("/docker/cube-image"))'
