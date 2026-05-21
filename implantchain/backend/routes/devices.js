// backend/routes/devices.js
// Device lifecycle workflow routes:
//   1. New device (greenfield): manufacturer submits → government approves → blockchain
//   2. Existing device (brownfield): admin/manufacturer submits with GUDID data → government fast-track → blockchain
//   3. ISO 13485 cert uploads: manufacturer uploads cert metadata → blockchain
//   4. Device amendments: government/admin corrects bodyLocations, mriSafe, etc. → blockchain

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { submitTransaction, evaluateTransaction, parseFabricError } from '../fabric/gateway.js';
import {
  createDeviceSubmission,
  getDeviceSubmissions,
  getDeviceSubmissionById,
  reviewDeviceSubmission,
  createOnboardingRequest,
  getOnboardingRequests,
  reviewOnboardingRequest,
  createIsoCertUpload,
  getIsoCertUploads,
  markIsoCertOnChain,
  addAuditLog,
} from '../db/index.js';

const router   = Router();
const now      = ()    => new Date().toISOString();
const identity = (req) => req.session.user.identityLabel;
const actor    = (req) => req.session.user.username;

// ═══════════════════════════════════════════════════
// GREENFIELD DEVICE SUBMISSIONS
// Manufacturer submits new device → Government reviews → Blockchain registration
// Used for devices going through the full FDA 510(k)/PMA submission process
// ═══════════════════════════════════════════════════

