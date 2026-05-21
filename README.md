# DApp Architects — Implant Traceability Platform

Monorepo for blockchain-based implant traceability products.

## Products

| Product | Description | Port | Status |
|---|---|---|---|
| ImplantChain | Surgical implant traceability | 4000 / 5173 | ✅ Live |
| DentalChain  | Dental implant traceability  | 4001 / 5174 | 🚧 In Development |

## Structure
dapparchitects-platform/
├── core/
│   ├── backend-shared/    ← Shared auth, db, email, middleware
│   ├── chaincode-base/    ← Base smart contract (BaseContract)
│   ├── frontend-shared/   ← Shared React components
│   └── fabric/            ← Network config and gateway
├── implantchain/
│   ├── backend/           ← Express API (port 4000)
│   ├── frontend/          ← React UI (port 5173)
│   └── chaincode/         ← ImplantContract extends BaseContract
└── dentalchain/
├── backend/           ← Express API (port 4001)
├── frontend/          ← React UI (port 5174)
└── chaincode/         ← DentalContract extends BaseContract

## Running

```bash
# ImplantChain
cd implantchain/backend && npm start
cd implantchain/frontend && npm run dev

# DentalChain
cd dentalchain/backend && npm start
cd dentalchain/frontend && npm run dev
```

## Live
- ImplantChain: https://implantchain.dapparchitects.com
- DentalChain:  https://dentalchain.dapparchitects.com (coming soon)
