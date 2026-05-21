// backend/routes/auth.js
// Authentication routes — login, logout, session check, password change.

import { Router } from 'express';
import bcrypt     from 'bcryptjs';
import { findUserByUsername, findUserByEmail, addAuditLog, pool } from '../db/index.js';

const router = Router();

// ═══════════════════════════════════════════════════
// POST /api/login
// Accepts email address or username as the login credential.
// Email is the standard login for end users; username fallback
// supports internal tooling and legacy integrations.
// ═══════════════════════════════════════════════════

router.post('/login', async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password)
    return res.status(400).json({ error: 'Email and password are required' });

  // Look up by email first, fall back to username for backward compatibility
  const isEmail = username.trim().includes('@');
  const user    = isEmail
    ? await findUserByEmail(username.trim())
    : await findUserByUsername(username.trim());

  // Identical error message for "not found" vs "wrong password"
  // — prevents credential enumeration attacks
  if (!user || !(await bcrypt.compare(password, user.password_hash)))
    return res.status(401).json({ error: 'Invalid credentials' });

  if (!user.is_active)
    return res.status(403).json({ error: 'Account is deactivated — contact your administrator' });

  // Store minimal session data — never store password hash or sensitive fields
  req.session.user = {
    username:      user.username,
    role:          user.role,
    identityLabel: user.identity_label,
    organization:  user.organization || null,
    hospitalId:    user.hospital_id  || null,
  };

  // Audit log uses internal username, not the email credential
  await addAuditLog({ actor: user.username, action: 'LOGIN', target: user.username });

  res.json({
    username:     user.username,
    role:         user.role,
    organization: user.organization || null,
    hospitalId:   user.hospital_id  || null,
  });
});

// ═══════════════════════════════════════════════════
// GET /api/me
// Returns current session user — called on app load to restore session
// ═══════════════════════════════════════════════════

router.get('/me', (req, res) => {
  if (!req.session?.user) return res.status(401).json({ error: 'Not authenticated' });
  res.json(req.session.user);
});

// ═══════════════════════════════════════════════════
// POST /api/logout
// ═══════════════════════════════════════════════════

router.post('/logout', (req, res) => {
  const username = req.session?.user?.username;
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    if (username) addAuditLog({ actor: username, action: 'LOGOUT', target: username });
    res.json({ message: 'Logged out' });
  });
});

// ═══════════════════════════════════════════════════
// POST /api/change-password
// Requires current password to prevent unauthorized changes
// if a session is inadvertently left open.
// ═══════════════════════════════════════════════════

router.post('/change-password', async (req, res) => {
  if (!req.session?.user) return res.status(401).json({ error: 'Not logged in' });

  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword)
    return res.status(400).json({ error: 'currentPassword and newPassword required' });
  if (newPassword.length < 8)
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  if (currentPassword === newPassword)
    return res.status(400).json({ error: 'New password must differ from current password' });

  try {
    const { rows } = await pool.query(
      'SELECT password_hash FROM users WHERE username = $1',
      [req.session.user.username]
    );
    if (!rows[0]) return res.status(404).json({ error: 'User not found' });

    if (!(await bcrypt.compare(currentPassword, rows[0].password_hash)))
      return res.status(401).json({ error: 'Current password is incorrect' });

    const newHash = await bcrypt.hash(newPassword, 12);
    await pool.query(
      'UPDATE users SET password_hash = $1, updated_at = NOW() WHERE username = $2',
      [newHash, req.session.user.username]
    );

    await addAuditLog({
      actor:  req.session.user.username,
      action: 'CHANGE_PASSWORD',
      target: req.session.user.username,
    });

    res.json({ success: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

export default router;
