'use strict';
const { Contract } = require('fabric-contract-api');

/**
 * BaseContract — shared chaincode functions
 * Extended by ImplantContract and DentalContract
 */
class BaseContract extends Contract {

  // ── Shared asset helpers ──────────────────────────────────────
  async _putAsset(ctx, key, data) {
    await ctx.stub.putState(key, Buffer.from(JSON.stringify(data)));
    return data;
  }

  async _getAsset(ctx, key) {
    const data = await ctx.stub.getState(key);
    if (!data || data.length === 0) throw new Error(`Asset not found: ${key}`);
    return JSON.parse(data.toString());
  }

  async _assetExists(ctx, key) {
    const data = await ctx.stub.getState(key);
    return data && data.length > 0;
  }

  async _getHistory(ctx, key) {
    const history = [];
    const iterator = await ctx.stub.getHistoryForKey(key);
    let result = await iterator.next();
    while (!result.done) {
      history.push({
        txId:      result.value.txId,
        timestamp: result.value.timestamp,
        value:     result.value.value ? JSON.parse(result.value.value.toString()) : null,
      });
      result = await iterator.next();
    }
    await iterator.close();
    return JSON.stringify(history);
  }

  // ── Shared caller identity ────────────────────────────────────
  _getCallerInfo(ctx) {
    const id = ctx.clientIdentity;
    return {
      mspId:  id.getMSPID(),
      role:   id.getAttributeValue('role'),
      userId: id.getAttributeValue('hf.EnrollmentID'),
    };
  }

  _checkRole(ctx, ...allowedRoles) {
    const { role, userId } = this._getCallerInfo(ctx);
    if (!allowedRoles.includes(role))
      throw new Error(`Access denied: '${userId}' has role '${role}' but needs one of [${allowedRoles.join(', ')}]`);
  }

  // ── Shared lot/clearance/ISO functions ────────────────────────
  async getVersion(ctx) {
    return this.VERSION || '1.0';
  }
}

module.exports = { BaseContract };
