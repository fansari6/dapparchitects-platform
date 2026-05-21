'use strict';

const { Contract } = require('fabric-contract-api');

class ImplantContract extends Contract {
  // ═══════════════════════════════════════════════════
  // HELPERS
  // ═══════════════════════════════════════════════════

  _getCallerInfo(ctx) {
    const id = ctx.clientIdentity;
    return {
      mspId: id.getMSPID(),
      role: id.getAttributeValue('role'),
      userId: id.getAttributeValue('hf.EnrollmentID'),
    };
  }

  _checkRole(ctx, allowedRoles) {
    const { role, userId } = this._getCallerInfo(ctx);
    if (!allowedRoles.includes(role)) {
      throw new Error(
        `Access denied: '${userId}' has role '${role}' but needs one of [${allowedRoles.join(', ')}]`,
      );
    }
  }

  async getVersion(ctx) {
    return '1.20';
  }

  async updateDeviceModelNumber(ctx, udiDI, modelNumber) {
    const key    = `DEVICE_${udiDI}`;
    const record = await this._getAsset(ctx, key);
    record.modelNumber = modelNumber || '';
    await ctx.stub.putState(key, Buffer.from(JSON.stringify(record)));
    return record;
  }

  async _exists(ctx, key) {
    const data = await ctx.stub.getState(key);
    return data && data.length > 0;
  }

  async _getAsset(ctx, key) {
    const data = await ctx.stub.getState(key);
    if (!data || data.length === 0) throw new Error(`Asset not found: ${key}`);
    return JSON.parse(data.toString());
  }

  async _getAllByRange(ctx, startKey, endKey) {
    const results = [];
    const iterator = await ctx.stub.getStateByRange(startKey, endKey);
    let next = await iterator.next();
    while (!next.done) {
      if (next.value && next.value.value) {
        try {
          results.push(JSON.parse(next.value.value.toString('utf8')));
        } catch (e) {
          console.error(`Skipping malformed record: ${e.message}`);
        }
      }
      next = await iterator.next();
    }
    await iterator.close();
    return results;
  }

  async _getHistory(ctx, key) {
    const results = [];
    const iterator = await ctx.stub.getHistoryForKey(key);
    let next = await iterator.next();
    while (!next.done) {
      const record = {
        txId: next.value.txId,
        timestamp: (() => {
          try {
            const ts = next.value.timestamp;
            if (!ts) return null;
            const seconds = ts.seconds?.low ?? ts.seconds ?? 0;
            return new Date(Number(seconds) * 1000).toISOString();
          } catch {
            return null;
          }
        })(),
        isDelete: next.value.isDelete,
        value: null,
      };
      if (!next.value.isDelete && next.value.value) {
        try {
          record.value = JSON.parse(next.value.value.toString('utf8'));
        } catch (e) {
          record.value = next.value.value.toString('utf8');
        }
      }
      results.push(record);
      next = await iterator.next();
    }
    await iterator.close();
    return results;
  }

  // ═══════════════════════════════════════════════════
  // MEDICAL DEVICE
  // ═══════════════════════════════════════════════════

