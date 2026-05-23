#!/bin/bash
# ============================================================
# DApp Architects — Local Development Startup Script
# Starts Fabric network + ImplantChain + DentalChain
#
# Usage:
#   ./start-local.sh          # smart start (skips if already up)
#   ./start-local.sh --reset  # tear down and rebuild from scratch
#   ./start-local.sh --stop   # stop everything
# ============================================================

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
YELLOW='\033[1;33m'
NC='\033[0m'

ok()   { echo -e "${GREEN}  ✅ $1${NC}"; }
fail() { echo -e "${RED}  ❌ $1${NC}"; exit 1; }
info() { echo -e "${CYAN}── $1 ──${NC}"; }
warn() { echo -e "${YELLOW}  ⚠ $1${NC}"; }

# ── Paths ─────────────────────────────────────────────────────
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

# ── Handle --stop flag ─────────────────────────────────────────
if [ "$1" == "--stop" ]; then
    info "Stopping all services"
    pkill -f "node server.js" 2>/dev/null && ok "Node servers stopped" || warn "No Node servers running"
    echo ""
    echo "  Fabric network left running (data preserved)."
    echo "  To also stop Fabric: cd $TEST_NETWORK && ./network.sh down"
    echo ""
    exit 0
fi

# ── Handle --reset flag ────────────────────────────────────────
if [ "$1" == "--reset" ]; then
    warn "RESET: tearing down Fabric network and all data"
    pkill -f "node server.js" 2>/dev/null || true
    cd "$TEST_NETWORK"
    ./network.sh down
    ok "Network torn down — restarting from scratch"
    echo ""
fi

# ── Step 1: Check Docker ───────────────────────────────────────
info "Step 1: Checking Docker"
if ! docker info > /dev/null 2>&1; then
    fail "Docker is not running. Please start Docker Desktop first."
fi
ok "Docker is running"

# ── Step 2: Kill existing backends ────────────────────────────
info "Step 2: Stopping existing Node servers"
pkill -f "node server.js" 2>/dev/null && warn "Stopped existing servers" || ok "No servers to stop"
# Also kill anything holding ports 4000/4001
lsof -ti :4000 | xargs kill -9 2>/dev/null || true
lsof -ti :4001 | xargs kill -9 2>/dev/null || true
sleep 2

# ── Step 3: Check Fabric network state ────────────────────────
info "Step 3: Checking Fabric network"
cd "$TEST_NETWORK"

PEERS_UP=false
IMPLANT_CC_UP=false
DENTAL_CC_UP=false

if docker ps | grep -q "peer0.org1.example.com"; then
    PEERS_UP=true
    ok "Peers already running"
else
    ok "Peers not running — will start"
fi

if docker ps | grep -q "dev-peer0.*implant"; then
    IMPLANT_CC_UP=true
    ok "ImplantChain chaincode container running"
fi

if docker ps | grep -q "dev-peer0.*dental"; then
    DENTAL_CC_UP=true
    ok "DentalChain chaincode container running"
fi

# ── Step 4: Start network if needed ───────────────────────────
if [ "$PEERS_UP" = false ]; then
    info "Step 4: Starting Fabric network"
    ./network.sh up createChannel -c implantchainchannel -ca
    ok "implantchainchannel created"
    ./network.sh createChannel -c dentalchainchannel
    ok "dentalchainchannel created"
    # Force chaincode deployment since network is fresh
    IMPLANT_CC_UP=false
    DENTAL_CC_UP=false

    # Bootstrap identities for both projects
    info "Step 4b: Bootstrapping Fabric identities"
    IMPLANT_SCRIPTS="$HOME/Desktop/3-Blockchain-Projects/Latest-4-29-2026/implant-chain/backend/scripts"
    DENTAL_SCRIPTS="$HOME/Desktop/3-Blockchain-Projects/Latest-4-29-2026/dental-chain/backend/scripts"
    bash "$IMPLANT_SCRIPTS/bootstrap-identities.sh" > /tmp/implant-bootstrap.log 2>&1 && ok "ImplantChain identities bootstrapped" || warn "ImplantChain bootstrap failed — check /tmp/implant-bootstrap.log"
    bash "$DENTAL_SCRIPTS/bootstrap-identities.sh"  > /tmp/dental-bootstrap.log  2>&1 && ok "DentalChain identities bootstrapped"  || warn "DentalChain bootstrap failed — check /tmp/dental-bootstrap.log" 
