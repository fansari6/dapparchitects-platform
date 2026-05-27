#!/bin/bash
# ============================================================
# DApp Architects — Local Development Startup Script
# Starts Fabric network + ImplantChain + DentalChain
#
# Usage:
#   ./start-local.sh          # smart start
#   ./start-local.sh --stop   # stop backends only
#   ./start-local.sh --reset  # full teardown + rebuild
# ============================================================

RED='\033[0;31m'; GREEN='\033[0;32m'; CYAN='\033[0;36m'; YELLOW='\033[1;33m'; NC='\033[0m'
ok()   { echo -e "${GREEN}  ✅ $1${NC}"; }
fail() { echo -e "${RED}  ❌ $1${NC}"; exit 1; }
info() { echo -e "${CYAN}── $1 ──${NC}"; }
warn() { echo -e "${YELLOW}  ⚠ $1${NC}"; }

FABRIC_DIR="$HOME/Desktop/hyperledger-fabric-network/fabric-samples"
TEST_NETWORK="$FABRIC_DIR/test-network"
IMPLANT_BACKEND="$HOME/Desktop/3-Blockchain-Projects/Latest-4-29-2026/implant-chain/backend"
IMPLANT_CHAINCODE="$HOME/Desktop/3-Blockchain-Projects/Latest-4-29-2026/implant-chain/chaincode"
DENTAL_BACKEND="$HOME/Desktop/3-Blockchain-Projects/Latest-4-29-2026/dental-chain/backend"
DENTAL_CHAINCODE="$HOME/Desktop/3-Blockchain-Projects/Latest-4-29-2026/dental-chain/chaincode"

export PATH=$PATH:$FABRIC_DIR/bin
export FABRIC_CFG_PATH=$FABRIC_DIR/config

echo ""
echo "════════════════════════════════════════════════════════"
echo "  DApp Architects — Local Dev Startup"
echo "════════════════════════════════════════════════════════"
echo ""

# ── --stop ────────────────────────────────────────────────────
if [ "$1" == "--stop" ]; then
  info "Stopping backends"
  pkill -f "node server.js" 2>/dev/null && ok "Node servers stopped" || warn "No servers running"
  lsof -ti :4000 | xargs kill -9 2>/dev/null || true
  lsof -ti :4001 | xargs kill -9 2>/dev/null || true
  echo ""; echo "  Fabric left running (data preserved)."; echo ""
  exit 0
fi

# ── --reset ───────────────────────────────────────────────────
if [ "$1" == "--reset" ]; then
  warn "RESET: tearing down everything"
  pkill -f "node server.js" 2>/dev/null || true
  lsof -ti :4000 | xargs kill -9 2>/dev/null || true
  lsof -ti :4001 | xargs kill -9 2>/dev/null || true
  cd "$TEST_NETWORK" && ./network.sh down
  ok "Network torn down"
  echo ""
fi

# ── Step 1: Docker ────────────────────────────────────────────
info "Step 1: Checking Docker"
docker info > /dev/null 2>&1 || fail "Docker not running — start Docker Desktop first"
ok "Docker running"

# ── Step 2: Kill zombie processes ─────────────────────────────
info "Step 2: Clearing ports"
pkill -f "node server.js" 2>/dev/null && warn "Stopped existing servers" || true
lsof -ti :4000 | xargs kill -9 2>/dev/null || true
lsof -ti :4001 | xargs kill -9 2>/dev/null || true
sleep 2
ok "Ports 4000 and 4001 cleared"

# ── Step 3: Fabric network ────────────────────────────────────
info "Step 3: Checking Fabric network"
cd "$TEST_NETWORK"

PEERS_UP=false
IMPLANT_CC_UP=false
DENTAL_CC_UP=false

if docker ps | grep -q "peer0.org1.example.com"; then
  PEERS_UP=true
  ok "Peers already running"
fi

if docker ps | grep -q "dev-peer0.*implant"; then
  IMPLANT_CC_UP=true
  ok "ImplantChain chaincode container running"
fi

if docker ps | grep -q "dev-peer0.*dental"; then
  DENTAL_CC_UP=true
  ok "DentalChain chaincode container running"
fi

# ── Step 4: Start network if needed ──────────────────────────
if [ "$PEERS_UP" = false ]; then
  info "Step 4: Starting Fabric network"
  ./network.sh up createChannel -c implantchainchannel -ca
  ok "Network up with implantchainchannel"
  ./network.sh createChannel -c dentalchainchannel
  ok "dentalchainchannel created"
  IMPLANT_CC_UP=false
  DENTAL_CC_UP=false
