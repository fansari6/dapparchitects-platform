// backend/server.js
// Main entry point for the ImplantChain backend.
// Initializes the database, configures middleware, mounts routes, and starts the server.

import 'dotenv/config';
import express           from 'express';
import session           from 'express-session';
import connectPgSimple   from 'connect-pg-simple';
import cors              from 'cors';
import { pool, initDb }  from './db/index.js';
import authRoutes        from './routes/auth.js';
import adminRoutes       from './routes/admin.js';
import businessRoutes    from './routes/business.js';
import deviceRoutes      from './routes/devices.js';
import { startEmailCron} from './services/emailCron.js';

const app  = express();
const PORT = process.env.PORT || 4000;

// ─── Trust proxy ──────────────────────────────────────────────────
// Required when running behind nginx — allows Express to read
// X-Forwarded-Proto, X-Real-IP, etc. from the reverse proxy
app.set('trust proxy', 1);

// ─── CORS ─────────────────────────────────────────────────────────
// Support comma-separated list of allowed origins in FRONTEND_ORIGIN
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
const allowedOrigins  = FRONTEND_ORIGIN.split(',').map(o => o.trim());

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (curl, Postman, mobile apps)
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error(`CORS: origin '${origin}' not allowed`));
  },
  credentials: true,  // required for session cookies to work
}));

// ─── Body parsing ─────────────────────────────────────────────────
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// ─── Sessions ─────────────────────────────────────────────────────
const PgSession = connectPgSimple(session);

if (process.env.NODE_ENV === 'production' && !process.env.SESSION_SECRET) {
  console.error('❌ FATAL: SESSION_SECRET must be set in production');
  process.exit(1);
}

app.use(session({
  store: new PgSession({
    pool,
    tableName: 'session',
  }),
  secret:            process.env.SESSION_SECRET || 'dev-secret-change-in-production',
  resave:            false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure:   false,   // nginx handles HTTPS termination — keep false here
    maxAge:   8 * 60 * 60 * 1000,  // 8 hours
    sameSite: 'lax',   // lax required for API fetch calls to work
  },
}));

// ─── Routes ───────────────────────────────────────────────────────
app.use('/api',        authRoutes);
app.use('/api/admin',  adminRoutes);
app.use('/api',        businessRoutes);
app.use('/api',        deviceRoutes);

// ─── Health check ─────────────────────────────────────────────────
app.get('/health', async (_, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', db: 'connected', timestamp: new Date().toISOString() });
  } catch (err) {
    res.status(503).json({ status: 'degraded', db: 'disconnected', error: err.message });
  }
});

// ─── Global error handler ─────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('Unhandled error:', err.message || err);
  res.status(500).json({ error: 'Internal server error' });
});

// ─── Start ────────────────────────────────────────────────────────
async function start() {
  try {
    await initDb();
    startEmailCron();

    const server = app.listen(PORT, () => {
      console.log(`🚀 Backend running on http://localhost:${PORT}`);
      console.log(`   Accepting requests from: ${allowedOrigins.join(', ')}`);
    });

    // ─── Graceful shutdown ────────────────────────────────────────
    const shutdown = async (signal) => {
      console.log(`\n${signal} received — shutting down gracefully`);
      server.close(async () => {
        console.log('HTTP server closed');
        await pool.end();
        console.log('Database pool closed');
        process.exit(0);
      });
      setTimeout(() => {
        console.error('Forced shutdown after timeout');
        process.exit(1);
      }, 10_000);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT',  () => shutdown('SIGINT'));

  } catch (err) {
    console.error('Failed to start:', err);
    process.exit(1);
  }
}

// Export app for integration tests (without starting the server)
export default app;

// Only start the server when not in test environment
if (process.env.NODE_ENV !== 'test') {
  start();
}
