const net = require('net')
const { Request, Response, NextFunction } = require('express')
const Logger = require('../Logger')
const Database = require('../Database')
const { normalizeIp, parseIpList } = require('../utils/clientIp')

/**
 * @typedef RequestUserObject
 * @property {import('../models/User')} user
 *
 * @typedef {Request & RequestUserObject} RequestWithUser
 */

function isValidIpOrCidrList(csv) {
  if (typeof csv !== 'string') return false
  const entries = parseIpList(csv)
  for (const entry of entries) {
    const [rawIp, bitsStr] = entry.split('/')
    const norm = normalizeIp(rawIp)
    if (!norm) return false
    if (bitsStr !== undefined) {
      const bits = Number(bitsStr)
      const maxBits = net.isIPv4(norm) ? 32 : 128
      if (!Number.isInteger(bits) || bits < 0 || bits > maxBits) return false
    }
  }
  return true
}

class SecurityController {
  constructor() {}

  /**
   * Admin-only guard for all /api/security routes.
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   * @param {NextFunction} next
   */
  async middleware(req, res, next) {
    if (!req.user?.isAdminOrUp) {
      Logger.warn(`[SecurityController] Non-admin user "${req.user?.username}" attempted to access security route`)
      return res.sendStatus(403)
    }
    next()
  }