else
  info "Step 4: Network already up"

  # Ensure CA containers are running
  if ! docker ps | grep -q "ca_org1"; then
    warn "CA containers not running — starting them"
    docker-compose -f compose/compose-ca.yaml up -d > /dev/null 2>&1
    sleep 2
    ok "CA containers started"
  else
    ok "CA containers running"
  fi

  # Check channels exist on peer
  export CORE_PEER_TLS_ENABLED=true
  export CORE_PEER_LOCALMSPID=Org1MSP
  export CORE_PEER_TLS_ROOTCERT_FILE="$TEST_NETWORK/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt"
  export CORE_PEER_MSPCONFIGPATH="$TEST_NETWORK/organizations/peerOrganizations/org1.example.com/users/Admin@org1.example.com/msp"
  export CORE_PEER_ADDRESS=localhost:7051

  CHANNELS=$(peer channel list 2>/dev/null | grep -E "implant|dental" || echo "")
  if ! echo "$CHANNELS" | grep -q "implantchainchannel"; then
    warn "implantchainchannel missing — recreating"
    ./network.sh createChannel -c implantchainchannel 2>/dev/null || true
    IMPLANT_CC_UP=false
  fi
  if ! echo "$CHANNELS" | grep -q "dentalchainchannel"; then
    warn "dentalchainchannel missing — recreating"
    ./network.sh createChannel -c dentalchainchannel 2>/dev/null || true
    DENTAL_CC_UP=false
  fi
fi

# ── Step 5: Deploy ImplantChain chaincode ─────────────────────
if [ "$IMPLANT_CC_UP" = false ]; then
  info "Step 5: Deploying ImplantChain chaincode"
  ./network.sh deployCC \
    -ccn implant \
    -ccp "$IMPLANT_CHAINCODE" \
    -ccl javascript \
    -c implantchainchannel > /tmp/implant-deploy.log 2>&1 \
    && ok "ImplantChain chaincode deployed" \
    || warn "ImplantChain deploy failed — check /tmp/implant-deploy.log"
else
  info "Step 5: ImplantChain chaincode already running — skipping"
fi

# ── Step 6: Deploy DentalChain chaincode ──────────────────────
if [ "$DENTAL_CC_UP" = false ]; then
  info "Step 6: Deploying DentalChain chaincode"
  ./network.sh deployCC \
    -ccn dental \
    -ccp "$DENTAL_CHAINCODE" \
    -ccl javascript \
    -c dentalchainchannel > /tmp/dental-deploy.log 2>&1 \
    && ok "DentalChain chaincode deployed" \
    || warn "DentalChain deploy failed — check /tmp/dental-deploy.log"
else
  info "Step 6: DentalChain chaincode already running — skipping"
fi

# ── Step 7: Start ImplantChain backend ────────────────────────
info "Step 7: Starting ImplantChain backend"
cd "$IMPLANT_BACKEND"
node server.js > /tmp/implant-backend.log 2>&1 &
sleep 3
curl -s http://localhost:4000/health | grep -q "ok" \
  && ok "ImplantChain backend on port 4000" \
  || fail "ImplantChain backend failed — check /tmp/implant-backend.log"

# ── Step 8: Start DentalChain backend ─────────────────────────
info "Step 8: Starting DentalChain backend"
cd "$DENTAL_BACKEND"
node server.js > /tmp/dental-backend.log 2>&1 &
sleep 3
curl -s http://localhost:4001/health | grep -q "ok" \
  && ok "DentalChain backend on port 4001" \
  || fail "DentalChain backend failed — check /tmp/dental-backend.log"

# ── Summary ───────────────────────────────────────────────────
echo ""
echo "════════════════════════════════════════════════════════"
echo -e "  ${GREEN}✅ All services running${NC}"
echo ""
echo "  ImplantChain API  →  http://localhost:4000"
echo "  DentalChain API   →  http://localhost:4001"
echo ""
echo "  Frontends:"
echo "    cd .../implant-chain/frontend && npm run dev"
echo "    cd .../dental-chain/frontend  && npm run dev"
echo ""
echo "  Logs:"
echo "    tail -f /tmp/implant-backend.log"
echo "    tail -f /tmp/dental-backend.log"
echo ""
echo "  Commands:"
echo "    ./start-local.sh --stop   # stop backends only"
echo "    ./start-local.sh --reset  # full reset"
echo "════════════════════════════════════════════════════════"
echo ""
