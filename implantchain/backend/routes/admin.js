// backend/routes/admin.js
import { Router }        from 'express';
import bcrypt            from 'bcryptjs';
import { execFile }      from 'node:child_process';
import { promisify }     from 'node:util';
import * as path         from 'node:path';
import { requireRole, requireAuth } from '../middleware/auth.js';
import { evaluateTransaction }      from '../fabric/gateway.js';
import {
  getAllUsers, createUser, setUserActive, updateUserFullName,
  addAuditLog, getAuditLog, getAuditActions, findUserByUsername,
  getOrganizations, createOrganization, updateOrganization, deleteOrganization,
  getHospitals, createHospital, updateHospital, deleteHospital,
  getSurgeons, createSurgeon, updateSurgeon, deleteSurgeon, setSurgeonActive,
  getLookupValues, getAllLookupValues, upsertLookupValue, deleteLookupValue,
  getRepHospitals, setRepHospitals, pool,
  getUsersWithEmail, getIPOfficerEmails, getEmailLog, setUserEmail,
} from '../db/index.js';
import { sendEmail, logEmail, testEmailTemplate, welcomeTemplate } from '../services/email.js';

const actor    = (req) => req.session.user.username;
const identity = (req) => req.session.user.identityLabel || req.session.user.username;

const execFileAsync = promisify(execFile);
const router        = Router();
const SCRIPTS_DIR   = process.env.SCRIPTS_DIR;

const VALID_ROLES = [
  'government', 'manufacturer', 'distributor',
  'supply_chain', 'nurse', 'infection_prevention', 'surgeon',
];
const VALID_ORG_TYPES = ['manufacturer', 'distributor', 'other'];

// ═══════════════════════════════════════════════════
// USERS
// ═══════════════════════════════════════════════════

