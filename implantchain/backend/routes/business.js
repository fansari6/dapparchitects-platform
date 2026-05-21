// backend/routes/business.js
// All blockchain-facing API routes for ImplantChain.

import express          from 'express';
import { exec }         from 'child_process';
import { existsSync }   from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { submitTransaction, evaluateTransaction, parseFabricError } from '../fabric/gateway.js';
import { sendEmail, logEmail, recallAlertTemplate, adverseEventTemplate } from '../services/email.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  getUsersByRole, addAuditLog, getRepHospitals,
  getHospitalByName, getOrganizationByUsername,
  getAllUsers, getIPOfficerEmails, pool,
  getCases, getCaseById, createCase, updateCaseStatus, linkImplantToCase,
  getRepVisits, createRepVisit, updateRepVisitStatus,
} from '../db/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname  = dirname(__filename);

const router = express.Router();

const now      = ()    => new Date().toISOString();
const identity = (req) => req.session.user.identityLabel;
const actor    = (req) => req.session.user.username;

// ═══════════════════════════════════════════════════
// USERS BY ROLE
// ═══════════════════════════════════════════════════

router.get('/users-by-role/:role', requireAuth, async (req, res) => {
  try { res.json(await getUsersByRole(req.params.role)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// STATS & INVENTORY
// ═══════════════════════════════════════════════════

router.get('/assets/stats', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getStats')); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.get('/assets/inventory', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getDeviceInventory')); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// MEDICAL DEVICES
// ═══════════════════════════════════════════════════

router.get('/assets/devices', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getAllDevices')); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.post('/device', requireAuth, requireRole('government'), async (req, res) => {
  try {
    const { udiDI, deviceName, manufacturerId, deviceCategory, deviceType,
            singleUse, sterile, containsLatex, mriSafe, bodyLocations, modelNumber } = req.body;
    if (!udiDI || !deviceName || !manufacturerId || !deviceCategory || !deviceType)
      return res.status(400).json({ error: 'udiDI, deviceName, manufacturerId, deviceCategory, deviceType required' });
    const result = await submitTransaction(identity(req), 'registerDevice',
      udiDI, deviceName, manufacturerId, deviceCategory, deviceType,
      String(!!singleUse), String(!!sterile), String(!!containsLatex), mriSafe || 'conditional',
      Array.isArray(bodyLocations) ? bodyLocations.join(',') : (bodyLocations || ''),
      modelNumber || '', now()
    );
    await addAuditLog({ actor: actor(req), action: 'REGISTER_DEVICE', target: udiDI });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/device/onboard', requireAuth, requireRole('government', 'admin'), async (req, res) => {
  try {
    const { udiDI, deviceName, manufacturerId, deviceCategory, deviceType,
            singleUse, sterile, containsLatex, mriSafe, bodyLocations,
            gudidVerified, modelNumber } = req.body;
    if (!udiDI || !deviceName || !manufacturerId || !deviceCategory || !deviceType)
      return res.status(400).json({ error: 'udiDI, deviceName, manufacturerId, deviceCategory, deviceType required' });
    const result = await submitTransaction(identity(req), 'onboardDevice',
      udiDI, deviceName, manufacturerId, deviceCategory, deviceType,
      String(!!singleUse), String(!!sterile), String(!!containsLatex), mriSafe || 'conditional',
      Array.isArray(bodyLocations) ? bodyLocations.join(',') : (bodyLocations || ''),
      String(!!gudidVerified), modelNumber || '', now()
    );
    await addAuditLog({ actor: actor(req), action: 'ONBOARD_DEVICE', target: udiDI,
      details: { gudidVerified: !!gudidVerified } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.get('/device/:udiDI', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getDevice', req.params.udiDI)); }
  catch (err) { res.status(404).json({ error: parseFabricError(err) }); }
});

router.put('/device/:udiDI/model-number', requireAuth,
  requireRole('manufacturer', 'admin'), async (req, res) => {
  try {
    const { modelNumber } = req.body;
    const udiDI = decodeURIComponent(req.params.udiDI);
    await submitTransaction(identity(req), 'updateDeviceModelNumber', udiDI, modelNumber || '');
    await pool.query('UPDATE device_submissions SET model_number=$1 WHERE udi_di=$2', [modelNumber||null, udiDI]);
    res.json({ udiDI, modelNumber });
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.get('/history/device/:udiDI', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getDeviceHistory', req.params.udiDI)); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// REGULATORY CLEARANCES
// ═══════════════════════════════════════════════════

router.get('/assets/clearances', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getAllClearances')); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.post('/clearance', requireAuth, requireRole('government'), async (req, res) => {
  try {
    const { clearanceNumber, udiDI, manufacturerId, clearanceType,
            indicationsForUse, clearanceDate, expiryDate } = req.body;
    if (!clearanceNumber || !udiDI || !manufacturerId || !clearanceType || !clearanceDate)
      return res.status(400).json({ error: 'clearanceNumber, udiDI, manufacturerId, clearanceType, clearanceDate required' });
    const result = await submitTransaction(identity(req), 'issueClearance',
      clearanceNumber, udiDI, manufacturerId, clearanceType,
      indicationsForUse || '', clearanceDate, expiryDate || '', now()
    );
    await addAuditLog({ actor: actor(req), action: 'ISSUE_CLEARANCE',
      target: clearanceNumber, details: { udiDI, clearanceType } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/clearance/:clearanceNumber/revoke', requireAuth, requireRole('government'), async (req, res) => {
  try {
    if (!req.body.reason) return res.status(400).json({ error: 'reason required' });
    const result = await submitTransaction(identity(req), 'revokeClearance',
      req.params.clearanceNumber, req.body.reason, now()
    );
    await addAuditLog({ actor: actor(req), action: 'REVOKE_CLEARANCE',
      target: req.params.clearanceNumber, details: { reason: req.body.reason } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.get('/history/clearance/:clearanceNumber', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getClearanceHistory', req.params.clearanceNumber)); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// ISO 13485 CERTIFICATES
// ═══════════════════════════════════════════════════

router.get('/assets/iso13485', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getAllISO13485')); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.post('/iso13485', requireAuth, requireRole('manufacturer', 'admin'), async (req, res) => {
  try {
    const { certId, manufacturerId, facilityName, facilityAddress,
            scope, certBody, issueDate, expiryDate } = req.body;
    if (!certId || !manufacturerId || !facilityName || !certBody || !issueDate || !expiryDate)
      return res.status(400).json({ error: 'certId, manufacturerId, facilityName, certBody, issueDate, expiryDate required' });
    if (req.session.user.role === 'manufacturer' && req.session.user.username !== manufacturerId)
      return res.status(403).json({ error: 'Manufacturers can only upload their own certificates' });
    const result = await submitTransaction(identity(req), 'uploadISO13485',
      certId, manufacturerId, facilityName, facilityAddress || '',
      scope || '', certBody, issueDate, expiryDate, now()
    );
    await addAuditLog({ actor: actor(req), action: 'UPLOAD_ISO13485',
      target: certId, details: { manufacturerId, certBody } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/iso13485/:certId/revoke', requireAuth,
  requireRole('manufacturer', 'admin', 'government'), async (req, res) => {
  try {
    if (!req.body.reason) return res.status(400).json({ error: 'reason required' });
    const result = await submitTransaction(identity(req), 'revokeISO13485',
      req.params.certId, req.body.reason, now()
    );
    await addAuditLog({ actor: actor(req), action: 'REVOKE_ISO13485',
      target: req.params.certId, details: { reason: req.body.reason } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// DEVICE LOTS
// ═══════════════════════════════════════════════════

router.get('/assets/lots', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getAllLots')); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.post('/lot', requireAuth, requireRole('manufacturer'), async (req, res) => {
  try {
    const { lotId, udiDI, clearanceNumber, certId, lotNumber,
            manufacturingDate, expiryDate, sterileExpiryDate,
            quantity, storageConditions } = req.body;
    if (!lotId || !udiDI || !clearanceNumber || !certId || !lotNumber ||
        !manufacturingDate || !expiryDate || !quantity)
      return res.status(400).json({ error: 'lotId, udiDI, clearanceNumber, certId, lotNumber, manufacturingDate, expiryDate, quantity required' });
    const result = await submitTransaction(identity(req), 'createLot',
      lotId, udiDI, clearanceNumber, certId, lotNumber,
      manufacturingDate, expiryDate, sterileExpiryDate || '',
      String(quantity), storageConditions || 'Store at room temperature (15-30°C)', now()
    );
    await addAuditLog({ actor: actor(req), action: 'CREATE_LOT', target: lotId,
      details: { udiDI, lotNumber, quantity } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/lot/:lotId/release', requireAuth, requireRole('manufacturer'), async (req, res) => {
  try {
    const { qcNotes } = req.body;
    const result = await submitTransaction(identity(req), 'releaseLot',
      req.params.lotId, qcNotes || '', now()
    );
    await addAuditLog({ actor: actor(req), action: 'RELEASE_LOT',
      target: req.params.lotId, details: { qcNotes } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/lot/:lotId/recall', requireAuth, requireRole('government', 'manufacturer'), async (req, res) => {
  try {
    const { recallClass, reason, affectedLotNumbers } = req.body;
    if (!recallClass || !reason) return res.status(400).json({ error: 'recallClass and reason required' });
    const lotId = req.params.lotId;   // fixed: was undefined before
    const result = await submitTransaction(identity(req), 'recallLot',
      lotId, recallClass, reason, affectedLotNumbers || '', now()
    );
    // Send recall alert emails to all IP officers
    try {
      const ipEmails = await getIPOfficerEmails('');
      if (ipEmails.length > 0) {
        const { subject, html } = recallAlertTemplate({
          deviceName: req.body.deviceName || lotId,
          lotNumber:  req.body.lotNumber  || lotId,
          lotId,
          hospitalId: 'All Hospitals',
          recalledBy: actor(req),
          reason,
        });
        await sendEmail({ to: ipEmails, subject, html });
        await logEmail(pool, { recipients: ipEmails, subject, type: 'RECALL_ALERT',
          triggeredBy: actor(req), details: { lotId } });
      }
    } catch (e) { console.warn('[Email] Recall alert failed:', e.message); }

    await addAuditLog({ actor: actor(req), action: 'RECALL_LOT',
      target: lotId, details: { recallClass, reason } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/lot/:lotId/backorder', requireAuth, requireRole('manufacturer', 'distributor'), async (req, res) => {
  try {
    const { reason, estimatedResupplyDate } = req.body;
    if (!reason) return res.status(400).json({ error: 'reason required' });
    const result = await submitTransaction(identity(req), 'flagBackorder',
      req.params.lotId, reason, estimatedResupplyDate || '', now()
    );
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.get('/history/lot/:lotId', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getLotHistory', req.params.lotId)); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// CONSIGNMENTS
// ═══════════════════════════════════════════════════

router.get('/assets/consignments', requireAuth, async (req, res) => {
  try {
    const { hospitalId, repId } = req.query;
    const role       = req.session.user.role;
    const userHospId = req.session.user.hospitalId;
    let result;
    if (hospitalId) {
      result = await evaluateTransaction(identity(req), 'getConsignmentsByHospital', hospitalId);
    } else if (repId) {
      result = await evaluateTransaction(identity(req), 'getConsignmentsByRep', repId);
    } else if (role === 'distributor') {
      result = await evaluateTransaction(identity(req), 'getConsignmentsByRep', req.session.user.username);
    } else if ((role === 'supply_chain' || role === 'nurse') && userHospId) {
      result = await evaluateTransaction(identity(req), 'getConsignmentsByHospital', userHospId);
    } else {
      result = await evaluateTransaction(identity(req), 'getAllConsignments');
    }
    res.json(result);
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.post('/consignment', requireAuth, requireRole('distributor'), async (req, res) => {
  try {
    const { consignmentId, lotId, hospitalId, quantity, location } = req.body;
    if (!consignmentId || !lotId || !hospitalId || !quantity || !location)
      return res.status(400).json({ error: 'consignmentId, lotId, hospitalId, quantity, location required' });
    // Territory check
    const repUsername = req.session.user.username;
    const assignedHospitals = await getRepHospitals(repUsername);
    if (assignedHospitals.length > 0 && !assignedHospitals.includes(hospitalId))
      return res.status(403).json({ error: `You are not assigned to "${hospitalId}". Contact admin to update your territory.` });
    const result = await submitTransaction(identity(req), 'createConsignment',
      consignmentId, lotId, hospitalId, String(quantity), location, now()
    );
    await addAuditLog({ actor: actor(req), action: 'CREATE_CONSIGNMENT', target: consignmentId,
      details: { lotId, hospitalId, quantity } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/consignment/:consignmentId/return', requireAuth,
  requireRole('supply_chain', 'distributor'), async (req, res) => {
  try {
    const { quantity, reason } = req.body;
    if (!quantity || !reason) return res.status(400).json({ error: 'quantity and reason required' });
    const result = await submitTransaction(identity(req), 'returnConsignment',
      req.params.consignmentId, String(quantity), reason, now()
    );
    await addAuditLog({ actor: actor(req), action: 'RETURN_CONSIGNMENT',
      target: req.params.consignmentId, details: { quantity, reason } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/consignment/:consignmentId/opened-not-implanted', requireAuth,
  requireRole('nurse', 'supply_chain'), async (req, res) => {
  try {
    const { quantity, reason, disposition } = req.body;
    if (!quantity || !reason || !disposition)
      return res.status(400).json({ error: 'quantity, reason, disposition required' });
    const result = await submitTransaction(identity(req), 'recordOpenedNotImplanted',
      req.params.consignmentId, String(quantity), reason, disposition, now()
    );
    await addAuditLog({ actor: actor(req), action: 'OPENED_NOT_IMPLANTED',
      target: req.params.consignmentId, details: { quantity, reason, disposition } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/consignment/:consignmentId/transfer', requireAuth,
  requireRole('distributor'), async (req, res) => {
  try {
    const { toHospitalId, newConsignmentId, newLocation, quantity, reason } = req.body;
    if (!toHospitalId || !newConsignmentId || !newLocation || !quantity || !reason)
      return res.status(400).json({ error: 'toHospitalId, newConsignmentId, newLocation, quantity, reason required' });
    if (parseInt(quantity) < 1) return res.status(400).json({ error: 'quantity must be at least 1' });
    // Territory check
    const repUsername = req.session.user.username;
    const assignedHospitals = await getRepHospitals(repUsername);
    if (assignedHospitals.length > 0 && !assignedHospitals.includes(toHospitalId))
      return res.status(403).json({ error: `You are not assigned to "${toHospitalId}". Contact admin to update your territory.` });
    const result = await submitTransaction(identity(req), 'transferConsignment',
      req.params.consignmentId, toHospitalId, newConsignmentId,
      newLocation, String(quantity), reason, now()
    );
    await addAuditLog({ actor: actor(req), action: 'TRANSFER_CONSIGNMENT',
      target: req.params.consignmentId,
      details: { toHospitalId, newConsignmentId, quantity, newLocation, reason } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/consignment/:consignmentId/recall', requireAuth,
  requireRole('government', 'manufacturer', 'distributor'), async (req, res) => {
  try {
    if (!req.body.reason) return res.status(400).json({ error: 'reason required' });
    const result = await submitTransaction(identity(req), 'recallConsignment',
      req.params.consignmentId, req.body.reason, now()
    );
    await addAuditLog({ actor: actor(req), action: 'RECALL_CONSIGNMENT',
      target: req.params.consignmentId, details: { reason: req.body.reason } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.get('/history/consignment/:consignmentId', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getConsignmentHistory', req.params.consignmentId)); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// IMPLANT RECORDS
// ═══════════════════════════════════════════════════

router.get('/assets/implants', requireAuth, async (req, res) => {
  try {
    const { patientId, patientIdHash } = req.query;
    if (patientId) {
      res.json(await evaluateTransaction(identity(req), 'getImplantsByPatient', patientId));
    } else if (patientIdHash) {
      res.json(await evaluateTransaction(identity(req), 'getImplantsByPatientHash', patientIdHash));
    } else {
      res.status(400).json({ error: 'patientId or patientIdHash query parameter required' });
    }
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.get('/assets/implants/all', requireAuth, requireRole('government', 'admin', 'surgeon'), async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getAllImplants')); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.get('/assets/implants/by-hospital', requireAuth, async (req, res) => {
  try {
    const role       = req.session.user.role;
    const userHospId = req.session.user.hospitalId;
    const { hospitalId } = req.query;
    let filterHospital = hospitalId || '';
    if ((role === 'supply_chain' || role === 'nurse') && userHospId)
      filterHospital = userHospId;
    res.json(await evaluateTransaction(identity(req), 'getImplantsByHospital', filterHospital));
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.get('/assets/implants/by-surgeon', requireAuth,
  requireRole('surgeon', 'government', 'admin'), async (req, res) => {
  try {
    const surgeonId = req.query.surgeonId || req.session.user.username;
    const all = await evaluateTransaction(identity(req), 'getAllImplants');
    res.json((Array.isArray(all) ? all : []).filter(i => i.surgeonId === surgeonId));
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.get('/assets/implants/by-device/:udiDI', requireAuth,
  requireRole('manufacturer', 'government', 'admin'), async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getImplantsByDevice', req.params.udiDI)); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.post('/implant', requireAuth, requireRole('nurse', 'supply_chain'), async (req, res) => {
  try {
    const { implantId, consignmentId, udiPI, lotNumber, serialNumber,
            patientId, patientIdHash, surgeonId, procedureType,
            bodyLocation, procedureDate, notes } = req.body;
    if (!implantId || !consignmentId || !patientId || !procedureType || !bodyLocation || !procedureDate)
      return res.status(400).json({ error: 'implantId, consignmentId, patientId, procedureType, bodyLocation, procedureDate required' });
    const result = await submitTransaction(identity(req), 'recordImplant',
      implantId, consignmentId, udiPI || '', lotNumber || '',
      serialNumber || '', patientId, patientIdHash || '',
      surgeonId || '', procedureType, bodyLocation, procedureDate,
      notes || '', now()
    );
    await addAuditLog({ actor: actor(req), action: 'RECORD_IMPLANT', target: implantId,
      details: { consignmentId, procedureType, bodyLocation } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/implant/:implantId/explant', requireAuth,
  requireRole('nurse', 'supply_chain'), async (req, res) => {
  try {
    const { explantReason, explantDate, disposition, explantedBy } = req.body;
    if (!explantReason || !explantDate || !disposition)
      return res.status(400).json({ error: 'explantReason, explantDate, disposition required' });
    const result = await submitTransaction(identity(req), 'recordExplant',
      req.params.implantId, explantReason, explantDate, disposition,
      explantedBy || '', now()
    );
    await addAuditLog({ actor: actor(req), action: 'RECORD_EXPLANT',
      target: req.params.implantId, details: { explantReason, disposition, explantedBy } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.get('/history/implant/:implantId', requireAuth, async (req, res) => {
  try { res.json(await evaluateTransaction(identity(req), 'getImplantHistory', req.params.implantId)); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// ADVERSE EVENTS (MDR)
// ═══════════════════════════════════════════════════

router.post('/adverse-event', requireAuth,
  requireRole('nurse', 'supply_chain', 'government'), async (req, res) => {
  try {
    const { eventId, implantId, eventType, eventDate, description, reportedToFDA } = req.body;
    if (!eventId || !implantId || !eventType || !eventDate || !description)
      return res.status(400).json({ error: 'eventId, implantId, eventType, eventDate, description required' });
    const result = await submitTransaction(identity(req), 'recordAdverseEvent',
      eventId, implantId, eventType, eventDate, description,
      String(!!reportedToFDA), req.session.user.hospitalId || '', now()
    );
    // Email IP officers at that hospital
    try {
      const ipEmails = await getIPOfficerEmails(req.body.hospitalId || '');
      if (ipEmails.length > 0) {
        const { subject, html } = adverseEventTemplate({
          eventId:    req.body.eventId,
          eventType:  req.body.eventType,
          implantId:  req.body.implantId,
          hospitalId: req.body.hospitalId || '',
          deviceName: req.body.deviceName || '',
          reportedBy: actor(req),
        });
        await sendEmail({ to: ipEmails, subject, html });
        await logEmail(pool, { recipients: ipEmails, subject, type: 'ADVERSE_EVENT',
          triggeredBy: actor(req), details: { eventId: req.body.eventId } });
      }
    } catch (e) { console.warn('[Email] Adverse event alert failed:', e.message); }

    await addAuditLog({ actor: actor(req), action: 'RECORD_ADVERSE_EVENT', target: eventId,
      details: { implantId, eventType, reportedToFDA } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.get('/assets/adverse-events', requireAuth,
  requireRole('government', 'admin', 'infection_prevention', 'nurse', 'supply_chain', 'surgeon'),
  async (req, res) => {
  try {
    const all  = await evaluateTransaction(identity(req), 'getAllAdverseEvents');
    const role = req.session.user.role;
    const hosp = req.session.user.hospitalId || '';
    if (role === 'nurse' || role === 'supply_chain' ||
        (role === 'infection_prevention' && hosp)) {
      return res.json((Array.isArray(all) ? all : []).filter(e => !e.hospitalId || e.hospitalId === hosp));
    }
    res.json(all);
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// RECALL & INFECTION PREVENTION QUERIES
// ═══════════════════════════════════════════════════

router.get('/recall/patients-by-lot/:lotNumber', requireAuth,
  requireRole('government', 'manufacturer', 'infection_prevention', 'supply_chain'),
  async (req, res) => {
  try {
    const all    = await evaluateTransaction(identity(req), 'getPatientsByLot', req.params.lotNumber);
    const role   = req.session.user.role;
    const hospId = req.session.user.hospitalId;
    if (role === 'infection_prevention' && hospId)
      return res.json((Array.isArray(all) ? all : []).filter(i => i.hospitalId === hospId));
    res.json(all);
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.get('/recall/active-implants-by-lot/:lotNumber', requireAuth,
  requireRole('government', 'manufacturer', 'infection_prevention'), async (req, res) => {
  try {
    const all    = await evaluateTransaction(identity(req), 'getActiveImplantsByRecalledLot', req.params.lotNumber);
    const role   = req.session.user.role;
    const hospId = req.session.user.hospitalId;
    if (role === 'infection_prevention' && hospId)
      return res.json((Array.isArray(all) ? all : []).filter(i => i.hospitalId === hospId));
    res.json(all);
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// RECALL NOTIFICATIONS
// ═══════════════════════════════════════════════════

router.post('/recall/notification', requireAuth,
  requireRole('infection_prevention', 'nurse', 'supply_chain', 'government', 'admin'),
  async (req, res) => {
  try {
    const { notificationId, lotNumber, implantId, patientIdHash,
            hospitalId, notificationMethod, notifiedBy, notes } = req.body;
    if (!notificationId || !lotNumber || !implantId || !hospitalId || !notificationMethod)
      return res.status(400).json({ error: 'notificationId, lotNumber, implantId, hospitalId, notificationMethod required' });
    const result = await submitTransaction(identity(req), 'recordRecallNotification',
      notificationId, lotNumber, implantId, patientIdHash || '',
      hospitalId, notificationMethod, notifiedBy || actor(req), notes || '', now()
    );
    await addAuditLog({ actor: actor(req), action: 'RECORD_RECALL_NOTIFICATION',
      target: notificationId, details: { lotNumber, implantId, notificationMethod } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.post('/recall/notifications/bulk', requireAuth,
  requireRole('infection_prevention', 'nurse', 'supply_chain', 'government', 'admin'),
  async (req, res) => {
  try {
    const { lotNumber, notificationMethod, notes, implants } = req.body;
    if (!lotNumber || !notificationMethod || !Array.isArray(implants) || !implants.length)
      return res.status(400).json({ error: 'lotNumber, notificationMethod, and implants array required' });
    const results = [];
    const ts = Date.now().toString(36).toUpperCase();
    for (let i = 0; i < implants.length; i++) {
      const imp = implants[i];
      const notificationId = `NOTIF-${imp.implantId}-${ts}-${i}`;
      try {
        await submitTransaction(identity(req), 'recordRecallNotification',
          notificationId, lotNumber, imp.implantId, imp.patientIdHash || '',
          imp.hospitalId, notificationMethod, actor(req), notes || '', now()
        );
        results.push({ implantId: imp.implantId, status: 'success', notificationId });
      } catch (err) {
        results.push({ implantId: imp.implantId, status: 'error', error: parseFabricError(err) });
      }
    }
    const succeeded = results.filter(r => r.status === 'success').length;
    await addAuditLog({ actor: actor(req), action: 'BULK_RECALL_NOTIFICATION',
      target: lotNumber, details: { total: implants.length, succeeded, notificationMethod } });
    res.json({ total: implants.length, succeeded, failed: implants.length - succeeded, results });
  } catch (err) { res.status(400).json({ error: parseFabricError(err) }); }
});

router.get('/recall/notifications/:lotNumber', requireAuth,
  requireRole('infection_prevention', 'nurse', 'supply_chain', 'government', 'admin'),
  async (req, res) => {
  try {
    const all    = await evaluateTransaction(identity(req), 'getRecallNotifications', decodeURIComponent(req.params.lotNumber));
    const role   = req.session.user.role;
    const hospId = req.session.user.hospitalId;
    if (role === 'infection_prevention' && hospId)
      return res.json((Array.isArray(all) ? all : []).filter(n => n.hospitalId === hospId));
    res.json(all);
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// MDR 30-DAY DEADLINE TRACKER
// FDA 21 CFR Part 803
// ═══════════════════════════════════════════════════

router.get('/alerts/mdr-deadlines', requireAuth,
  requireRole('infection_prevention', 'government', 'admin', 'nurse', 'supply_chain'),
  async (req, res) => {
  try {
    const all   = await evaluateTransaction(identity(req), 'getAllAdverseEvents');
    const role  = req.session.user.role;
    const hosp  = req.session.user.hospitalId || '';
    const today = new Date();
    let events  = Array.isArray(all) ? all : [];
    if (role === 'nurse' || role === 'supply_chain' || (role === 'infection_prevention' && hosp))
      events = events.filter(e => !e.hospitalId || e.hospitalId === hosp);

    const deadlines = events.map(e => {
      const eventDate     = new Date(e.eventDate);
      const daysElapsed   = Math.floor((today - eventDate) / 86400000);
      const deadlineDays  = e.eventType === 'imminent_hazard' ? 5 : 30;
      const daysRemaining = deadlineDays - daysElapsed;
      const urgency = e.reportedToFDA ? 'reported'
        : daysRemaining <  0 ? 'overdue'
        : daysRemaining <  7 ? 'critical'
        : daysRemaining < 15 ? 'warning'
        : 'safe';
      const deadlineDate = new Date(eventDate.getTime() + deadlineDays * 86400000).toISOString().split('T')[0];
      return { ...e, daysElapsed, deadlineDays, daysRemaining, urgency, deadlineDate };
    }).sort((a, b) => {
      const order = { overdue:0, critical:1, warning:2, safe:3, reported:4 };
      return (order[a.urgency]??5) - (order[b.urgency]??5) || a.daysRemaining - b.daysRemaining;
    });

    res.json({
      deadlines,
      summary: {
        overdue:  deadlines.filter(d => d.urgency === 'overdue').length,
        critical: deadlines.filter(d => d.urgency === 'critical').length,
        warning:  deadlines.filter(d => d.urgency === 'warning').length,
        safe:     deadlines.filter(d => d.urgency === 'safe').length,
        reported: deadlines.filter(d => d.reportedToFDA).length,
        total:    deadlines.length,
      },
    });
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// UDI COMPLIANCE REPORT
// ═══════════════════════════════════════════════════

router.get('/reports/udi-compliance', requireAuth,
  requireRole('government', 'infection_prevention', 'admin', 'nurse', 'supply_chain'),
  async (req, res) => {
  try {
    const role = req.session.user.role;
    const hosp = req.session.user.hospitalId || '';

    const [allImplants, allClearances, allLots, allAE] = await Promise.all([
      evaluateTransaction(identity(req), 'getAllImplants'),
      evaluateTransaction(identity(req), 'getAllClearances'),
      evaluateTransaction(identity(req), 'getAllLots'),
      evaluateTransaction(identity(req), 'getAllAdverseEvents'),
    ]);

    let implants = Array.isArray(allImplants) ? allImplants : [];
    if (role === 'nurse' || role === 'supply_chain' || (role === 'infection_prevention' && hosp))
      implants = implants.filter(i => i.hospitalId === hosp);

    const clearancesByUDI = {};
    for (const c of (Array.isArray(allClearances) ? allClearances : [])) {
      if (!clearancesByUDI[c.udiDI]) clearancesByUDI[c.udiDI] = [];
      clearancesByUDI[c.udiDI].push(c);
    }
    const lotByNumber = {};
    for (const l of (Array.isArray(allLots) ? allLots : [])) lotByNumber[l.lotNumber] = l;
    const aeByImplant = {};
    for (const ae of (Array.isArray(allAE) ? allAE : [])) aeByImplant[ae.implantId] = ae;

    const CRITICAL = ['hasUdiDI','hasLotNumber','hasSurgeon','hasProcedureDate','hasBodyLocation','hasActiveClearance','notRecalled'];

    const report = implants.map(i => {
      const checks = {
        hasUdiDI:           !!i.udiDI,
        hasUdiPI:           !!i.udiPI,
        hasLotNumber:       !!i.lotNumber,
        hasSerialNumber:    !!i.serialNumber,
        hasSurgeon:         !!i.surgeonId,
        hasProcedureDate:   !!i.procedureDate,
        hasBodyLocation:    !!i.bodyLocation,
        hasActiveClearance: (clearancesByUDI[i.udiDI]||[]).some(c=>c.status==='active'),
        notRecalled:        !(lotByNumber[i.lotNumber]?.status === 'recalled'),
        aeReported:         aeByImplant[i.implantId] ? aeByImplant[i.implantId].reportedToFDA === true : null,
      };
      const passed = CRITICAL.filter(k => checks[k]).length;
      const score  = Math.round((passed / CRITICAL.length) * 100);
      return { implantId:i.implantId, deviceName:i.deviceName, udiDI:i.udiDI,
               hospitalId:i.hospitalId, procedureDate:i.procedureDate, status:i.status,
               surgeonId:i.surgeonId, deviceCategory:i.deviceCategory,
               checks, score, compliant:score===100, issues:CRITICAL.filter(k=>!checks[k]) };
    });

    const total     = report.length;
    const compliant = report.filter(r=>r.compliant).length;
    const byCheck   = {};
    for (const k of ['hasUdiDI','hasUdiPI','hasLotNumber','hasSerialNumber','hasSurgeon',
                     'hasProcedureDate','hasBodyLocation','hasActiveClearance','notRecalled'])
      byCheck[k] = report.filter(r=>r.checks[k]).length;
    const byHospital = {};
    for (const r of report) {
      if (!byHospital[r.hospitalId]) byHospital[r.hospitalId] = { total:0, compliant:0 };
      byHospital[r.hospitalId].total++;
      if (r.compliant) byHospital[r.hospitalId].compliant++;
    }
    res.json({ report, summary: { total, compliant, nonCompliant: total-compliant,
      complianceRate: total > 0 ? Math.round((compliant/total)*100) : 100, byCheck, byHospital } });
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// OR CASES (Scheduling)
// ═══════════════════════════════════════════════════

router.get('/cases', requireAuth,
  requireRole('nurse','supply_chain','surgeon','government','admin'), async (req, res) => {
  try {
    const role   = req.session.user.role;
    const hospId = req.session.user.hospitalId || '';
    const surgId = req.session.user.username;
    const { date, hospitalId, surgeonId, status } = req.query;
    res.json(await getCases({
      date:       date       || '',
      hospitalId: hospitalId || (role==='nurse'||role==='supply_chain' ? hospId : ''),
      surgeonId:  surgeonId  || (role==='surgeon' ? surgId : ''),
      status:     status     || '',
    }));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/cases', requireAuth,
  requireRole('nurse','supply_chain','surgeon','admin'), async (req, res) => {
  try {
    const { caseId, procedureDate, procedureTime, orRoom, hospitalId,
            surgeonId, procedureType, deviceCategory, requiredDevices, patientMrn, notes } = req.body;
    if (!caseId || !procedureDate || !hospitalId)
      return res.status(400).json({ error: 'caseId, procedureDate, hospitalId required' });
    const result = await createCase({ caseId, procedureDate, procedureTime, orRoom, hospitalId,
      surgeonId, procedureType, deviceCategory, requiredDevices, patientMrn, notes,
      createdBy: actor(req) });
    await addAuditLog({ actor: actor(req), action: 'CREATE_CASE', target: caseId,
      details: { procedureDate, hospitalId, surgeonId } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

router.put('/cases/:caseId/status', requireAuth,
  requireRole('nurse','supply_chain','surgeon','admin'), async (req, res) => {
  try {
    const { status } = req.body;
    if (!status) return res.status(400).json({ error: 'status required' });
    const result = await updateCaseStatus(req.params.caseId, status);
    if (!result) return res.status(404).json({ error: 'Case not found' });
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

router.post('/cases/:caseId/link-implant', requireAuth,
  requireRole('nurse','supply_chain','surgeon','admin'), async (req, res) => {
  try {
    const { implantId } = req.body;
    if (!implantId) return res.status(400).json({ error: 'implantId required' });
    const result = await linkImplantToCase(req.params.caseId, implantId);
    res.json(result || { message: 'Already linked' });
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// REP VISIT LOG
// ═══════════════════════════════════════════════════

router.get('/rep-visits', requireAuth,
  requireRole('distributor','supply_chain','admin'), async (req, res) => {
  try {
    const role = req.session.user.role;
    res.json(await getRepVisits({
      repUsername: role === 'distributor' ? req.session.user.username : (req.query.repUsername || ''),
      hospitalId:  role === 'supply_chain' ? req.session.user.hospitalId || '' : (req.query.hospitalId || ''),
      status:      req.query.status || '',
    }));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/rep-visits', requireAuth, requireRole('distributor','admin'), async (req, res) => {
  try {
    const { visitId, hospitalId, visitDate, visitTime, purpose, caseId, contactName, notes } = req.body;
    if (!visitId || !hospitalId || !visitDate)
      return res.status(400).json({ error: 'visitId, hospitalId, visitDate required' });
    const result = await createRepVisit({
      visitId, repUsername: actor(req), hospitalId, visitDate, visitTime,
      purpose, caseId, contactName, notes,
    });
    await addAuditLog({ actor: actor(req), action: 'CREATE_REP_VISIT', target: visitId,
      details: { hospitalId, visitDate, purpose } });
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

router.put('/rep-visits/:visitId/status', requireAuth,
  requireRole('distributor','admin'), async (req, res) => {
  try {
    const { status } = req.body;
    if (!status) return res.status(400).json({ error: 'status required' });
    const result = await updateRepVisitStatus(req.params.visitId, status);
    if (!result) return res.status(404).json({ error: 'Visit not found' });
    res.json(result);
  } catch (err) { res.status(400).json({ error: err.message }); }
});

// ═══════════════════════════════════════════════════
// BULK IMPORT — brownfield hospital onboarding
// ═══════════════════════════════════════════════════

router.post('/bulk-import', requireAuth, requireRole('admin', 'supply_chain'), async (req, res) => {
  const { records } = req.body;
  if (!Array.isArray(records) || records.length === 0)
    return res.status(400).json({ error: 'records array required' });
  if (records.length > 500)
    return res.status(400).json({ error: 'Maximum 500 records per import' });

  const role     = req.session.user.role;
  const hospLock = role === 'supply_chain' ? req.session.user.hospitalId : null;
  const results  = [];

  for (const [i, row] of records.entries()) {
    const rowNum = i + 1;
    try {
      if (hospLock && row.hospitalId !== hospLock) {
        results.push({ row:rowNum, implantId:row.implantId, status:'error',
          error:`Supply chain users can only import for their hospital (${hospLock})` });
        continue;
      }
      const required = ['implantId','udiDI','deviceName','deviceCategory','deviceType',
                        'lotNumber','hospitalId','patientIdHash','procedureDate',
                        'procedureType','bodyLocation'];
      const missing = required.filter(f => !row[f]);
      if (missing.length > 0) {
        results.push({ row:rowNum, implantId:row.implantId||'?', status:'error',
          error:`Missing required fields: ${missing.join(', ')}` });
        continue;
      }
      await submitTransaction(identity(req), 'recordLegacyImplant',
        row.implantId, row.udiDI, row.deviceName, row.deviceCategory, row.deviceType,
        row.lotNumber, row.serialNumber||'', row.hospitalId, row.patientIdHash,
        row.surgeonId||'', row.procedureType, row.bodyLocation, row.procedureDate,
        row.notes||'', now()
      );
      results.push({ row:rowNum, implantId:row.implantId, status:'success' });
    } catch (err) {
      results.push({ row:rowNum, implantId:row.implantId||'?', status:'error', error:parseFabricError(err) });
    }
  }

  const succeeded = results.filter(r => r.status === 'success').length;
  const failed    = results.filter(r => r.status === 'error').length;
  await addAuditLog({ actor: actor(req), action: 'BULK_IMPORT',
    target: req.session.user.hospitalId || 'admin',
    details: { total: records.length, succeeded, failed } });
  res.json({ total: records.length, succeeded, failed, results });
});

// ═══════════════════════════════════════════════════
// EXPIRY ALERTS
// ═══════════════════════════════════════════════════

router.get('/alerts/expiry', requireAuth, async (req, res) => {
  try {
    const role   = req.session.user.role;
    const hospId = req.session.user.hospitalId || '';
    const repId  = req.session.user.username;
    const today  = new Date();
    const daysDiff = dateStr => Math.ceil((new Date(dateStr) - today) / 86400000);
    const alerts = [];

    // Consignment sterile expiry
    if (['distributor','supply_chain','nurse','admin'].includes(role)) {
      const allCons = await evaluateTransaction(identity(req), 'getAllConsignments');
      const cons = (Array.isArray(allCons) ? allCons : []).filter(c => {
        if (c.status !== 'active') return false;
        if (role === 'distributor')   return c.repId === repId;
        if (role === 'supply_chain' || role === 'nurse') return c.hospitalId === hospId;
        return true;
      });
      for (const c of cons) {
        const expiry = c.sterileExpiryDate || c.expiryDate;
        if (!expiry) continue;
        const days = daysDiff(expiry);
        if (days <= 90) alerts.push({
          type:'consignment', urgency:days<=30?'critical':'warning',
          days, name:c.deviceName, id:c.consignmentId, hospital:c.hospitalId, expiry,
          detail:`Sterile expiry: ${expiry} · ${c.location}`,
        });
      }
    }

    // Lot expiry
    if (['manufacturer','admin','government'].includes(role)) {
      const allLots = await evaluateTransaction(identity(req), 'getAllLots');
      const lots = (Array.isArray(allLots) ? allLots : []).filter(l => {
        if (!['active','quarantine'].includes(l.status)) return false;
        if (role === 'manufacturer') return l.manufacturerId === repId;
        return true;
      });
      for (const l of lots) {
        const expiry = l.sterileExpiryDate || l.expiryDate;
        if (!expiry) continue;
        const days = daysDiff(expiry);
        if (days <= 90) alerts.push({
          type:'lot', urgency:days<=30?'critical':'warning',
          days, name:l.deviceName, id:l.lotId, expiry,
          detail:`Lot# ${l.lotNumber} · ${l.remainingQuantity} units remaining`,
        });
      }
    }

    // Clearance expiry
    if (['government','admin'].includes(role)) {
      const allClear = await evaluateTransaction(identity(req), 'getAllClearances');
      for (const c of (Array.isArray(allClear) ? allClear : []).filter(c => c.status === 'active')) {
        if (!c.expiryDate) continue;
        const days = daysDiff(c.expiryDate);
        if (days <= 180) alerts.push({
          type:'clearance', urgency:days<=90?'critical':'warning',
          days, name:c.udiDI, id:c.clearanceNumber, expiry:c.expiryDate,
          detail:`${c.clearanceType} clearance · ${c.manufacturerId}`,
        });
      }
    }

    alerts.sort((a,b) => {
      if (a.urgency !== b.urgency) return a.urgency === 'critical' ? -1 : 1;
      return a.days - b.days;
    });

    res.json({ alerts, counts: {
      critical: alerts.filter(a=>a.urgency==='critical').length,
      warning:  alerts.filter(a=>a.urgency==='warning').length,
    }});
  } catch (err) {
    console.error('[expiry-alerts]', err.message);
    res.status(500).json({ error: parseFabricError(err) });
  }
});

// ═══════════════════════════════════════════════════
// AI PROXY — keeps Anthropic API key server-side
// ═══════════════════════════════════════════════════

router.post('/ai/complete', requireAuth, async (req, res) => {
  try {
    const { prompt, maxTokens } = req.body;
    if (!prompt) return res.status(400).json({ error: 'prompt required' });
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) return res.status(500).json({ error: 'ANTHROPIC_API_KEY not configured on server' });
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type':'application/json', 'x-api-key':apiKey, 'anthropic-version':'2023-06-01' },
      body: JSON.stringify({ model:'claude-haiku-4-5-20251001', max_tokens:maxTokens||2500,
        messages:[{ role:'user', content:prompt }] }),
    });
    if (!response.ok) {
      const err = await response.json().catch(()=>({}));
      return res.status(response.status).json({ error: err.error?.message || 'Anthropic API error' });
    }
    const data = await response.json();
    res.json({ text: (data.content||[]).map(b=>b.text||'').join('') });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

router.post('/ai/mdr-pdf', requireAuth, async (req, res) => {
  const { narrative, eventDate, today, deviceName, lotNumber,
          hospitalId, eventId, eventType, reportedToFDA,
          implantId, description, manufacturerId, udiDI,
          serialNumber, expiryDate, procedureDate, modelNum } = req.body;

  const scriptPath = join(__dirname, '../fill_mdr.py');
  const pdfPath    = join(__dirname, '../FDA-3500A.pdf');

  if (!existsSync(scriptPath))
    return res.status(500).json({ error: 'fill_mdr.py not found — copy it to backend/' });
  if (!existsSync(pdfPath))
    return res.status(500).json({ error: 'FDA-3500A.pdf not found — copy it to backend/' });

  // Enrich with PostgreSQL hospital + org data
  let hospitalFull = hospitalId || '', hospitalPhone = '';
  try {
    const hosp = await getHospitalByName(hospitalId);
    if (hosp) { hospitalFull = hosp.address ? `${hospitalId}\n${hosp.address}` : hospitalId; hospitalPhone = hosp.contact||''; }
  } catch {}

  let manufacturerFull = manufacturerId || '', manufacturerPhone = '';
  try {
    if (manufacturerId) {
      const org = await getOrganizationByUsername(manufacturerId);
      if (org) { manufacturerFull = org.address ? `${org.name||manufacturerId}\n${org.address}` : (org.name||manufacturerId); manufacturerPhone = org.phone||org.contact||''; }
    }
  } catch {}

  // Look up model number from PostgreSQL if not provided
  let resolvedModelNum = modelNum || '';
  if (!resolvedModelNum && udiDI) {
    try {
      const { rows } = await pool.query(
        'SELECT model_number FROM device_submissions WHERE udi_di=$1 AND model_number IS NOT NULL ORDER BY submitted_at DESC LIMIT 1',
        [udiDI]
      );
      if (rows[0]?.model_number) resolvedModelNum = rows[0].model_number;
    } catch {}
  }

  const payload = JSON.stringify({ narrative, eventDate, today, deviceName, lotNumber,
    hospitalId:hospitalFull, hospitalPhone, eventId, eventType, reportedToFDA,
    implantId, description, manufacturerId:manufacturerFull, manufacturerPhone,
    udiDI, serialNumber, expiryDate, procedureDate, modelNum:resolvedModelNum });

  const child = exec(`python3 "${scriptPath}"`,
    { encoding:'buffer', maxBuffer:10*1024*1024, timeout:30000 },
    (err, stdout, stderr) => {
      if (err) {
        console.error('fill_mdr.py error:', stderr.toString());
        return res.status(500).json({ error:'PDF generation failed: '+stderr.toString().slice(0,300) });
      }
      if (!stdout || stdout.length < 100)
        return res.status(500).json({ error:'PDF generation produced no output' });
      res.set({ 'Content-Type':'application/pdf',
        'Content-Disposition':`attachment; filename="FDA-3500A-${eventId}.pdf"`,
        'Content-Length':stdout.length });
      res.send(stdout);
    }
  );
  child.on('error', err => { if (!res.headersSent) res.status(500).json({ error:'exec failed: '+err.message }); });
  child.stdin.write(payload);
  child.stdin.end();
});

// ═══════════════════════════════════════════════════
// CHAINCODE VERSION
// ═══════════════════════════════════════════════════

let _ccVersionCache = null;
let _ccVersionTime  = 0;

router.get('/chaincode-version', async (req, res) => {
  if (_ccVersionCache && (Date.now() - _ccVersionTime) < 60000)
    return res.json(_ccVersionCache);
  try {
    const users = await getAllUsers();
    const active = users.find(u => u.is_active && u.identity_label);
    const identityLabel = req.session?.user?.identityLabel || active?.identity_label;
    if (!identityLabel) throw new Error('No identity label found in DB');
    const version = await evaluateTransaction(identityLabel, 'getVersion');
    const ver = (typeof version === 'string' ? version : JSON.stringify(version)).trim();
    const result = { version:`v${ver}`, sequence:0, label:`implant v${ver}` };
    _ccVersionCache = result;
    _ccVersionTime  = Date.now();
    res.json(result);
  } catch (err) {
    console.error('[chaincode-version] error:', err.message);
    res.json(_ccVersionCache || { version:'unknown', sequence:0, label:'implant' });
  }
});

// ═══════════════════════════════════════════════════
// PUBLIC VERIFICATION (no authentication required)
// ═══════════════════════════════════════════════════

router.get('/verify/device/:udiDI', async (req, res) => {
  try { res.json(await evaluateTransaction('adminUser', 'verifyDevice', req.params.udiDI)); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

router.get('/verify/lot/:lotId', async (req, res) => {
  try { res.json(await evaluateTransaction('adminUser', 'verifyLot', req.params.lotId)); }
  catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

export default router;
