#!/bin/sh
# Use the firewall backend the host's Docker daemon already uses: rules written through
# the other backend sit in a table Docker and the kernel's active ruleset never inspect.
# Fail loudly if neither backend has DOCKER-USER (e.g. Docker native nftables backend).
set -eu
has_docker_user() { "$1" -L DOCKER-USER -n >/dev/null 2>&1; }
count() { "$1" 2>/dev/null | grep -c '^-' || true; }
if has_docker_user iptables-nft && ! has_docker_user iptables-legacy; then
  mode=nft
elif has_docker_user iptables-legacy && ! has_docker_user iptables-nft; then
  mode=legacy
elif has_docker_user iptables-nft && has_docker_user iptables-legacy; then
  legacy=$(count iptables-legacy-save)
  nft=$(count iptables-nft-save)
  mode=nft
  [ "${legacy:-0}" -gt "${nft:-0}" ] && mode=legacy
else
  echo "rakazo-vpn: neither iptables-nft nor iptables-legacy has a DOCKER-USER chain; Docker nftables firewall-backend is not supported" >&2
  exit 1
fi
mkdir -p /usr/local/rakazo-bin
for tool in iptables iptables-save iptables-restore ip6tables ip6tables-save ip6tables-restore; do
  ln -sf "$(command -v "${tool%%-*}-$mode${tool#"${tool%%-*}"}")" "/usr/local/rakazo-bin/$tool"
done
echo "rakazo-vpn: using the $mode firewall backend" >&2
mkdir -p "$(dirname "$RAKAZO_VPN_PROFILES_DIR")" "$RAKAZO_VPN_PROFILES_DIR"
chmod 700 "$RAKAZO_VPN_PROFILES_DIR"
exec python3 /usr/local/lib/rakazo/rakazo-vpn-manager.py