  /**
   * GET /api/security/overview
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async getOverview(req, res) {
    const securityManager = this.server?.securityManager || global.Server?.securityManager
    if (!securityManager) {
      return res.status(500).json({ error: 'SecurityManager not initialized' })
    }

    try {
      const overview = await securityManager.getOverview({
        eventType: req.query.eventType,
        ip: req.query.ip,
        limit: req.query.limit
      })

      return res.json({
        ...overview,
        detectedClientIp: securityManager.getClientInfo(req)
      })
    } catch (err) {
      Logger.error('[SecurityController] Failed getting security overview:', err)
      return res.status(500).json({ error: 'Failed to load security overview' })
    }
  }

  /**
   * PATCH /api/security/settings
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async updateSettings(req, res) {
    const body = req.body
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Invalid request body' })
    }

    const ss = Database.serverSettings
    if (!ss) {
      return res.status(500).json({ error: 'ServerSettings not initialized' })
    }

    const numericRules = [
      ['securityMaxFailedAttempts', 1, 100],
      ['securityWindowMinutes', 1, 1440],
      ['securityBanDurationMinutes', 1, 43200],
      ['securityWarningThreshold', 1, 50],
      ['securityEventRetentionDays', 1, 365]
    ]

    for (const [key, min, max] of numericRules) {
      if (body[key] !== undefined) {
        const val = Number(body[key])
        if (!Number.isInteger(val) || val < min || val > max) {
          return res.status(400).json({ error: `${key} must be an integer between ${min} and ${max}` })
        }
      }
    }

    if (body.securityGotifyUrl !== undefined) {
      const urlStr = String(body.securityGotifyUrl || '').trim()
      if (urlStr) {
        try {
          const parsed = new URL(urlStr)
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return res.status(400).json({ error: 'Gotify URL must use http:// or https://' })
          }
        } catch {
          return res.status(400).json({ error: 'Invalid Gotify URL' })
        }
      }
    }

    if (body.securityTrustedProxies !== undefined && !isValidIpOrCidrList(body.securityTrustedProxies)) {
      return res.status(400).json({ error: 'Invalid Trusted Proxies IP/CIDR list' })
    }

    if (body.securityAllowlistIps !== undefined && !isValidIpOrCidrList(body.securityAllowlistIps)) {
      return res.status(400).json({ error: 'Invalid Allowlist IP/CIDR list' })
    }

    const booleanKeys = [
      'securityEnabled',
      'securityVerifyCloudflareIp',
      'securityNotifyOnBan',
      'securityNotifyOnWarning',
      'securityNotifyOnAdminFailure',
      'securityNotifyOnAdminNewIp',
      'securityNotifyOnSpoofAttempt'
    ]
    for (const key of booleanKeys) {
      if (body[key] !== undefined) {
        ss[key] = Boolean(body[key])
      }
    }

    for (const [key] of numericRules) {
      if (body[key] !== undefined) {
        ss[key] = Number(body[key])
      }
    }

    if (body.securityTrustedProxies !== undefined) {
      ss.securityTrustedProxies = body.securityTrustedProxies.trim()
    }
    if (body.securityAllowlistIps !== undefined) {
      ss.securityAllowlistIps = body.securityAllowlistIps.trim()
    }
    if (body.securityGotifyUrl !== undefined) {
      ss.securityGotifyUrl = String(body.securityGotifyUrl || '').trim()
    }

    if (body.clearGotifyToken === true) {
      ss.securityGotifyToken = ''
    } else if (typeof body.securityGotifyToken === 'string' && body.securityGotifyToken.trim().length > 0) {
      ss.securityGotifyToken = body.securityGotifyToken.trim()
    }

    await Database.updateServerSettings()
    Logger.info(`[SecurityController] Security settings updated by "${req.user.username}"`)

    return res.json({
      settings: ss.securitySettingsForAdmin
    })
  }

  /**
   * POST /api/security/bans
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async banIp(req, res) {
    const securityManager = this.server?.securityManager || global.Server?.securityManager
    if (!securityManager) {
      return res.status(500).json({ error: 'SecurityManager not initialized' })
    }

    const normIp = normalizeIp(req.body?.ip)
    if (!normIp) {
      return res.status(400).json({ error: 'Valid IPv4 or IPv6 address is required' })
    }

    const callerIp = securityManager.getClientInfo(req).ip
    if (normIp === callerIp && !req.body?.force) {
      return res.status(400).json({ error: 'Refusing to ban your own current IP without force=true' })
    }

    const durationMinutes = Number(req.body?.durationMinutes) || 60
    if (durationMinutes < 1 || durationMinutes > 43200) {
      return res.status(400).json({ error: 'durationMinutes must be between 1 and 43200' })
    }

    try {
      const ban = await securityManager.manualBanIp(normIp, {
        durationMinutes,
        reason: req.body?.reason || 'Manual admin ban',
        actorUsername: req.user.username
      })
      return res.json({ ban })
    } catch (err) {
      Logger.error('[SecurityController] Failed banning IP:', err)
      return res.status(400).json({ error: err.message })
    }
  }

  /**
   * DELETE /api/security/bans/:ip
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async unbanIp(req, res) {
    const securityManager = this.server?.securityManager || global.Server?.securityManager
    if (!securityManager) {
      return res.status(500).json({ error: 'SecurityManager not initialized' })
    }

    const ipParam = decodeURIComponent(req.params.ip || '')
    const unbanned = await securityManager.unbanIp(ipParam, req.user.username)
    return res.json({ success: true, unbanned })
  }

  /**
   * DELETE /api/security/events
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async clearEvents(req, res) {
    const securityManager = this.server?.securityManager || global.Server?.securityManager
    if (!securityManager) {
      return res.status(500).json({ error: 'SecurityManager not initialized' })
    }

    try {
      await securityManager.clearEvents()
      Logger.info(`[SecurityController] Security events cleared by "${req.user.username}"`)
      return res.json({ success: true })
    } catch (err) {
      Logger.error('[SecurityController] Failed clearing security events:', err)
      return res.status(500).json({ error: 'Failed to clear security events' })
    }
  }

  /**
   * POST /api/security/gotify/test
   *
   * @param {RequestWithUser} req
   * @param {Response} res
   */
  async testGotify(req, res) {
    const securityManager = this.server?.securityManager || global.Server?.securityManager
    if (!securityManager) {
      return res.status(500).json({ error: 'SecurityManager not initialized' })
    }

    const result = await securityManager.testGotify(req.user.username)
    if (!result.success) {
      return res.status(result.status || 400).json(result)
    }
    return res.json(result)
  }
}

module.exports = new SecurityController()
