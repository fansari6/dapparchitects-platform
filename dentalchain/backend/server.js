// DentalChain Backend Server
// Dental implant traceability on Hyperledger Fabric 2.5
import express        from 'express';
import session        from 'express-session';
import cors           from 'cors';
import pg             from 'pg';
import connectPgSimple from 'connect-pg-simple';

const app  = express();
const PORT = process.env.PORT || 4001;

const { Pool } = pg;
export const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT || '5433'),
  database: process.env.DB_NAME     || 'dental_chain',
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD || '',
  max: 10,
  idleTimeoutMillis: 30000,
});

const PgSession = connectPgSimple(session);

app.use(cors({ origin: process.env.FRONTEND_URL || 'http://localhost:5174', credentials: true }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(session({
  store: new PgSession({ pool, tableName: 'session' }),
  secret:            process.env.SESSION_SECRET || 'dental-dev-secret',
  resave:            false,
  saveUninitialized: false,
  cookie: { httpOnly: true, secure: false, maxAge: 8 * 60 * 60 * 1000, sameSite: 'lax' },
}));

// Health check
app.get('/health', (req, res) => res.json({ status: 'ok', app: 'DentalChain', version: '1.0.0' }));

// TODO: import dental routes
// import authRoutes    from './routes/auth.js';
// import dentalRoutes  from './routes/dental.js';
// app.use('/api', authRoutes);
// app.use('/api', dentalRoutes);

export default app;

async function start() {
  try {
    console.log('🦷 DentalChain backend starting...');
    console.log(`✅ Server running on port ${PORT}`);
    app.listen(PORT);
  } catch (err) {
    console.error('Failed to start:', err);
    process.exit(1);
  }
}

if (process.env.NODE_ENV !== 'test') { start(); }