  async registerDevice(ctx, udiDI, deviceName, manufacturerId, deviceCategory,
    deviceType, singleUse, sterile, containsLatex, mriSafe, bodyLocations, modelNumber, txTime) {
    this._checkRole(ctx, ['government']);
    if (await this._exists(ctx, `DEVICE_${udiDI}`)) throw new Error(`Device '${udiDI}' already registered`);
    const asset = {
      docType: 'MedicalDevice', udiDI, deviceName, manufacturerId,
      deviceCategory, deviceType,
      singleUse: singleUse === 'true' || singleUse === true,
      sterile: sterile === 'true' || sterile === true,
      containsLatex: containsLatex === 'true' || containsLatex === true,
      mriSafe, modelNumber: modelNumber || '',
      bodyLocations: bodyLocations ? bodyLocations.split(',').map(s=>s.trim()).filter(Boolean) : [],
      onboardingType: 'standard', gudidVerified: false,
      registeredBy: this._getCallerInfo(ctx).userId, registeredAt: txTime,
    };
    await ctx.stub.putState(`DEVICE_${udiDI}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('DeviceRegistered', Buffer.from(JSON.stringify({ udiDI, deviceName, manufacturerId })));
    return JSON.stringify(asset);
  }

  async onboardDevice(ctx, udiDI, deviceName, manufacturerId, deviceCategory,
    deviceType, singleUse, sterile, containsLatex, mriSafe, bodyLocations,
    gudidVerified, modelNumber, txTime) {
    this._checkRole(ctx, ['government', 'admin']);
    if (await this._exists(ctx, `DEVICE_${udiDI}`)) throw new Error(`Device '${udiDI}' already registered`);
    const asset = {
      docType: 'MedicalDevice', udiDI, deviceName, manufacturerId,
      deviceCategory, deviceType,
      singleUse: singleUse === 'true' || singleUse === true,
      sterile: sterile === 'true' || sterile === true,
      containsLatex: containsLatex === 'true' || containsLatex === true,
      mriSafe, modelNumber: modelNumber || '',
      bodyLocations: bodyLocations ? bodyLocations.split(',').map(s=>s.trim()).filter(Boolean) : [],
      onboardingType: 'brownfield',
      gudidVerified: gudidVerified === 'true' || gudidVerified === true,
      registeredBy: this._getCallerInfo(ctx).userId, registeredAt: txTime,
    };
    await ctx.stub.putState(`DEVICE_${udiDI}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('DeviceOnboarded', Buffer.from(JSON.stringify({ udiDI, deviceName, manufacturerId })));
    return JSON.stringify(asset);
  }

  async updateDevice(ctx, udiDI, fieldName, fieldValue, txTime) {
    this._checkRole(ctx, ['government', 'admin']);
    const { userId } = this._getCallerInfo(ctx);
    const device = await this._getAsset(ctx, `DEVICE_${udiDI}`);
    const allowedFields = ['bodyLocations','mriSafe','gudidVerified','deviceType','deviceCategory'];
    if (!allowedFields.includes(fieldName)) throw new Error(`Field '${fieldName}' is not amendable`);
    const previousValue = device[fieldName];
    if (fieldName === 'bodyLocations') {
      device.bodyLocations = fieldValue.split(',').map(s=>s.trim()).filter(Boolean);
    } else if (fieldName === 'gudidVerified') {
      device.gudidVerified = fieldValue === 'true';
    } else {
      device[fieldName] = fieldValue;
    }
    device.lastAmendedBy = userId;
    device.lastAmendedAt = txTime;
    device.lastAmendedField = fieldName;
    await ctx.stub.putState(`DEVICE_${udiDI}`, Buffer.from(JSON.stringify(device)));
    return JSON.stringify(device);
  }

  async getDevice(ctx, udiDI) { return JSON.stringify(await this._getAsset(ctx, `DEVICE_${udiDI}`)); }
  async getAllDevices(ctx) { return JSON.stringify(await this._getAllByRange(ctx, 'DEVICE_', 'DEVICE_~')); }
  async getDeviceHistory(ctx, udiDI) { return JSON.stringify(await this._getHistory(ctx, `DEVICE_${udiDI}`)); }

  // ═══════════════════════════════════════════════════
  // REGULATORY CLEARANCE
  // ═══════════════════════════════════════════════════

  async issueClearance(ctx, clearanceNumber, udiDI, manufacturerId, clearanceType,
    indicationsForUse, clearanceDate, expiryDate, txTime) {
    this._checkRole(ctx, ['government']);
    if (await this._exists(ctx, `CLEARANCE_${clearanceNumber}`)) throw new Error(`Clearance '${clearanceNumber}' already exists`);
    await this._getAsset(ctx, `DEVICE_${udiDI}`);
    const asset = {
      docType: 'RegulatoryClearance', clearanceNumber, udiDI, manufacturerId,
      clearanceType, indicationsForUse, clearanceDate, expiryDate: expiryDate || null,
      status: 'active', issuedBy: this._getCallerInfo(ctx).userId, issuedAt: txTime,
    };
    await ctx.stub.putState(`CLEARANCE_${clearanceNumber}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('ClearanceIssued', Buffer.from(JSON.stringify({ clearanceNumber, udiDI, manufacturerId })));
    return JSON.stringify(asset);
  }

  async revokeClearance(ctx, clearanceNumber, reason, txTime) {
    this._checkRole(ctx, ['government']);
    const c = await this._getAsset(ctx, `CLEARANCE_${clearanceNumber}`);
    if (c.status === 'revoked') throw new Error(`Clearance '${clearanceNumber}' is already revoked`);
    c.status = 'revoked'; c.revokedBy = this._getCallerInfo(ctx).userId; c.revokedAt = txTime; c.revokeReason = reason;
    await ctx.stub.putState(`CLEARANCE_${clearanceNumber}`, Buffer.from(JSON.stringify(c)));
    return JSON.stringify(c);
  }

  async getAllClearances(ctx) { return JSON.stringify(await this._getAllByRange(ctx, 'CLEARANCE_', 'CLEARANCE_~')); }
  async getClearanceHistory(ctx, clearanceNumber) { return JSON.stringify(await this._getHistory(ctx, `CLEARANCE_${clearanceNumber}`)); }

  // ═══════════════════════════════════════════════════
  // ISO 13485 CERTIFICATE
  // ═══════════════════════════════════════════════════

  async uploadISO13485(ctx, certId, manufacturerId, facilityName, facilityAddress,
    scope, certBody, issueDate, expiryDate, txTime) {
    this._checkRole(ctx, ['manufacturer', 'admin']);
    const { userId } = this._getCallerInfo(ctx);
    if (await this._exists(ctx, `ISO_${certId}`)) throw new Error(`ISO cert '${certId}' already exists`);
    if (this._getCallerInfo(ctx).role === 'manufacturer' && manufacturerId !== userId)
      throw new Error(`Manufacturer '${userId}' cannot upload cert for '${manufacturerId}'`);
    const asset = {
      docType: 'ISO13485Certificate', certId, manufacturerId, facilityName, facilityAddress,
      scope, certBody, issueDate, expiryDate, status: 'active',
      uploadedBy: userId, uploadedAt: txTime,
    };
    await ctx.stub.putState(`ISO_${certId}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('ISO13485Uploaded', Buffer.from(JSON.stringify({ certId, manufacturerId, certBody })));
    return JSON.stringify(asset);
  }

  async revokeISO13485(ctx, certId, reason, txTime) {
    this._checkRole(ctx, ['manufacturer', 'admin', 'government']);
    const { userId, role } = this._getCallerInfo(ctx);
    const cert = await this._getAsset(ctx, `ISO_${certId}`);
    if (cert.status === 'revoked') throw new Error(`Certificate '${certId}' is already revoked`);
    if (role === 'manufacturer' && cert.manufacturerId !== userId)
      throw new Error(`Manufacturer '${userId}' cannot revoke cert belonging to '${cert.manufacturerId}'`);
    cert.status = 'revoked'; cert.revokedBy = userId; cert.revokedAt = txTime; cert.revokeReason = reason;
    await ctx.stub.putState(`ISO_${certId}`, Buffer.from(JSON.stringify(cert)));
    return JSON.stringify(cert);
  }

  async getAllISO13485(ctx) { return JSON.stringify(await this._getAllByRange(ctx, 'ISO_', 'ISO_~')); }

  // ═══════════════════════════════════════════════════
  // DEVICE LOT
  // ═══════════════════════════════════════════════════

  async createLot(ctx, lotId, udiDI, clearanceNumber, certId, lotNumber,
    manufacturingDate, expiryDate, sterileExpiryDate, quantity, storageConditions, txTime) {
    this._checkRole(ctx, ['manufacturer']);
    const { userId } = this._getCallerInfo(ctx);
    if (await this._exists(ctx, `LOT_${lotId}`)) throw new Error(`Lot '${lotId}' already exists`);
    const device = await this._getAsset(ctx, `DEVICE_${udiDI}`);
    const clearance = await this._getAsset(ctx, `CLEARANCE_${clearanceNumber}`);
    if (clearance.status !== 'active') throw new Error(`Clearance '${clearanceNumber}' is not active`);
    if (clearance.udiDI !== udiDI) throw new Error(`Clearance '${clearanceNumber}' covers device '${clearance.udiDI}', not '${udiDI}'`);
    if (clearance.manufacturerId !== userId) throw new Error(`Clearance '${clearanceNumber}' is not held by manufacturer '${userId}'`);
    const cert = await this._getAsset(ctx, `ISO_${certId}`);
    if (cert.status !== 'active') throw new Error(`ISO cert '${certId}' is not active`);
    if (cert.expiryDate < txTime.split('T')[0]) throw new Error(`ISO cert '${certId}' has expired`);
    if (cert.manufacturerId !== userId) throw new Error(`ISO cert '${certId}' does not belong to '${userId}'`);
    if (expiryDate < txTime.split('T')[0]) throw new Error(`Expiry date must be in the future`);
    const qty = parseInt(quantity);
    if (isNaN(qty) || qty < 1) throw new Error(`Quantity must be a positive integer`);
    const asset = {
      docType: 'DeviceLot', lotId, udiDI,
      deviceName: device.deviceName, deviceCategory: device.deviceCategory,
      deviceType: device.deviceType, bodyLocations: device.bodyLocations || [],
      clearanceNumber, certId, manufacturerId: userId, lotNumber,
      manufacturingDate, expiryDate, sterileExpiryDate: sterileExpiryDate || expiryDate,
      quantity: qty, remainingQuantity: qty,
      storageConditions: storageConditions || 'Store at room temperature (15-30°C)',
      status: 'quarantine', qualityReleaseDate: null, qualityReleasedBy: null, qcNotes: null,
      createdAt: txTime,
      epcisEvents: [{ eventType:'commission', eventTime:txTime, bizStep:'commissioning',
        disposition:'in_progress', from:'system', to:userId, txId:ctx.stub.getTxID(), quantity:qty }],
    };
    await ctx.stub.putState(`LOT_${lotId}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('LotCreated', Buffer.from(JSON.stringify({ lotId, udiDI, lotNumber, quantity:qty })));
    return JSON.stringify(asset);
  }

  async releaseLot(ctx, lotId, qcNotes, txTime) {
    this._checkRole(ctx, ['manufacturer']);
    const { userId } = this._getCallerInfo(ctx);
    const lot = await this._getAsset(ctx, `LOT_${lotId}`);
    if (lot.manufacturerId !== userId) throw new Error(`Only manufacturer '${lot.manufacturerId}' can release lot '${lotId}'`);
    if (lot.status !== 'quarantine') throw new Error(`Lot '${lotId}' is not in quarantine — status: ${lot.status}`);
    lot.status = 'active'; lot.qualityReleaseDate = txTime; lot.qualityReleasedBy = userId; lot.qcNotes = qcNotes || null;
    lot.epcisEvents.push({ eventType:'quality_release', eventTime:txTime, bizStep:'quality_control',
      disposition:'active', performedBy:userId, qcNotes:qcNotes||null, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`LOT_${lotId}`, Buffer.from(JSON.stringify(lot)));
    ctx.stub.setEvent('LotReleased', Buffer.from(JSON.stringify({ lotId, releasedBy:userId })));
    return JSON.stringify(lot);
  }

  async flagBackorder(ctx, lotId, reason, estimatedResupplyDate, txTime) {
    this._checkRole(ctx, ['manufacturer', 'distributor']);
    const lot = await this._getAsset(ctx, `LOT_${lotId}`);
    lot.backorder = true; lot.backorderReason = reason;
    lot.estimatedResupplyDate = estimatedResupplyDate || null;
    lot.backorderedBy = this._getCallerInfo(ctx).userId; lot.backorderedAt = txTime;
    await ctx.stub.putState(`LOT_${lotId}`, Buffer.from(JSON.stringify(lot)));
    return JSON.stringify(lot);
  }

  // ═══════════════════════════════════════════════════
  // CONSIGNMENT
  // ═══════════════════════════════════════════════════

  async createConsignment(ctx, consignmentId, lotId, hospitalId, quantity, location, txTime) {
    this._checkRole(ctx, ['distributor']);
    const { userId } = this._getCallerInfo(ctx);
    const lot = await this._getAsset(ctx, `LOT_${lotId}`);
    if (lot.status !== 'active') throw new Error(`Lot '${lotId}' is not active`);
    if (lot.expiryDate < txTime.split('T')[0]) throw new Error(`Lot '${lotId}' has expired`);
    const qty = parseInt(quantity);
    if (isNaN(qty) || qty < 1) throw new Error(`Quantity must be a positive integer`);
    if (qty > lot.remainingQuantity) throw new Error(`Requested ${qty} exceeds available ${lot.remainingQuantity}`);
    lot.remainingQuantity -= qty;
    lot.epcisEvents.push({ eventType:'consign', eventTime:txTime, bizStep:'consigning',
      disposition:'in_transit', from:userId, to:hospitalId, quantity:qty, consignmentId, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`LOT_${lotId}`, Buffer.from(JSON.stringify(lot)));
    const asset = {
      docType: 'Consignment', consignmentId, lotId,
      udiDI: lot.udiDI, deviceName: lot.deviceName, deviceCategory: lot.deviceCategory,
      deviceType: lot.deviceType, bodyLocations: lot.bodyLocations || [],
      lotNumber: lot.lotNumber, repId: userId, hospitalId,
      quantity: qty, usedQuantity: 0, openedNotUsed: 0, returnedQuantity: 0,
      location, expiryDate: lot.expiryDate, sterileExpiryDate: lot.sterileExpiryDate,
      status: 'active', backorder: false, createdAt: txTime,
      epcisEvents: [{ eventType:'consign', eventTime:txTime, bizStep:'consigning',
        disposition:'consigned', repId:userId, hospitalId, quantity:qty, txId:ctx.stub.getTxID() }],
    };
    await ctx.stub.putState(`CONSIGNMENT_${consignmentId}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('ConsignmentCreated', Buffer.from(JSON.stringify({ consignmentId, lotId, hospitalId, quantity:qty })));
    return JSON.stringify(asset);
  }

  async returnConsignment(ctx, consignmentId, quantity, reason, txTime) {
    this._checkRole(ctx, ['supply_chain', 'distributor']);
    const { userId } = this._getCallerInfo(ctx);
    const c = await this._getAsset(ctx, `CONSIGNMENT_${consignmentId}`);
    if (c.status === 'recalled') throw new Error(`Cannot return recalled consignment '${consignmentId}'`);
    const qty = parseInt(quantity);
    const available = c.quantity - c.usedQuantity - c.openedNotUsed - c.returnedQuantity;
    if (qty > available) throw new Error(`Return quantity ${qty} exceeds available ${available}`);
    c.returnedQuantity += qty;
    if (c.usedQuantity + c.openedNotUsed + c.returnedQuantity >= c.quantity) c.status = 'returned';
    c.epcisEvents.push({ eventType:'return', eventTime:txTime, bizStep:'returning',
      disposition:'returned', quantity:qty, reason, performedBy:userId, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`CONSIGNMENT_${consignmentId}`, Buffer.from(JSON.stringify(c)));
    return JSON.stringify(c);
  }

  async transferConsignment(ctx, consignmentId, toHospitalId, newConsignmentId,
    newLocation, quantity, reason, txTime) {
    this._checkRole(ctx, ['distributor']);
    const { userId } = this._getCallerInfo(ctx);
    const source = await this._getAsset(ctx, `CONSIGNMENT_${consignmentId}`);
    if (source.repId !== userId) throw new Error(`Only rep '${source.repId}' can transfer this consignment`);
    if (source.status !== 'active') throw new Error(`Only active consignments can be transferred`);
    const available = source.quantity - source.usedQuantity - source.openedNotUsed - source.returnedQuantity;
    if (available <= 0) throw new Error(`No available units to transfer`);
    if (source.hospitalId === toHospitalId) throw new Error(`Consignment is already at hospital '${toHospitalId}'`);
    const qty = parseInt(quantity);
    if (isNaN(qty) || qty < 1) throw new Error('Transfer quantity must be positive');
    if (qty >= available) throw new Error(`Must leave at least 1 unit at source`);
    if (await this._exists(ctx, `CONSIGNMENT_${newConsignmentId}`))
      throw new Error(`Consignment ID '${newConsignmentId}' already exists`);
    source.quantity -= qty;
    source.epcisEvents.push({ eventType:'transfer_out', eventTime:txTime, toHospitalId,
      toConsignmentId:newConsignmentId, quantityTransferred:qty, reason, transferredBy:userId, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`CONSIGNMENT_${consignmentId}`, Buffer.from(JSON.stringify(source)));
    const destination = {
      docType:'Consignment', consignmentId:newConsignmentId, lotId:source.lotId,
      udiDI:source.udiDI, deviceName:source.deviceName, deviceCategory:source.deviceCategory,
      deviceType:source.deviceType, bodyLocations:source.bodyLocations||[],
      lotNumber:source.lotNumber, repId:userId, hospitalId:toHospitalId,
      quantity:qty, usedQuantity:0, openedNotUsed:0, returnedQuantity:0,
      location:newLocation, expiryDate:source.expiryDate, sterileExpiryDate:source.sterileExpiryDate,
      status:'active', backorder:false, transferredFrom:consignmentId, createdAt:txTime,
      epcisEvents:[{ eventType:'transfer_in', eventTime:txTime, fromHospitalId:source.hospitalId,
        fromConsignmentId:consignmentId, quantity:qty, reason, receivedBy:userId, txId:ctx.stub.getTxID() }],
    };
    await ctx.stub.putState(`CONSIGNMENT_${newConsignmentId}`, Buffer.from(JSON.stringify(destination)));
    return JSON.stringify({ source, destination });
  }

  async recallConsignment(ctx, consignmentId, reason, txTime) {
    this._checkRole(ctx, ['government', 'manufacturer', 'distributor']);
    const { userId } = this._getCallerInfo(ctx);
    const c = await this._getAsset(ctx, `CONSIGNMENT_${consignmentId}`);
    if (c.status === 'recalled') throw new Error(`Consignment '${consignmentId}' is already recalled`);
    c.status = 'recalled'; c.recallReason = reason; c.recalledBy = userId; c.recalledAt = txTime;
    c.epcisEvents.push({ eventType:'recall', eventTime:txTime, disposition:'recalled',
      reason, initiatedBy:userId, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`CONSIGNMENT_${consignmentId}`, Buffer.from(JSON.stringify(c)));
    return JSON.stringify(c);
  }

  // ═══════════════════════════════════════════════════
  // IMPLANT RECORD
  // ═══════════════════════════════════════════════════

  async recordImplant(ctx, implantId, consignmentId, udiPI, lotNumber, serialNumber,
    patientId, patientIdHash, surgeonId, procedureType, bodyLocation, procedureDate, notes, txTime) {
    this._checkRole(ctx, ['nurse', 'supply_chain']);
    const { userId } = this._getCallerInfo(ctx);
    if (await this._exists(ctx, `IMPLANT_${implantId}`)) throw new Error(`Implant record '${implantId}' already exists`);
    const consignment = await this._getAsset(ctx, `CONSIGNMENT_${consignmentId}`);
    if (consignment.status !== 'active') throw new Error(`Consignment '${consignmentId}' is not active`);
    const available = consignment.quantity - consignment.usedQuantity - consignment.openedNotUsed - consignment.returnedQuantity;
    if (available <= 0) throw new Error(`Consignment '${consignmentId}' has no available units`);
    const today = txTime.split('T')[0];
    if (consignment.expiryDate < today) throw new Error(`Device lot has expired`);
    if (consignment.sterileExpiryDate < today) throw new Error(`Device sterility has expired`);
    consignment.usedQuantity += 1;
    if (consignment.usedQuantity + consignment.openedNotUsed + consignment.returnedQuantity >= consignment.quantity)
      consignment.status = 'depleted';
    consignment.epcisEvents.push({ eventType:'implant', eventTime:txTime, bizStep:'implanting',
      disposition:'implanted', implantId, patientIdHash, procedureType, bodyLocation,
      documentedBy:userId, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`CONSIGNMENT_${consignmentId}`, Buffer.from(JSON.stringify(consignment)));
    const asset = {
      docType:'ImplantRecord', implantId, consignmentId,
      udiDI:consignment.udiDI, udiPI:udiPI||'',
      deviceName:consignment.deviceName, deviceCategory:consignment.deviceCategory,
      deviceType:consignment.deviceType, lotNumber:lotNumber||consignment.lotNumber,
      serialNumber:serialNumber||null, repId:consignment.repId,
      hospitalId:consignment.hospitalId, patientId, patientIdHash,
      surgeonId, procedureType, bodyLocation, procedureDate, notes:notes||'',
      documentedBy:userId, status:'implanted', createdAt:txTime,
      epcisEvents:[{ eventType:'implant', eventTime:txTime, bizStep:'implanting',
        disposition:'implanted', documentedBy:userId, txId:ctx.stub.getTxID() }],
    };
    await ctx.stub.putState(`IMPLANT_${implantId}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('DeviceImplanted', Buffer.from(JSON.stringify({ implantId, udiDI:consignment.udiDI,
      lotNumber:asset.lotNumber, patientIdHash, procedureType, hospitalId:consignment.hospitalId })));
    return JSON.stringify(asset);
  }

  async recordOpenedNotImplanted(ctx, consignmentId, quantity, reason, disposition, txTime) {
    this._checkRole(ctx, ['nurse', 'supply_chain']);
    const { userId } = this._getCallerInfo(ctx);
    const c = await this._getAsset(ctx, `CONSIGNMENT_${consignmentId}`);
    const qty = parseInt(quantity);
    const available = c.quantity - c.usedQuantity - c.openedNotUsed - c.returnedQuantity;
    if (qty > available) throw new Error(`Quantity ${qty} exceeds available ${available}`);
    c.openedNotUsed += qty;
    if (c.usedQuantity + c.openedNotUsed + c.returnedQuantity >= c.quantity) c.status = 'depleted';
    c.epcisEvents.push({ eventType:'opened_not_implanted', eventTime:txTime, quantity:qty,
      reason, finalDisposition:disposition, performedBy:userId, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`CONSIGNMENT_${consignmentId}`, Buffer.from(JSON.stringify(c)));
    return JSON.stringify(c);
  }

  // ═══════════════════════════════════════════════════
  // EXPLANT — now includes explantedBy surgeon
  // ═══════════════════════════════════════════════════

  async recordExplant(ctx, implantId, explantReason, explantDate, disposition, explantedBy, txTime) {
    this._checkRole(ctx, ['nurse', 'supply_chain']);
    const { userId } = this._getCallerInfo(ctx);
    const implant = await this._getAsset(ctx, `IMPLANT_${implantId}`);
    if (implant.status === 'explanted') throw new Error(`Device '${implantId}' has already been explanted`);
    implant.status = 'explanted';
    implant.explantReason = explantReason;
    implant.explantDate = explantDate;
    implant.disposition = disposition;
    implant.explantedBy = explantedBy || '';
    implant.epcisEvents.push({ eventType:'explant', eventTime:txTime, bizStep:'removing',
      disposition:'returned', reason:explantReason, explantDisposition:disposition,
      explantedBy:explantedBy||'', performedBy:userId, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`IMPLANT_${implantId}`, Buffer.from(JSON.stringify(implant)));
    ctx.stub.setEvent('DeviceExplanted', Buffer.from(JSON.stringify({ implantId, explantReason, disposition, udiDI:implant.udiDI })));
    return JSON.stringify(implant);
  }

  // ═══════════════════════════════════════════════════
  // LEGACY IMPLANT (brownfield bulk import)
  // ═══════════════════════════════════════════════════

  async recordLegacyImplant(ctx, implantId, udiDI, deviceName, deviceCategory, deviceType,
    lotNumber, serialNumber, hospitalId, patientIdHash, surgeonId, procedureType, bodyLocation,
    procedureDate, notes, txTime) {
    const key = `IMPLANT_${implantId}`;
    if (await this._exists(ctx, key)) throw new Error(`Implant record ${implantId} already exists`);
    const record = {
      docType:'ImplantRecord', implantId, consignmentId:'LEGACY', udiDI, deviceName,
      deviceCategory, deviceType, lotNumber, serialNumber:serialNumber||'', repId:'',
      hospitalId, patientIdHash, surgeonId:surgeonId||'', procedureType, bodyLocation,
      procedureDate, notes:notes||'', documentedBy:ctx.clientIdentity.getID(),
      status:'implanted', legacy:true, adverseEventId:'', createdAt:txTime, epcisEvents:[],
    };
    await ctx.stub.putState(key, Buffer.from(JSON.stringify(record)));
    return record;
  }

  // ═══════════════════════════════════════════════════
  // ADVERSE EVENT (MDR)
  // ═══════════════════════════════════════════════════

  async recordAdverseEvent(ctx, eventId, implantId, eventType, eventDate,
    description, reportedToFDA, hospitalId, txTime) {
    this._checkRole(ctx, ['nurse', 'supply_chain', 'government']);
    const { userId } = this._getCallerInfo(ctx);
    if (await this._exists(ctx, `AE_${eventId}`)) throw new Error(`Adverse event '${eventId}' already recorded`);
    const implant = await this._getAsset(ctx, `IMPLANT_${implantId}`);
    implant.adverseEventId = eventId;
    if (eventType === 'death') implant.status = 'explanted';
    await ctx.stub.putState(`IMPLANT_${implantId}`, Buffer.from(JSON.stringify(implant)));
    const asset = {
      docType:'AdverseEvent', eventId, implantId,
      udiDI:implant.udiDI, deviceName:implant.deviceName,
      lotNumber:implant.lotNumber, hospitalId:hospitalId||implant.hospitalId,
      patientIdHash:implant.patientIdHash, eventType, eventDate, description,
      reportedToFDA:reportedToFDA==='true'||reportedToFDA===true,
      reportedBy:userId, reportedAt:txTime, status:'open',
    };
    await ctx.stub.putState(`AE_${eventId}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('AdverseEventRecorded', Buffer.from(JSON.stringify({ eventId, implantId, eventType, udiDI:implant.udiDI })));
    return JSON.stringify(asset);
  }

  // ═══════════════════════════════════════════════════
  // RECALL
  // ═══════════════════════════════════════════════════

  async recallLot(ctx, lotId, recallClass, reason, affectedLotNumbers, txTime) {
    this._checkRole(ctx, ['government', 'manufacturer']);
    const { userId, role } = this._getCallerInfo(ctx);
    const lot = await this._getAsset(ctx, `LOT_${lotId}`);
    if (lot.status === 'recalled') throw new Error(`Lot '${lotId}' is already recalled`);
    if (role === 'manufacturer' && lot.manufacturerId !== userId)
      throw new Error(`Manufacturer '${userId}' did not produce lot '${lotId}'`);
    if (!['I','II','III'].includes(recallClass)) throw new Error(`Invalid recall class '${recallClass}'`);
    lot.status = 'recalled'; lot.recallClass = recallClass; lot.recallReason = reason;
    lot.recalledBy = userId; lot.recalledAt = txTime; lot.affectedLotNumbers = affectedLotNumbers || lot.lotNumber;
    lot.epcisEvents.push({ eventType:'recall', eventTime:txTime, bizStep:'recall',
      disposition:'recalled', recallClass, reason, initiatedBy:userId, txId:ctx.stub.getTxID() });
    await ctx.stub.putState(`LOT_${lotId}`, Buffer.from(JSON.stringify(lot)));
    ctx.stub.setEvent('LotRecalled', Buffer.from(JSON.stringify({ lotId, recallClass, reason, initiatedBy:userId })));
    return JSON.stringify(lot);
  }

  // ═══════════════════════════════════════════════════
  // RECALL NOTIFICATION WORKFLOW
  // Immutable record that a patient was notified about a recall
  // FDA requires hospitals to document patient notification
  // ═══════════════════════════════════════════════════

  async recordRecallNotification(ctx, notificationId, lotNumber, implantId,
    patientIdHash, hospitalId, notificationMethod, notifiedBy, notes, txTime) {
    this._checkRole(ctx, ['infection_prevention', 'nurse', 'supply_chain', 'government', 'admin']);
    const { userId } = this._getCallerInfo(ctx);

    if (await this._exists(ctx, `RECALL_NOTIF_${notificationId}`))
      throw new Error(`Notification '${notificationId}' already recorded`);

    // Verify the implant exists
    await this._getAsset(ctx, `IMPLANT_${implantId}`);

    const asset = {
      docType: 'RecallNotification',
      notificationId,
      lotNumber,
      implantId,
      patientIdHash,
      hospitalId,
      notificationMethod, // phone|letter|email|in_person|portal
      notifiedBy:         notifiedBy || userId,
      recordedBy:         userId,
      notes:              notes || '',
      notifiedAt:         txTime,
      status:             'notified',
    };

    await ctx.stub.putState(`RECALL_NOTIF_${notificationId}`, Buffer.from(JSON.stringify(asset)));
    ctx.stub.setEvent('RecallNotificationRecorded',
      Buffer.from(JSON.stringify({ notificationId, lotNumber, implantId, hospitalId })));
    return JSON.stringify(asset);
  }

  async getRecallNotifications(ctx, lotNumber) {
    const all = await this._getAllByRange(ctx, 'RECALL_NOTIF_', 'RECALL_NOTIF_~');
    return JSON.stringify(
      lotNumber ? all.filter(n => n.lotNumber === lotNumber) : all
    );
  }

  // ═══════════════════════════════════════════════════
  // QUERIES
  // ═══════════════════════════════════════════════════

  async getImplantsByPatient(ctx, patientId) {
    const all = await this._getAllByRange(ctx, 'IMPLANT_', 'IMPLANT_~');
    return JSON.stringify(all.filter(i => i.patientId === patientId));
  }

  async getImplantsByPatientHash(ctx, patientIdHash) {
    const all = await this._getAllByRange(ctx, 'IMPLANT_', 'IMPLANT_~');
    return JSON.stringify(all.filter(i => i.patientIdHash === patientIdHash));
  }

  async getPatientsByLot(ctx, lotNumber) {
    // Traverse: lotNumber -> lotIds -> consignmentIds -> implants
    const lots = await this._getAllByRange(ctx, 'LOT_', 'LOT_~');
    const matchingLotIds = new Set(
      lots.filter(l => l.lotNumber === lotNumber || l.lotId === lotNumber).map(l => l.lotId)
    );
    const consignments = await this._getAllByRange(ctx, 'CONSIGNMENT_', 'CONSIGNMENT_~');
    const matchingConsIds = new Set(
      consignments.filter(c => matchingLotIds.has(c.lotId)).map(c => c.consignmentId)
    );
    const all = await this._getAllByRange(ctx, 'IMPLANT_', 'IMPLANT_~');
    const affected = all.filter(i =>
      (i.lotNumber === lotNumber || matchingConsIds.has(i.consignmentId)) &&
      i.status === 'implanted'
    );
    return JSON.stringify(affected.map(i => ({
      implantId: i.implantId, patientId: i.patientId, patientIdHash: i.patientIdHash,
      hospitalId: i.hospitalId, procedureType: i.procedureType, bodyLocation: i.bodyLocation,
      procedureDate: i.procedureDate, deviceName: i.deviceName, udiDI: i.udiDI,
      lotNumber: i.lotNumber, serialNumber: i.serialNumber,
    })));
  }

  async getActiveImplantsByRecalledLot(ctx, lotNumber) {
    // Traverse: lotNumber -> lotIds -> consignmentIds -> implants
    // Ensures match even when UDI-PI lot number differs from blockchain lot number
    const lots = await this._getAllByRange(ctx, 'LOT_', 'LOT_~');
    const matchingLotIds = new Set(
      lots.filter(l => l.lotNumber === lotNumber || l.lotId === lotNumber).map(l => l.lotId)
    );
    const consignments = await this._getAllByRange(ctx, 'CONSIGNMENT_', 'CONSIGNMENT_~');
    const matchingConsIds = new Set(
      consignments.filter(c => matchingLotIds.has(c.lotId)).map(c => c.consignmentId)
    );
    const all = await this._getAllByRange(ctx, 'IMPLANT_', 'IMPLANT_~');
    return JSON.stringify(
      all.filter(i =>
        (i.lotNumber === lotNumber || matchingConsIds.has(i.consignmentId)) &&
        i.status === 'implanted'
      )
    );
  }

  async getImplantsByDevice(ctx, udiDI) {
    const all = await this._getAllByRange(ctx, 'IMPLANT_', 'IMPLANT_~');
    return JSON.stringify(all.filter(i => i.udiDI === udiDI));
  }

  async getConsignmentsByHospital(ctx, hospitalId) {
    const all = await this._getAllByRange(ctx, 'CONSIGNMENT_', 'CONSIGNMENT_~');
    return JSON.stringify(all.filter(c => c.hospitalId === hospitalId));
  }

  async getConsignmentsByRep(ctx, repId) {
    const all = await this._getAllByRange(ctx, 'CONSIGNMENT_', 'CONSIGNMENT_~');
    return JSON.stringify(all.filter(c => c.repId === repId));
  }

  async getAllImplants(ctx) { return JSON.stringify(await this._getAllByRange(ctx, 'IMPLANT_', 'IMPLANT_~')); }
  async getAllConsignments(ctx) { return JSON.stringify(await this._getAllByRange(ctx, 'CONSIGNMENT_', 'CONSIGNMENT_~')); }
  async getAllAdverseEvents(ctx) { return JSON.stringify(await this._getAllByRange(ctx, 'AE_', 'AE_~')); }

  async getImplantsByHospital(ctx, hospitalId) {
    const all = await this._getAllByRange(ctx, 'IMPLANT_', 'IMPLANT_~');
    const filtered = hospitalId ? all.filter(i => i.hospitalId === hospitalId) : all;
    return JSON.stringify(filtered);
  }

  async getImplantsBySurgeon(ctx, surgeonId) {
    const all = await this._getAllByRange(ctx, 'IMPLANT_', 'IMPLANT_~');
    return JSON.stringify(all.filter(i => i.surgeonId === surgeonId));
  }

  // ═══════════════════════════════════════════════════
  // PUBLIC VERIFICATION
  // ═══════════════════════════════════════════════════

  async verifyDevice(ctx, udiDI) {
    const data = await ctx.stub.getState(`DEVICE_${udiDI}`);
    if (!data || data.length === 0) return JSON.stringify({ found:false, udiDI });
    const device = JSON.parse(data.toString());
    const clearances = (await this._getAllByRange(ctx, 'CLEARANCE_', 'CLEARANCE_~')).filter(c => c.udiDI === udiDI);
    const lots = (await this._getAllByRange(ctx, 'LOT_', 'LOT_~')).filter(l => l.udiDI === udiDI);
    return JSON.stringify({
      found:true, udiDI:device.udiDI, deviceName:device.deviceName,
      manufacturerId:device.manufacturerId, deviceCategory:device.deviceCategory,
      deviceType:device.deviceType, singleUse:device.singleUse, sterile:device.sterile,
      mriSafe:device.mriSafe, containsLatex:device.containsLatex,
      bodyLocations:device.bodyLocations||[], gudidVerified:device.gudidVerified||false,
      onboardingType:device.onboardingType||'standard',
      clearances:clearances.map(c=>({ clearanceNumber:c.clearanceNumber, clearanceType:c.clearanceType,
        indicationsForUse:c.indicationsForUse, clearanceDate:c.clearanceDate,
        expiryDate:c.expiryDate, status:c.status })),
      lots:lots.map(l=>({ lotId:l.lotId, lotNumber:l.lotNumber, expiryDate:l.expiryDate,
        status:l.status, recallClass:l.recallClass||null, recallReason:l.recallReason||null,
        quantity:l.quantity, remaining:l.remainingQuantity })),
    });
  }

  async verifyLot(ctx, lotId) {
    let data = await ctx.stub.getState(`LOT_${lotId}`);
    if (!data || data.length === 0) {
      const all = await this._getAllByRange(ctx, 'LOT_', 'LOT_~');
      const match = all.find(l => l.lotNumber === lotId);
      if (match) data = Buffer.from(JSON.stringify(match));
    }
    if (!data || data.length === 0) return JSON.stringify({ found:false, lotId });
    const lot = JSON.parse(data.toString());
    return JSON.stringify({
      found:true, lotId:lot.lotId, udiDI:lot.udiDI, deviceName:lot.deviceName,
      lotNumber:lot.lotNumber, manufacturingDate:lot.manufacturingDate, expiryDate:lot.expiryDate,
      sterileExpiryDate:lot.sterileExpiryDate, quantity:lot.quantity,
      remainingQuantity:lot.remainingQuantity, storageConditions:lot.storageConditions,
      status:lot.status, qualityReleaseDate:lot.qualityReleaseDate,
      recallClass:lot.recallClass||null, recallReason:lot.recallReason||null,
      backorder:lot.backorder||false, epcisEvents:lot.epcisEvents,
    });
  }

  // ═══════════════════════════════════════════════════
  // HISTORY & STATS
  // ═══════════════════════════════════════════════════

  async getAllLots(ctx) { return JSON.stringify(await this._getAllByRange(ctx, 'LOT_', 'LOT_~')); }
  async getLotHistory(ctx, lotId) { return JSON.stringify(await this._getHistory(ctx, `LOT_${lotId}`)); }
  async getImplantHistory(ctx, implantId) { return JSON.stringify(await this._getHistory(ctx, `IMPLANT_${implantId}`)); }
  async getConsignmentHistory(ctx, consignmentId) { return JSON.stringify(await this._getHistory(ctx, `CONSIGNMENT_${consignmentId}`)); }
  async getDeviceHistory(ctx, udiDI) { return JSON.stringify(await this._getHistory(ctx, `DEVICE_${udiDI}`)); }

  async getStats(ctx) {
    const counts = {
      devices:0, clearances:0, activeClearances:0, iso13485Certs:0, activeCerts:0,
      lots:0, activeLots:0, quarantineLots:0, recalledLots:0, totalQuantityProduced:0,
      totalQuantityRemaining:0, consignments:0, activeConsignments:0,
      implants:0, activeImplants:0, explants:0, adverseEvents:0, backordered:0,
    };
    const today = new Date().toISOString().split('T')[0];
    counts.devices = (await this._getAllByRange(ctx,'DEVICE_','DEVICE_~')).length;
    const clearances = await this._getAllByRange(ctx,'CLEARANCE_','CLEARANCE_~');
    counts.clearances = clearances.length;
    counts.activeClearances = clearances.filter(c=>c.status==='active'&&(!c.expiryDate||c.expiryDate>=today)).length;
    const certs = await this._getAllByRange(ctx,'ISO_','ISO_~');
    counts.iso13485Certs = certs.length;
    counts.activeCerts = certs.filter(c=>c.status==='active'&&c.expiryDate>=today).length;
    const lots = await this._getAllByRange(ctx,'LOT_','LOT_~');
    counts.lots = lots.length;
    for (const l of lots) {
      counts.totalQuantityProduced += l.quantity||0;
      counts.totalQuantityRemaining += l.remainingQuantity||0;
      if (l.status==='active') counts.activeLots++;
      if (l.status==='quarantine') counts.quarantineLots++;
      if (l.status==='recalled') counts.recalledLots++;
      if (l.backorder) counts.backordered++;
    }
    const consignments = await this._getAllByRange(ctx,'CONSIGNMENT_','CONSIGNMENT_~');
    counts.consignments = consignments.length;
    counts.activeConsignments = consignments.filter(c=>c.status==='active').length;
    const implants = await this._getAllByRange(ctx,'IMPLANT_','IMPLANT_~');
    counts.implants = implants.length;
    counts.activeImplants = implants.filter(i=>i.status==='implanted').length;
    counts.explants = implants.filter(i=>i.status==='explanted').length;
    counts.adverseEvents = (await this._getAllByRange(ctx,'AE_','AE_~')).length;
    return JSON.stringify(counts);
  }

  async getDeviceInventory(ctx) {
    const inventory = {};
    const today = new Date().toISOString().split('T')[0];
    const devices = await this._getAllByRange(ctx,'DEVICE_','DEVICE_~');
    for (const d of devices) {
      inventory[d.udiDI] = {
        udiDI:d.udiDI, deviceName:d.deviceName, deviceCategory:d.deviceCategory,
        deviceType:d.deviceType, manufacturerId:d.manufacturerId,
        bodyLocations:d.bodyLocations||[], gudidVerified:d.gudidVerified||false,
        lotCount:0, totalProduced:0, totalRemaining:0, totalImplanted:0,
        activeLots:0, recalledLots:0, backordered:false, clearances:[], certStatus:'unknown',
      };
    }
    const lots = await this._getAllByRange(ctx,'LOT_','LOT_~');
    for (const l of lots) {
      if (!inventory[l.udiDI]) continue;
      const d = inventory[l.udiDI];
      d.lotCount++; d.totalProduced+=l.quantity||0; d.totalRemaining+=l.remainingQuantity||0;
      d.totalImplanted+=(l.quantity||0)-(l.remainingQuantity||0);
      if (l.status==='active') d.activeLots++;
      if (l.status==='recalled') d.recalledLots++;
      if (l.backorder) d.backordered=true;
    }
    const clearances = await this._getAllByRange(ctx,'CLEARANCE_','CLEARANCE_~');
    for (const c of clearances) {
      if (!inventory[c.udiDI]) continue;
      inventory[c.udiDI].clearances.push({ clearanceNumber:c.clearanceNumber,
        clearanceType:c.clearanceType, status:c.status, expiryDate:c.expiryDate,
        expired:c.expiryDate?c.expiryDate<today:false });
    }
    const certs = await this._getAllByRange(ctx,'ISO_','ISO_~');
    const certByMfg = {};
    for (const cert of certs) {
      if (!certByMfg[cert.manufacturerId]) certByMfg[cert.manufacturerId]=[];
      certByMfg[cert.manufacturerId].push(cert);
    }
    for (const key of Object.keys(inventory)) {
      const mfgId = inventory[key].manufacturerId;
      const mfgCerts = certByMfg[mfgId]||[];
      const validCert = mfgCerts.find(c=>c.status==='active'&&c.expiryDate>=today);
      inventory[key].certStatus = validCert?'valid':mfgCerts.length>0?'expired':'none';
    }
    return JSON.stringify(Object.values(inventory));
  }
}

module.exports = { contracts: [ImplantContract] };
