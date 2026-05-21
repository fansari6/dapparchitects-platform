# @dapparchitects/backend-shared

Shared backend utilities used by both ImplantChain and DentalChain.

## Contents

| File | Description |
|---|---|
| `db/db.js` | PostgreSQL pool + shared queries (users, audit, hospitals) |
| `email/email.js` | SendGrid email service + templates |
| `email/emailCron.js` | MDR reminder cron job |
| `middleware/auth.js` | requireAuth, requireRole middleware |
| `fabric/` (in core/fabric) | Hyperledger Fabric gateway |

## Usage

```js
// In implantchain or dentalchain backend
import { requireAuth, requireRole } from '../../core/backend-shared/middleware/auth.js';
import { sendEmail, recallAlertTemplate } from '../../core/backend-shared/email/email.js';
```

## Rules
- Only add code here if BOTH apps need it
- Surgical-specific queries stay in implantchain/backend/db/
- Dental-specific queries stay in dentalchain/backend/db/
