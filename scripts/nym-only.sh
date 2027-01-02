#!/usr/bin/env bash
# Shuts one container in a network that reaches the wallet's page, the Nym directory and Nym's entry gateways, and nothing
# else. The rules sit outside the container, so nothing that runs in it can change them.
#
#   sudo scripts/nym-only.sh on <container address> <page host> <nodes.txt>   nodes.txt: one Nym node address per line
#   sudo scripts/nym-only.sh refused    packets turned back since `on`
#   sudo scripts/nym-only.sh off <container address>
set -euo pipefail
CHAIN=NYM-ONLY
RESOLVER=1.1.1.1

addresses() { getent ahostsv4 "$1" | awk '{print $1}' | sort -u; }

case "${1:-}" in
  on)
    own="$2"; page="$3"; nodes="$4"
    test -s "$nodes"
    ipset create page-host hash:ip; ipset create nym-directory hash:ip; ipset create nym-nodes hash:ip maxelem 65536
    addresses "$page" | xargs -n1 ipset add -exist page-host
    addresses validator.nymtech.net | xargs -n1 ipset add -exist nym-directory
    sed 's/^/add -exist nym-nodes /' "$nodes" | ipset restore
    iptables -N "$CHAIN"
    iptables -A "$CHAIN" -p udp -d "$RESOLVER" --dport 53 -j RETURN
    iptables -A "$CHAIN" -p tcp --dport 443 -m set --match-set page-host dst -j RETURN
    iptables -A "$CHAIN" -p tcp --dport 443 -m set --match-set nym-directory dst -j RETURN
    # Port 9001 is where an entry gateway takes its clients, and only the nodes in Nym's own directory count.
    iptables -A "$CHAIN" -p tcp --dport 9001 -m set --match-set nym-nodes dst -j RETURN
    iptables -A "$CHAIN" -j REJECT
    iptables -I DOCKER-USER -s "$own" -j "$CHAIN"
    ;;
  refused)
    iptables -L "$CHAIN" -v -n -x | awk '$3 == "REJECT" {print $1}'
    ;;
  off)
    iptables -D DOCKER-USER -s "$2" -j "$CHAIN"
    iptables -F "$CHAIN"; iptables -X "$CHAIN"
    ipset destroy page-host; ipset destroy nym-directory; ipset destroy nym-nodes
    ;;
  *)
    sed -n '2,8p' "$0"; exit 1
    ;;
esac