router.get('/users', requireRole('admin'), async (req, res) => {
  try { res.json(await getAllUsers()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/users', requireRole('admin'), async (req, res) => {
  const { username, password, role, organization, hospitalId } = req.body;

  if (!username || !password || !role)
    return res.status(400).json({ error: 'username, password, and role are required' });
  if (!VALID_ROLES.includes(role))
    return res.status(400).json({ error: `role must be one of: ${VALID_ROLES.join(', ')}` });
  if (!/^[a-zA-Z0-9_-]+$/.test(username))
    return res.status(400).json({ error: 'username may only contain letters, numbers, hyphens, and underscores' });
  if (password.length < 8)
    return res.status(400).json({ error: 'password must be at least 8 characters' });
  if (['supply_chain', 'nurse'].includes(role) && !hospitalId)
    return res.status(400).json({ error: 'hospitalId is required for supply_chain and nurse roles' });
  if (!SCRIPTS_DIR)
    return res.status(500).json({ error: 'SCRIPTS_DIR environment variable is not set' });

  const existing = await findUserByUsername(username);
  if (existing) return res.status(409).json({ error: 'Username already exists' });

  const identityLabel = username;
  try {
    try {
      await execFileAsync('bash', [path.join(SCRIPTS_DIR, 'register.sh'), identityLabel, role]);
    } catch (regErr) {
      const msg = regErr.stderr || regErr.message || '';
      if (!msg.includes('already registered') && !msg.includes('Error Code: 74')) {
        console.error('Fabric CA registration error:', msg);
        return res.status(500).json({ error: `Fabric CA provisioning failed: ${msg}` });
      }
      console.log(`[admin] Identity '${identityLabel}' already registered — enrolling only.`);
    }
    await execFileAsync('bash', [path.join(SCRIPTS_DIR, 'enroll.sh'), identityLabel]);
  } catch (err) {
    console.error('Fabric CA provisioning error:', err.stderr || err.message);
    return res.status(500).json({ error: `Fabric CA provisioning failed: ${err.stderr || err.message}` });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const { fullName, licenseNumber, npi, specialty, hospitals } = req.body;
  const user = await createUser({
    username, passwordHash, role, identityLabel,
    organization: organization || null,
    hospitalId:   hospitalId   || null,
    fullName:     fullName     || null,
    createdBy:    req.session.user.username,
  });

  // Auto-create surgeon record for surgeon role
  if (role === 'surgeon') {
    try {
      const hospitalArr = hospitals
        ? (Array.isArray(hospitals) ? hospitals : [hospitals])
        : (hospitalId ? [hospitalId] : []);
      await createSurgeon({
        surgeonId: username, fullName: fullName || username,
        licenseNumber: licenseNumber || null, npi: npi || null,
        specialty: specialty || null, hospitals: hospitalArr,
        createdBy: req.session.user.username,
      });
    } catch (surgErr) {
      console.log(`[createUser] Surgeon entry for ${username}:`, surgErr.message);
    }
  }

  await addAuditLog({ actor: req.session.user.username, action: 'CREATE_USER',
    target: username, details: { role, organization, hospitalId } });
  res.status(201).json(user);
});

router.post('/users/:username/deactivate', requireRole('admin'), async (req, res) => {
  try {
    const user = await setUserActive(req.params.username, false);
    if (!user) return res.status(404).json({ error: 'User not found' });
    await addAuditLog({ actor: req.session.user.username, action: 'DEACTIVATE_USER', target: req.params.username });
    res.json(user);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/users/:username/activate', requireRole('admin'), async (req, res) => {
  try {
    const user = await setUserActive(req.params.username, true);
    if (!user) return res.status(404).json({ error: 'User not found' });
    await addAuditLog({ actor: req.session.user.username, action: 'ACTIVATE_USER', target: req.params.username });
    res.json(user);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/users/:username/full-name', requireRole('admin'), async (req, res) => {
  try {
    const { fullName } = req.body;
    const user = await updateUserFullName(req.params.username, fullName);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// REP HOSPITAL ASSIGNMENTS
// ═══════════════════════════════════════════════════

router.get('/rep-hospitals/:username', requireAuth, async (req, res) => {
  const { username } = req.params;
  const caller = req.session.user;
  if (caller.role !== 'admin' && caller.username !== username)
    return res.status(403).json({ error: 'Access denied' });
  try { res.json(await getRepHospitals(username)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/rep-hospitals/:username', requireRole('admin'), async (req, res) => {
  const { username } = req.params;
  const { hospitals } = req.body;
  if (!Array.isArray(hospitals))
    return res.status(400).json({ error: 'hospitals must be an array of hospital names' });
  const user = await findUserByUsername(username);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.role !== 'distributor')
    return res.status(400).json({ error: 'Hospital assignments only apply to distributor users' });
  try {
    const assigned = await setRepHospitals(username, hospitals, req.session.user.username);
    await addAuditLog({ actor: req.session.user.username, action: 'SET_REP_HOSPITALS',
      target: username, details: { hospitals } });
    res.json({ username, hospitals: assigned });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// AUDIT LOG
// ═══════════════════════════════════════════════════

router.get('/audit', requireRole('admin', 'government'), async (req, res) => {
  try {
    const { limit, actor: actorParam, action, search, from, to } = req.query;
    const logs = await getAuditLog({
      limit:  parseInt(limit) || 500,
      actor:  actorParam || '',
      action: action || '',
      search: search || '',
      from:   from   || '',
      to:     to     || '',
    });
    // Government sees only blockchain/regulatory actions
    if (req.session.user.role === 'government') {
      const GOV_ACTIONS = ['REGISTER_DEVICE','ONBOARD_DEVICE','ISSUE_CLEARANCE','REVOKE_CLEARANCE',
        'RECALL_LOT','RECALL_CONSIGNMENT','CREATE_LOT','RELEASE_LOT','UPLOAD_ISO13485','REVOKE_ISO13485',
        'RECORD_IMPLANT','RECORD_EXPLANT','RECORD_ADVERSE_EVENT','BULK_RECALL_NOTIFICATION',
        'RECORD_RECALL_NOTIFICATION','APPROVE_DEVICE_SUBMISSION','APPROVE_ONBOARDING_REQUEST'];
      return res.json(logs.filter(l => GOV_ACTIONS.includes(l.action)));
    }
    res.json(logs);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/audit/actions', requireRole('admin', 'government'), async (req, res) => {
  try { res.json(await getAuditActions()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// EMAIL NOTIFICATIONS
// ═══════════════════════════════════════════════════

router.post('/email/test', requireRole('admin'), async (req, res) => {
  try {
    const { to } = req.body;
    if (!to) return res.status(400).json({ error: 'to email required' });
    const { subject, html } = testEmailTemplate(to);
    await sendEmail({ to, subject, html });
    await logEmail(pool, { recipients:[to], subject, type:'TEST', triggeredBy:actor(req), details:{} });
    res.json({ success:true, message:'Test email sent to '+to });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/email/log', requireRole('admin'), async (req, res) => {
  try { res.json(await getEmailLog(100)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/users/:username/email', requireRole('admin'), async (req, res) => {
  try {
    const { email } = req.body;
    const result = await setUserEmail(req.params.username, email);
    if (!result) return res.status(404).json({ error: 'User not found' });
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.get('/email/users', requireRole('admin'), async (req, res) => {
  try { res.json(await getUsersWithEmail()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// USAGE ANALYTICS
// ═══════════════════════════════════════════════════

router.get('/analytics', requireRole('admin'), async (req, res) => {
  try {
    const { days, from, to } = req.query;
    let startDate, endDate = new Date();
    if (from && to) {
      startDate = new Date(from);
      endDate   = new Date(to + 'T23:59:59');
    } else {
      startDate = new Date(Date.now() - (parseInt(days) || 30) * 86400000);
    }
    const start = startDate.toISOString();
    const end   = endDate.toISOString();

    const [totalActions, activeUsers, dailyActivity, actionBreakdown, topUsers,
           roleBreakdown, perHospital, recentActivity, totalUsers, allTimeActions] =
      await Promise.all([
        pool.query('SELECT COUNT(*) as count FROM audit_log WHERE created_at >= $1 AND created_at <= $2', [start, end]),
        pool.query('SELECT COUNT(DISTINCT actor) as count FROM audit_log WHERE created_at >= $1 AND created_at <= $2', [start, end]),
        pool.query('SELECT DATE(created_at) as day, COUNT(*) as count FROM audit_log WHERE created_at >= $1 AND created_at <= $2 GROUP BY DATE(created_at) ORDER BY day', [start, end]),
        pool.query('SELECT action, COUNT(*) as count FROM audit_log WHERE created_at >= $1 AND created_at <= $2 GROUP BY action ORDER BY count DESC LIMIT 12', [start, end]),
        pool.query('SELECT actor, COUNT(*) as count FROM audit_log WHERE created_at >= $1 AND created_at <= $2 GROUP BY actor ORDER BY count DESC LIMIT 10', [start, end]),
        pool.query(`SELECT CASE
            WHEN action IN ('LOGIN','LOGOUT','CREATE_USER','DEACTIVATE_USER') THEN 'Admin/Auth'
            WHEN action IN ('REGISTER_DEVICE','ONBOARD_DEVICE','APPROVE_DEVICE_SUBMISSION','ISSUE_CLEARANCE','REVOKE_CLEARANCE') THEN 'Government'
            WHEN action IN ('SUBMIT_DEVICE','CREATE_LOT','RELEASE_LOT','UPLOAD_ISO13485') THEN 'Manufacturer'
            WHEN action IN ('CREATE_CONSIGNMENT','RETURN_CONSIGNMENT','TRANSFER_CONSIGNMENT','CREATE_REP_VISIT') THEN 'Distributor'
            WHEN action IN ('RECORD_IMPLANT','RECORD_EXPLANT','RECORD_ADVERSE_EVENT','CREATE_CASE') THEN 'Clinical'
            WHEN action IN ('RECALL_LOT','RECALL_CONSIGNMENT','BULK_RECALL_NOTIFICATION','RECORD_RECALL_NOTIFICATION') THEN 'Recall'
            ELSE 'Other'
          END as category, COUNT(*) as count
          FROM audit_log WHERE created_at >= $1 AND created_at <= $2 GROUP BY category ORDER BY count DESC`, [start, end]),
        pool.query(`SELECT h.name,
            (SELECT COUNT(*) FROM users u WHERE u.hospital_id = h.name) as user_count,
            (SELECT COUNT(*) FROM cases c WHERE c.hospital_id = h.name) as case_count,
            (SELECT COUNT(*) FROM rep_visits v WHERE v.hospital_id = h.name) as visit_count,
            (SELECT COUNT(*) FROM cases c WHERE c.hospital_id = h.name AND c.status='completed') as completed_cases
          FROM hospitals h ORDER BY h.name`, []),
        pool.query('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 25'),
        pool.query('SELECT COUNT(*) as count FROM users WHERE is_active = true'),
        pool.query('SELECT COUNT(*) as count FROM audit_log'),
      ]);

    res.json({
      period: { start, end, days: parseInt(days)||30 },
      summary: {
        totalActions:   parseInt(totalActions.rows[0].count),
        activeUsers:    parseInt(activeUsers.rows[0].count),
        totalUsers:     parseInt(totalUsers.rows[0].count),
        allTimeActions: parseInt(allTimeActions.rows[0].count),
      },
      dailyActivity:   dailyActivity.rows.map(r=>({ day:r.day, count:parseInt(r.count) })),
      actionBreakdown: actionBreakdown.rows.map(r=>({ action:r.action, count:parseInt(r.count) })),
      topUsers:        topUsers.rows.map(r=>({ actor:r.actor, count:parseInt(r.count) })),
      roleBreakdown:   roleBreakdown.rows.map(r=>({ category:r.category, count:parseInt(r.count) })),
      perHospital:     perHospital.rows,
      recentActivity:  recentActivity.rows,
    });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// HOSPITAL ONBOARDING CHECKLIST
// ═══════════════════════════════════════════════════

router.get('/onboarding', requireRole('admin'), async (req, res) => {
  try {
    const { rows: hospitals } = await pool.query('SELECT * FROM hospitals ORDER BY name');
    const { rows: users }     = await pool.query("SELECT username, role, hospital_id FROM users WHERE role IN ('supply_chain','nurse','infection_prevention','surgeon')");
    const { rows: repHosp }   = await pool.query('SELECT * FROM rep_hospitals');
    const { rows: cases }     = await pool.query('SELECT hospital_id, COUNT(*) as count FROM cases GROUP BY hospital_id');
    const { rows: visits }    = await pool.query('SELECT hospital_id, COUNT(*) as count FROM rep_visits GROUP BY hospital_id');

    // Blockchain data — gracefully falls back to empty if unavailable
    let allCons = [], allImplants = [], allClearances = [], allCerts = [];
    try { allCons       = await evaluateTransaction(identity(req), 'getAllConsignments'); } catch {}
    try { allImplants   = await evaluateTransaction(identity(req), 'getAllImplants');    } catch {}
    try { allClearances = await evaluateTransaction(identity(req), 'getAllClearances');  } catch {}
    try { allCerts      = await evaluateTransaction(identity(req), 'getAllISO13485');    } catch {}

    const activeCons  = Array.isArray(allCons)      ? allCons.filter(c=>c.status==='active')  : [];
    const activeClear = Array.isArray(allClearances) ? allClearances.filter(c=>c.status==='active') : [];
    const validCerts  = Array.isArray(allCerts)      ? allCerts.filter(c=>c.status!=='revoked') : [];

    const implantsByHosp = {};
    if (Array.isArray(allImplants)) {
      for (const imp of allImplants) {
        if (!implantsByHosp[imp.hospitalId]) implantsByHosp[imp.hospitalId] = [];
        implantsByHosp[imp.hospitalId].push(imp);
      }
    }

    const casesByHosp  = Object.fromEntries(cases.map(r=>[r.hospital_id, parseInt(r.count)]));
    const visitsByHosp = Object.fromEntries(visits.map(r=>[r.hospital_id, parseInt(r.count)]));

    const result = hospitals.map(h => {
      const hName        = h.name;
      const hospUsers    = users.filter(u => u.hospital_id === hName);
      const hospReps     = repHosp.filter(r => r.hospital_name === hName || r.hospital_id === hName);
      const hospCons     = activeCons.filter(c => c.hospitalId === hName);
      const hospImplants = implantsByHosp[hName] || [];
      const hospCases    = casesByHosp[hName]  || 0;
      const hospVisits   = visitsByHosp[hName] || 0;

      let udiRate = 100;
      if (hospImplants.length > 0) {
        const CRITICAL = ['udiDI','lotNumber','surgeonId','procedureDate','bodyLocation'];
        const compliant = hospImplants.filter(i => CRITICAL.every(k=>i[k]&&i[k]!=='')).length;
        udiRate = Math.round((compliant / hospImplants.length) * 100);
      }

      const checklist = [
        { phase:1, id:'profile',    label:'Hospital profile created',              done:true,                                             link:'/admin',        hint:'Profile exists in system' },
        { phase:1, id:'sc_user',    label:'Supply chain coordinator assigned',     done:hospUsers.some(u=>u.role==='supply_chain'),        link:'/admin',        hint:'Create a supply_chain role user for this hospital' },
        { phase:1, id:'nurse',      label:'OR nurse assigned',                     done:hospUsers.some(u=>u.role==='nurse'),               link:'/admin',        hint:'Create a nurse role user for this hospital' },
        { phase:1, id:'ip_officer', label:'Infection prevention officer assigned', done:hospUsers.some(u=>u.role==='infection_prevention'),link:'/admin',        hint:'Create an infection_prevention role user' },
        { phase:2, id:'rep',        label:'Sales rep territory assigned',           done:hospReps.length>0,                                link:'/admin',        hint:'Assign a distributor rep to this hospital in Admin → Reps' },
        { phase:2, id:'clearance',  label:'Active device clearance on file',        done:activeClear.length>0,                             link:'/government',   restricted:true, hint:'Government user must issue a device clearance under Government Portal → Clearances' },
        { phase:2, id:'iso_cert',   label:'ISO 13485 certification on file',        done:validCerts.length>0,                              link:'/manufacturer', restricted:true, hint:'Manufacturer user must upload ISO 13485 certificate under Manufacturer Portal' },
        { phase:2, id:'consignment',label:'Active consignment placed at hospital',  done:hospCons.length>0,                                link:'/distributor',  hint:'Rep must create a consignment at this hospital' },
        { phase:3, id:'visit',      label:'Rep orientation visit logged',            done:hospVisits>0,                                     link:'/distributor',  hint:'Rep must log and complete an orientation visit' },
        { phase:3, id:'case',       label:'First OR case scheduled',                done:hospCases>0,                                      link:'/cases',        hint:'Schedule a case in OR Schedule' },
        { phase:3, id:'implant',    label:'First implant recorded on blockchain',   done:hospImplants.length>0,                            link:'/nurse',        hint:'Nurse must record at least one implant' },
        { phase:3, id:'compliance', label:'UDI compliance rate ≥80%',               done:hospImplants.length===0||udiRate>=80,              link:'/compliance',   hint:'Check UDI Compliance Report',
          detail: hospImplants.length > 0 ? udiRate+'% ('+hospImplants.length+' implants)' : 'No implants yet' },
      ];

      const doneItems  = checklist.filter(i=>i.done).length;
      const totalItems = checklist.length;
      const pct        = Math.round((doneItems/totalItems)*100);
      const status     = pct===100?'ready':pct>=50?'in_progress':'not_started';

      return { hospital:h, checklist, totalItems, doneItems, pct, status,
               implantCount:hospImplants.length, udiRate, consignmentCount:hospCons.length };
    });

    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// ORGANIZATIONS
// ═══════════════════════════════════════════════════

router.get('/organizations', requireAuth, async (req, res) => {
  try { res.json(await getOrganizations()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/organizations', requireRole('admin'), async (req, res) => {
  const { name, type, address, contact, website } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'name and type required' });
  if (!VALID_ORG_TYPES.includes(type))
    return res.status(400).json({ error: `type must be one of: ${VALID_ORG_TYPES.join(', ')}` });
  try {
    const org = await createOrganization({ name, type, address, contact, website, createdBy: req.session.user.username });
    await addAuditLog({ actor: req.session.user.username, action: 'CREATE_ORG', target: name });
    res.status(201).json(org);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/organizations/:id', requireRole('admin'), async (req, res) => {
  const { name, type, address, contact, phone, website } = req.body;
  if (!name || !type) return res.status(400).json({ error: 'name and type required' });
  if (!VALID_ORG_TYPES.includes(type))
    return res.status(400).json({ error: `type must be one of: ${VALID_ORG_TYPES.join(', ')}` });
  try {
    const org = await updateOrganization(req.params.id, { name, type, address, contact, phone, website });
    if (!org) return res.status(404).json({ error: 'Organization not found' });
    await addAuditLog({ actor: req.session.user.username, action: 'UPDATE_ORG', target: name });
    res.json(org);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/organizations/:id', requireRole('admin'), async (req, res) => {
  try {
    await deleteOrganization(req.params.id);
    await addAuditLog({ actor: req.session.user.username, action: 'DELETE_ORG', target: req.params.id });
    res.json({ deleted: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// HOSPITALS
// ═══════════════════════════════════════════════════

router.get('/hospitals', requireAuth, async (req, res) => {
  try { res.json(await getHospitals()); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/hospitals', requireRole('admin'), async (req, res) => {
  const { name, address, contact, accreditation, bedCount } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  try {
    const h = await createHospital({ name, address, contact, accreditation, bedCount, createdBy: req.session.user.username });
    await addAuditLog({ actor: req.session.user.username, action: 'CREATE_HOSPITAL', target: name });
    res.status(201).json(h);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/hospitals/:id', requireRole('admin'), async (req, res) => {
  const { name, address, contact, accreditation, bedCount } = req.body;
  if (!name) return res.status(400).json({ error: 'name required' });
  try {
    const h = await updateHospital(req.params.id, { name, address, contact, accreditation, bedCount });
    if (!h) return res.status(404).json({ error: 'Hospital not found' });
    await addAuditLog({ actor: req.session.user.username, action: 'UPDATE_HOSPITAL', target: name });
    res.json(h);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/hospitals/:id', requireRole('admin'), async (req, res) => {
  try {
    await deleteHospital(req.params.id);
    await addAuditLog({ actor: req.session.user.username, action: 'DELETE_HOSPITAL', target: req.params.id });
    res.json({ deleted: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// SURGEONS
// ═══════════════════════════════════════════════════

router.get('/surgeons', requireAuth, async (req, res) => {
  const { hospitalId, specialty } = req.query;
  const role       = req.session.user.role;
  const userHospId = req.session.user.hospitalId;
  try {
    const filterHospital = ['nurse', 'supply_chain'].includes(role)
      ? (userHospId || null)
      : (hospitalId || null);
    res.json(await getSurgeons(filterHospital, specialty || null));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/surgeons', requireRole('admin'), async (req, res) => {
  const { surgeonId, fullName, licenseNumber, specialty, hospitals, npi } = req.body;
  if (!surgeonId || !fullName) return res.status(400).json({ error: 'surgeonId and fullName required' });
  if (!specialty)              return res.status(400).json({ error: 'specialty is required' });
  const hospitalArr = hospitals ? (Array.isArray(hospitals) ? hospitals : [hospitals]) : [];
  try {
    const s = await createSurgeon({ surgeonId, fullName, licenseNumber, specialty, hospitals: hospitalArr, npi, createdBy: req.session.user.username });
    await addAuditLog({ actor: req.session.user.username, action: 'CREATE_SURGEON', target: surgeonId });
    res.status(201).json(s);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.put('/surgeons/:id', requireRole('admin'), async (req, res) => {
  const { fullName, licenseNumber, specialty, hospitals, npi } = req.body;
  if (!fullName) return res.status(400).json({ error: 'fullName required' });
  if (!specialty) return res.status(400).json({ error: 'specialty is required' });
  const hospitalArr = hospitals ? (Array.isArray(hospitals) ? hospitals : [hospitals]) : [];
  try {
    const s = await updateSurgeon(req.params.id, { fullName, licenseNumber, specialty, hospitals: hospitalArr, npi });
    if (!s) return res.status(404).json({ error: 'Surgeon not found' });
    await addAuditLog({ actor: req.session.user.username, action: 'UPDATE_SURGEON', target: req.params.id });
    res.json(s);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/surgeons/:id', requireRole('admin'), async (req, res) => {
  try {
    await deleteSurgeon(req.params.id);
    await addAuditLog({ actor: req.session.user.username, action: 'DELETE_SURGEON', target: req.params.id });
    res.json({ deleted: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/surgeons/:id/deactivate', requireRole('admin'), async (req, res) => {
  try {
    const s = await setSurgeonActive(req.params.id, false);
    if (!s) return res.status(404).json({ error: 'Surgeon not found' });
    await addAuditLog({ actor: req.session.user.username, action: 'DEACTIVATE_SURGEON', target: req.params.id });
    res.json(s);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/surgeons/:id/activate', requireRole('admin'), async (req, res) => {
  try {
    const s = await setSurgeonActive(req.params.id, true);
    if (!s) return res.status(404).json({ error: 'Surgeon not found' });
    await addAuditLog({ actor: req.session.user.username, action: 'ACTIVATE_SURGEON', target: req.params.id });
    res.json(s);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// LOOKUP VALUES
// ═══════════════════════════════════════════════════

router.get('/lookup', requireAuth, async (req, res) => {
  const { category } = req.query;
  try {
    if (category) res.json(await getLookupValues(category));
    else          res.json(await getAllLookupValues());
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/lookup', requireRole('admin'), async (req, res) => {
  const { category, value, sortOrder } = req.body;
  if (!category || !value) return res.status(400).json({ error: 'category and value required' });
  try {
    const row = await upsertLookupValue({ category, value, sortOrder });
    await addAuditLog({ actor: req.session.user.username, action: 'UPSERT_LOOKUP',
      target: category, details: { value } });
    res.status(201).json(row);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.delete('/lookup/:id', requireRole('admin'), async (req, res) => {
  try {
    await deleteLookupValue(req.params.id);
    await addAuditLog({ actor: req.session.user.username, action: 'DELETE_LOOKUP', target: req.params.id });
    res.json({ deleted: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

export default router;
