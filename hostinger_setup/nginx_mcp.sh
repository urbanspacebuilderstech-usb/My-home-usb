#!/bin/bash
# Send the MCP connector's OAuth discovery URLs to the backend.
#
# AI apps look for /.well-known/oauth-* at the root of the domain. Without
# this, nginx answers them with the React index.html and signing in fails.
#
# Run by the deploy workflow. Adds one `include` line above `location /api` in
# the site's nginx file, tests with `nginx -t`, and puts the old file back if
# nginx rejects it. Does nothing once the line is there. Always exits 0: this
# must not fail a deploy.
NGINX_DIR=${NGINX_DIR:-/etc/nginx}
SNIPPET="$NGINX_DIR/snippets/myhomeusb-mcp.conf"
BACKUP_DIR="$NGINX_DIR/myhomeusb-backups"

command -v nginx >/dev/null 2>&1 || { echo "nginx_mcp: nginx not found, skipping"; exit 0; }

SITE=""
for f in "$NGINX_DIR"/sites-enabled/* "$NGINX_DIR"/conf.d/*.conf; do
  [ -f "$f" ] || continue
  if grep -qE 'server_name[^;]*myhomeusb\.com' "$f" && grep -qE '^[[:space:]]*location /api/?[[:space:]]*\{' "$f"; then
    SITE=$(readlink -f "$f")
    break
  fi
done
[ -n "$SITE" ] || { echo "nginx_mcp: site file not found, skipping (see the snippet in this script)"; exit 0; }

mkdir -p "$NGINX_DIR/snippets" "$BACKUP_DIR"
OLD_SNIPPET=$(cat "$SNIPPET" 2>/dev/null)
cat > "$SNIPPET" <<'NGINX'
# Managed by hostinger_setup/nginx_mcp.sh (deploy workflow). Edits are overwritten.
location ^~ /.well-known/oauth-authorization-server {
    proxy_pass http://127.0.0.1:8001/api/mcp-auth/wk/authorization-server;
    proxy_set_header Host $host;
}
location ^~ /.well-known/oauth-protected-resource {
    proxy_pass http://127.0.0.1:8001/api/mcp-auth/wk/protected-resource;
    proxy_set_header Host $host;
}
NGINX

BACKUP=""
if ! grep -qF "$SNIPPET" "$SITE"; then
  BACKUP="$BACKUP_DIR/$(basename "$SITE").$(date +%Y%m%d%H%M%S)"
  cp -p "$SITE" "$BACKUP"
  awk -v inc="    include $SNIPPET;" \
    '/^[[:space:]]*location \/api\/?[[:space:]]*\{/ { print inc } { print }' "$BACKUP" > "$SITE"
elif [ "$OLD_SNIPPET" = "$(cat "$SNIPPET")" ]; then
  echo "nginx_mcp: unchanged"
  exit 0
fi

if nginx -t >/dev/null 2>&1; then
  systemctl reload nginx 2>/dev/null || nginx -s reload
  echo "nginx_mcp: applied to $SITE, nginx reloaded"
else
  nginx -t 2>&1 | tail -3
  [ -n "$BACKUP" ] && cat "$BACKUP" > "$SITE"
  [ -z "$BACKUP" ] && printf '%s\n' "$OLD_SNIPPET" > "$SNIPPET"
  echo "nginx_mcp: nginx rejected the change, old config restored"
fi
exit 0