else
    info "Step 4: Fabric network already up — skipping"

    # Check if channels exist on the peer
    export CORE_PEER_TLS_ENABLED=true
    export CORE_PEER_LOCALMSPID=Org1MSP
    export CORE_PEER_TLS_ROOTCERT_FILE="$TEST_NETWORK/organizations/peerOrganizations/org1.example.com/peers/peer0.org1.example.com/tls/ca.crt"
    export CORE_PEER_MSPCONFIGPATH="$TEST_NETWORK/organizations/peerOrganizations/org1.example.com/users/Admin@org1.example.com/msp"
    export CORE_PEER_ADDRESS=localhost:7051

    CHANNELS=$(peer channel list 2>/dev/null | grep -E "implant|dental" || echo "")
    if ! echo "$CHANNELS" | grep -q "implantchainchannel"; then
        warn "implantchainchannel missing — recreating"
        ./network.sh createChannel -c implantchainchannel
        IMPLANT_CC_UP=false
    fi
    if ! echo "$CHANNELS" | grep -q "dentalchainchannel"; then
        warn "dentalchainchannel missing — recreating"
        ./network.sh createChannel -c dentalchainchannel
        DENTAL_CC_UP=false
    fi
fi

# ── Step 5: Deploy ImplantChain chaincode if needed ───────────
if [ "$IMPLANT_CC_UP" = false ]; then
    info "Step 5: Deploying ImplantChain chaincode"
    ./network.sh deployCC \
      -ccn implant \
      -ccp "$IMPLANT_CHAINCODE" \
      -ccl javascript \
      -c implantchainchannel > /tmp/implant-deploy.log 2>&1
    ok "ImplantChain chaincode deployed"
else
    info "Step 5: ImplantChain chaincode already running — skipping"
fi

# ── Step 6: Deploy DentalChain chaincode if needed ────────────
if [ "$DENTAL_CC_UP" = false ]; then
    info "Step 6: Deploying DentalChain chaincode"
    ./network.sh deployCC \
      -ccn dental \
      -ccp "$DENTAL_CHAINCODE" \
      -ccl javascript \
      -c dentalchainchannel > /tmp/dental-deploy.log 2>&1
    ok "DentalChain chaincode deployed"
else
    info "Step 6: DentalChain chaincode already running — skipping"
fi

# ── Step 7: Start ImplantChain backend ────────────────────────
info "Step 7: Starting ImplantChain backend"
cd "$IMPLANT_BACKEND"
node server.js > /tmp/implant-backend.log 2>&1 &
IMPLANT_PID=$!
sleep 3

if curl -s http://localhost:4000/health | grep -q "ok"; then
    ok "ImplantChain backend on port 4000 (PID: $IMPLANT_PID)"
else
    fail "ImplantChain backend failed. Check: tail -f /tmp/implant-backend.log"
fi

# ── Step 8: Start DentalChain backend ─────────────────────────
info "Step 8: Starting DentalChain backend"
cd "$DENTAL_BACKEND"

node server.js > /tmp/dental-backend.log 2>&1 &
DENTAL_PID=$!
sleep 3

if curl -s http://localhost:4001/health | grep -q "ok"; then
    ok "DentalChain backend on port 4001 (PID: $DENTAL_PID)"
else
    fail "DentalChain backend failed. Check: tail -f /tmp/dental-backend.log"
fi

# ── Summary ───────────────────────────────────────────────────
echo ""
echo "════════════════════════════════════════════════════════"
echo -e "  ${GREEN}✅ All services running${NC}"
echo ""
echo "  ImplantChain API  →  http://localhost:4000"
echo "  DentalChain API   →  http://localhost:4001"
echo ""
echo "  Start frontends (in separate terminals):"
echo "    ImplantChain:  cd .../implant-chain/frontend && npm run dev"
echo "    DentalChain:   cd .../dental-chain/frontend  && npm run dev"
echo ""
echo "  View logs:"
echo "    tail -f /tmp/implant-backend.log"
echo "    tail -f /tmp/dental-backend.log"
echo ""
echo "  Stop backends only:"
echo "    ./start-local.sh --stop"
echo ""
echo "  Full reset (wipes blockchain data):"
echo "    ./start-local.sh --reset"
echo "════════════════════════════════════════════════════════"
echo ""