// Manufacturer submits device details for FDA review
router.post('/device-submissions', requireAuth, requireRole('manufacturer'), async (req, res) => {
  const { udiDI, deviceName, deviceCategory, deviceType,
          singleUse, sterile, containsLatex, mriSafe,
          bodyLocations, indications, modelNumber } = req.body;

  if (!udiDI || !deviceName || !deviceCategory || !deviceType)
    return res.status(400).json({ error: 'udiDI, deviceName, deviceCategory, deviceType required' });
  if (!bodyLocations || !Array.isArray(bodyLocations) || bodyLocations.length === 0)
    return res.status(400).json({ error: 'At least one body location must be specified' });

  try {
    const sub = await createDeviceSubmission({
      udiDI,
      deviceName,
      manufacturerId: actor(req),
      deviceCategory,
      deviceType,
      singleUse:     !!singleUse,
      sterile:       !!sterile,
      containsLatex: !!containsLatex,
      mriSafe:       mriSafe || 'conditional',
      bodyLocations,
      indications:   indications || null,
      modelNumber:   modelNumber || null,
      submittedBy:   actor(req),
    });
    await addAuditLog({ actor: actor(req), action: 'SUBMIT_DEVICE', target: udiDI,
      details: { deviceCategory, deviceType } });
    res.status(201).json(sub);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get device submissions
// Manufacturer sees only their own; government/admin see all (filterable by status)
router.get('/device-submissions', requireAuth, async (req, res) => {
  const { status } = req.query;
  const role = req.session.user.role;
  try {
    const mfrId = role === 'manufacturer' ? actor(req) : null;
    res.json(await getDeviceSubmissions(status || null, mfrId));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Government approves or rejects a device submission
// On approval: writes device to blockchain via registerDevice chaincode
router.post('/device-submissions/:id/review', requireAuth, requireRole('government'), async (req, res) => {
  const { action, rejectReason } = req.body;
  if (!['approve', 'reject'].includes(action))
    return res.status(400).json({ error: 'action must be "approve" or "reject"' });
  if (action === 'reject' && !rejectReason)
    return res.status(400).json({ error: 'rejectReason required when rejecting' });

  try {
    // Check current status BEFORE updating — prevents double-approval
    const existing = await getDeviceSubmissionById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Submission not found' });
    if (existing.status === 'approved')
      return res.status(409).json({ error: 'Submission has already been approved' });
    if (existing.status === 'rejected')
      return res.status(409).json({ error: 'Submission has already been rejected' });

    const sub = await reviewDeviceSubmission({
      id:           req.params.id,
      status:       action === 'approve' ? 'approved' : 'rejected',
      reviewedBy:   actor(req),
      rejectReason: rejectReason || null,
    });
    if (!sub) return res.status(404).json({ error: 'Submission not found' });

    if (action === 'approve') {
      await submitTransaction(identity(req), 'registerDevice',
        sub.udi_di,
        sub.device_name,
        sub.manufacturer_id,
        sub.device_category,
        sub.device_type,
        String(sub.single_use),
        String(sub.sterile),
        String(sub.contains_latex),
        sub.mri_safe || 'conditional',
        sub.body_locations || '',
        sub.model_number || '',
        now()
      );
    }

    await addAuditLog({
      actor:   actor(req),
      action:  action === 'approve' ? 'APPROVE_DEVICE_SUBMISSION' : 'REJECT_DEVICE_SUBMISSION',
      target:  sub.udi_di,
      details: { submissionId: sub.id, rejectReason },
    });
    res.json(sub);
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// BROWNFIELD ONBOARDING REQUESTS
// For devices already FDA-cleared and in use at hospitals.
// Admin or manufacturer submits with GUDID-verified data;
// government fast-track approves and writes to blockchain via onboardDevice.
// This is the fast path for pilot hospital onboarding — gets existing
// device inventory onto the blockchain in hours, not weeks.
// ═══════════════════════════════════════════════════

// Admin or manufacturer submits existing device for fast-track onboarding
router.post('/onboarding-requests', requireAuth, requireRole('admin', 'manufacturer'), async (req, res) => {
  const { udiDI, deviceName, deviceCategory, deviceType,
          singleUse, sterile, containsLatex, mriSafe,
          bodyLocations, gudidVerified, gudidData,
          clearanceNumber, clearanceType, clearanceDate,
          modelNumber } = req.body;

  if (!udiDI || !deviceName || !deviceCategory || !deviceType)
    return res.status(400).json({ error: 'udiDI, deviceName, deviceCategory, deviceType required' });

  // Manufacturer can only submit onboarding requests for their own devices
  if (req.session.user.role === 'manufacturer') {
    // manufacturerId defaults to username for manufacturer role
  }

  try {
    const req_record = await createOnboardingRequest({
      udiDI,
      deviceName,
      manufacturerId: req.session.user.role === 'manufacturer'
        ? actor(req)
        : (req.body.manufacturerId || actor(req)),
      deviceCategory,
      deviceType,
      singleUse:       !!singleUse,
      sterile:         !!sterile,
      containsLatex:   !!containsLatex,
      mriSafe:         mriSafe || 'conditional',
      bodyLocations:   bodyLocations || [],
      gudidVerified:   !!gudidVerified,
      gudidData:       gudidData || null,
      clearanceNumber: clearanceNumber || null,
      clearanceType:   clearanceType   || null,
      clearanceDate:   clearanceDate   || null,
      modelNumber:     modelNumber     || null,
      submittedBy:     actor(req),
    });
    await addAuditLog({ actor: actor(req), action: 'SUBMIT_ONBOARDING_REQUEST', target: udiDI,
      details: { gudidVerified: !!gudidVerified, clearanceNumber } });
    res.status(201).json(req_record);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get onboarding requests (admin and government)
router.get('/onboarding-requests', requireAuth, requireRole('admin', 'government'), async (req, res) => {
  const { status } = req.query;
  try { res.json(await getOnboardingRequests(status || null)); }
  catch (err) { res.status(500).json({ error: err.message }); }
});

// Government fast-track approves or rejects onboarding request
// On approval: writes device to blockchain via onboardDevice chaincode
// Also creates clearance record on blockchain if clearanceNumber provided
router.post('/onboarding-requests/:id/review', requireAuth, requireRole('government', 'admin'), async (req, res) => {
  const { action, rejectReason } = req.body;
  if (!['approve', 'reject'].includes(action))
    return res.status(400).json({ error: 'action must be "approve" or "reject"' });
  if (action === 'reject' && !rejectReason)
    return res.status(400).json({ error: 'rejectReason required when rejecting' });

  try {
    const rec = await reviewOnboardingRequest({
      id:           req.params.id,
      status:       action === 'approve' ? 'approved' : 'rejected',
      reviewedBy:   actor(req),
      rejectReason: rejectReason || null,
    });
    if (!rec) return res.status(404).json({ error: 'Onboarding request not found' });

    if (action === 'approve') {
      // Write device to blockchain
      await submitTransaction(identity(req), 'onboardDevice',
        rec.udi_di,
        rec.device_name,
        rec.manufacturer_id,
        rec.device_category,
        rec.device_type,
        String(rec.single_use),
        String(rec.sterile),
        String(rec.contains_latex),
        rec.mri_safe || 'conditional',
        rec.body_locations || '',
        String(rec.gudid_verified || false),
        rec.model_number || '',
        now()
      );

      // If clearance number provided, also write clearance to blockchain
      if (rec.clearance_number) {
        await submitTransaction(identity(req), 'issueClearance',
          rec.clearance_number,
          rec.udi_di,
          rec.manufacturer_id,
          rec.clearance_type || '510k',
          'Existing clearance — brownfield onboarding',
          rec.clearance_date || now().split('T')[0],
          '',  // no expiry for existing clearances
          now()
        );
      }
    }

    await addAuditLog({
      actor:   actor(req),
      action:  action === 'approve' ? 'APPROVE_ONBOARDING_REQUEST' : 'REJECT_ONBOARDING_REQUEST',
      target:  rec.udi_di,
      details: { requestId: rec.id, gudidVerified: rec.gudid_verified, rejectReason },
    });
    res.json(rec);
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// DEVICE AMENDMENTS
// Government or admin corrects device metadata after registration.
// Amendable fields: bodyLocations, mriSafe, gudidVerified, deviceType, deviceCategory.
// Every amendment is immutably recorded in the Fabric ledger history.
// UDI-DI, deviceName, and manufacturerId are permanent and cannot be changed.
// ═══════════════════════════════════════════════════

// Query a single device from the blockchain ledger
router.get('/devices/:udiDI', requireAuth, async (req, res) => {
  try {
    // UDI-DI may contain slashes in some formats — use encoded param
    const udiDI = decodeURIComponent(req.params.udiDI);
    const result = await evaluateTransaction(identity(req), 'getDevice', udiDI);
    res.json(JSON.parse(result.toString()));
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// Query all devices from the blockchain ledger
router.get('/devices', requireAuth, async (req, res) => {
  try {
    const result = await evaluateTransaction(identity(req), 'getAllDevices');
    res.json(JSON.parse(result.toString()));
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// Amend a device field — government or admin only
// PATCH /api/devices/:udiDI/amend
// Body: { fieldName, fieldValue }
//   fieldName:  bodyLocations | mriSafe | gudidVerified | deviceType | deviceCategory
//   fieldValue: string; for bodyLocations use comma-separated e.g. "Left Knee,Right Knee"
router.patch('/devices/:udiDI/amend', requireAuth, requireRole('government', 'admin'), async (req, res) => {
  const udiDI = decodeURIComponent(req.params.udiDI);
  const { fieldName, fieldValue } = req.body;

  if (!fieldName || fieldValue === undefined || fieldValue === null || fieldValue === '')
    return res.status(400).json({ error: 'fieldName and fieldValue are required' });

  const allowedFields = ['bodyLocations', 'mriSafe', 'gudidVerified', 'deviceType', 'deviceCategory'];
  if (!allowedFields.includes(fieldName))
    return res.status(400).json({
      error: `fieldName must be one of: ${allowedFields.join(', ')}`,
    });

  // Validate mriSafe values
  if (fieldName === 'mriSafe' && !['safe', 'conditional', 'unsafe'].includes(fieldValue))
    return res.status(400).json({ error: 'mriSafe must be: safe | conditional | unsafe' });

  // Validate gudidVerified values
  if (fieldName === 'gudidVerified' && !['true', 'false'].includes(fieldValue))
    return res.status(400).json({ error: 'gudidVerified must be: true | false' });

  try {
    const result = await submitTransaction(
      identity(req),
      'updateDevice',
      udiDI,
      fieldName,
      fieldValue,
      now()
    );

    await addAuditLog({
      actor:   actor(req),
      action:  'AMEND_DEVICE',
      target:  udiDI,
      details: { fieldName, fieldValue },
    });

    res.json(JSON.parse(result.toString()));
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// Get full ledger history for a device — all amendments visible
router.get('/devices/:udiDI/history', requireAuth, requireRole('government', 'admin'), async (req, res) => {
  try {
    const udiDI = decodeURIComponent(req.params.udiDI);
    const result = await evaluateTransaction(identity(req), 'getDeviceHistory', udiDI);
    res.json(JSON.parse(result.toString()));
  } catch (err) { res.status(500).json({ error: parseFabricError(err) }); }
});

// ═══════════════════════════════════════════════════
// ISO 13485 CERTIFICATE UPLOADS
// Manufacturer uploads cert PDF metadata.
// After upload, manufacturer calls POST /iso13485 (in business.js) to
// write the cert record to the blockchain.
// file_key references object storage (S3/DigitalOcean Spaces) — Phase 2.
// For now, stores metadata only; file upload handled separately.
// ═══════════════════════════════════════════════════

// Record ISO cert upload metadata
router.post('/iso-cert-uploads', requireAuth, requireRole('manufacturer', 'admin'), async (req, res) => {
  const { certId, manufacturerId, facilityName, certBody,
          issueDate, expiryDate, fileName, fileSizeBytes } = req.body;

  if (!certId || !manufacturerId || !certBody || !issueDate || !expiryDate)
    return res.status(400).json({ error: 'certId, manufacturerId, certBody, issueDate, expiryDate required' });

  // Manufacturer can only upload their own certs
  if (req.session.user.role === 'manufacturer' && manufacturerId !== actor(req))
    return res.status(403).json({ error: 'Manufacturers can only upload their own certificates' });

  try {
    const upload = await createIsoCertUpload({
      certId, manufacturerId, facilityName, certBody,
      issueDate, expiryDate, fileName, fileSizeBytes,
      uploadedBy: actor(req),
    });
    await addAuditLog({ actor: actor(req), action: 'UPLOAD_ISO_CERT_METADATA',
      target: certId, details: { manufacturerId, certBody } });
    res.status(201).json(upload);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Get ISO cert uploads for a manufacturer
router.get('/iso-cert-uploads', requireAuth, async (req, res) => {
  const role = req.session.user.role;
  try {
    const mfrId = role === 'manufacturer' ? actor(req) : (req.query.manufacturerId || null);
    res.json(await getIsoCertUploads(mfrId));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Mark ISO cert as recorded on blockchain (called after successful uploadISO13485 chaincode call)
router.post('/iso-cert-uploads/:id/mark-on-chain', requireAuth,
  requireRole('manufacturer', 'admin'), async (req, res) => {
  const { blockchainTx } = req.body;
  if (!blockchainTx) return res.status(400).json({ error: 'blockchainTx required' });
  try {
    const upload = await markIsoCertOnChain(req.params.id, blockchainTx);
    if (!upload) return res.status(404).json({ error: 'Upload record not found' });
    res.json(upload);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

export default router;
