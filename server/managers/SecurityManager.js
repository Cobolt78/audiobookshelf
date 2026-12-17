const crypto = require('crypto')
const axios = require('axios')
const { Op } = require('sequelize')

const Database = require('../Database')
const Logger = require('../Logger')
const { resolveClientIp, normalizeIp, isIpInList, refreshCloudflareIps, DEFAULT_TRUSTED_PROXIES } = require('../utils/clientIp')

const DEFAULT_ALLOWLIST = '192.168.61.0/24, 127.0.0.1, ::1, 100.105.0.0/16'
const DEFAULT_GOTIFY_URL = 'http://192.168.61.225:8888'
const MAX_STORED_EVENTS = 10000

class SecurityManager {
  /**
   * @param {import('../Server')} [server]
   */
  constructor(server = null) {
    this.server = server
    /** @type {Map<string, { timestamps: number[], usernames: string[] }>} */
    this.failureWindows = new Map()
    /** @type {Map<string, { ip: string, reason: string, failedAttempts: number, blockedCount: number, dirtyBlockedCount: boolean, usernamesTried: string[], country: string|null, userAgent: string|null, cfRay: string|null, isManual: boolean, bannedAt: number, expiresAt: number }>} */
    this.activeBans = new Map()
    /** @type {Map<string, Set<string>>} */
    this.knownAdminIps = new Map()
    /** @type {Map<string, number>} */
    this.alertCooldowns = new Map()
    /** @type {Map<string, number>} */
    this.blockedEventThrottles = new Map()

    this.cleanupInterval = null
    this.cfRefreshInterval = null
    this.silentDelayEnabled = true
  }

  /**
   * Read current security settings with safe defaults.
   */
  getSettings() {
    const s = global.ServerSettings || Database.serverSettings || {}
    return {
      securityEnabled: s.securityEnabled !== undefined ? !!s.securityEnabled : true,
      securityMaxFailedAttempts: Number(s.securityMaxFailedAttempts) > 0 ? Number(s.securityMaxFailedAttempts) : 6,
      securityWindowMinutes: Number(s.securityWindowMinutes) > 0 ? Number(s.securityWindowMinutes) : 15,
      securityBanDurationMinutes: Number(s.securityBanDurationMinutes) > 0 ? Number(s.securityBanDurationMinutes) : 60,
      securityTrustedProxies: typeof s.securityTrustedProxies === 'string' ? s.securityTrustedProxies : DEFAULT_TRUSTED_PROXIES,
      securityAllowlistIps: typeof s.securityAllowlistIps === 'string' ? s.securityAllowlistIps : DEFAULT_ALLOWLIST,
      securityVerifyCloudflareIp: s.securityVerifyCloudflareIp !== undefined ? !!s.securityVerifyCloudflareIp : true,
      securityGotifyUrl: (typeof s.securityGotifyUrl === 'string' && s.securityGotifyUrl.trim()) || process.env.GOTIFY_URL || DEFAULT_GOTIFY_URL,
      securityGotifyToken: (typeof s.securityGotifyToken === 'string' && s.securityGotifyToken.trim()) || process.env.GOTIFY_TOKEN || '',
      securityNotifyOnBan: s.securityNotifyOnBan !== undefined ? !!s.securityNotifyOnBan : true,
      securityNotifyOnWarning: s.securityNotifyOnWarning !== undefined ? !!s.securityNotifyOnWarning : true,
      securityWarningThreshold: Number(s.securityWarningThreshold) > 0 ? Number(s.securityWarningThreshold) : 3,
      securityNotifyOnAdminFailure: s.securityNotifyOnAdminFailure !== undefined ? !!s.securityNotifyOnAdminFailure : true,
      securityNotifyOnAdminNewIp: s.securityNotifyOnAdminNewIp !== undefined ? !!s.securityNotifyOnAdminNewIp : true,
      securityNotifyOnSpoofAttempt: s.securityNotifyOnSpoofAttempt !== undefined ? !!s.securityNotifyOnSpoofAttempt : true,
      securityEventRetentionDays: Number(s.securityEventRetentionDays) > 0 ? Number(s.securityEventRetentionDays) : 30
    }
  }

  isEnabled() {
    return this.getSettings().securityEnabled
  }

  /**
   * Initialize tables, hydrate active bans, seed known admin IPs, and start maintenance timers.
   */
  async init() {
    if (Database.securityBanModel) {
      try {
        await Database.securityBanModel.sync()
      } catch (err) {
        Logger.error('[SecurityManager] Error syncing securityBans table:', err)
      }
    }
    if (Database.securityEventModel) {
      try {
        await Database.securityEventModel.sync()
      } catch (err) {
        Logger.error('[SecurityManager] Error syncing securityEvents table:', err)
      }
    }

    await this.hydrateActiveBans()
    await this.seedKnownAdminIps()

    // Non-blocking Cloudflare IP list refresh on startup and every 24 hours
    refreshCloudflareIps().catch(() => {})
    this.cfRefreshInterval = setInterval(() => {
      refreshCloudflareIps().catch(() => {})
    }, 24 * 3600 * 1000)
    if (this.cfRefreshInterval.unref) this.cfRefreshInterval.unref()

    // Periodic cleanup & persistence flush every 5 minutes
    this.cleanupInterval = setInterval(() => {
      this.runMaintenance().catch((err) => Logger.error('[SecurityManager] Maintenance error:', err))
    }, 5 * 60 * 1000)
    if (this.cleanupInterval.unref) this.cleanupInterval.unref()

    Logger.info(`[SecurityManager] Initialized (${this.activeBans.size} active ban(s), ${this.knownAdminIps.size} admin IP profile(s))`)
  }

  async stop() {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval)
      this.cleanupInterval = null
    }
    if (this.cfRefreshInterval) {
      clearInterval(this.cfRefreshInterval)
      this.cfRefreshInterval = null
    }
    await this.flushBlockedCounts()
  }

  /**
   * Hydrate active bans from SQLite and remove expired ones.
   */
  async hydrateActiveBans() {
    this.activeBans.clear()
    if (!Database.securityBanModel) return
    try {
      const now = Date.now()
      await Database.securityBanModel.destroy({
        where: {
          expiresAt: { [Op.lte]: now }
        }
      })

      const rows = await Database.securityBanModel.findAll({
        where: {
          expiresAt: { [Op.gt]: now }
        }
      })
      for (const row of rows) {
        this.activeBans.set(row.ip, {
          ip: row.ip,
          reason: row.reason,
          failedAttempts: Number(row.failedAttempts) || 0,
          blockedCount: Number(row.blockedCount) || 0,
          dirtyBlockedCount: false,
          usernamesTried: Array.isArray(row.usernamesTried) ? row.usernamesTried : [],
          country: row.country || null,
          userAgent: row.userAgent || null,
          cfRay: row.cfRay || null,
          isManual: Boolean(row.isManual),
          bannedAt: Number(row.bannedAt),
          expiresAt: Number(row.expiresAt)
        })
      }
    } catch (err) {
      Logger.error('[SecurityManager] Failed to hydrate active bans:', err)
    }
  }

  /**
   * Seed known admin IPs from existing sessions so existing admin devices do not alert on first login.
   */
  async seedKnownAdminIps() {
    this.knownAdminIps.clear()
    if (!Database.userModel || !Database.sessionModel) return
    try {
      const admins = await Database.userModel.findAll({
        where: {
          type: { [Op.in]: ['root', 'admin'] }
        },
        attributes: ['id']
      })
      const adminIds = admins.map((u) => u.id)
      if (!adminIds.length) return

      const sessions = await Database.sessionModel.findAll({
        where: {
          userId: { [Op.in]: adminIds }
        },
        attributes: ['userId', 'ipAddress']
      })

      for (const sess of sessions) {
        const ip = normalizeIp(sess.ipAddress)
        if (!ip) continue
        if (!this.knownAdminIps.has(sess.userId)) {
          this.knownAdminIps.set(sess.userId, new Set())
        }
        this.knownAdminIps.get(sess.userId).add(ip)
      }
    } catch (err) {
      Logger.error('[SecurityManager] Failed to seed known admin IPs:', err)
    }
  }

  /**
   * Flush dirty blockedCount increments to SQLite.
   */
  async flushBlockedCounts() {
    if (!Database.securityBanModel) return
    for (const ban of this.activeBans.values()) {
      if (!ban.dirtyBlockedCount) continue
      ban.dirtyBlockedCount = false
      try {
        await Database.securityBanModel.update(
          { blockedCount: ban.blockedCount },
          { where: { ip: ban.ip } }
        )
      } catch (err) {
        Logger.debug(`[SecurityManager] Failed flushing blockedCount for ${ban.ip}: ${err.message}`)
      }
    }
  }

  /**
   * Periodic cleanup of expired bans, stale sliding windows, and old events.
   */
  async runMaintenance() {
    const now = Date.now()
    const settings = this.getSettings()
    const windowCutoff = now - settings.securityWindowMinutes * 60 * 1000

    await this.flushBlockedCounts()

    for (const [ip, ban] of this.activeBans.entries()) {
      if (ban.expiresAt <= now) {
        this.activeBans.delete(ip)
      }
    }

    for (const [ip, entry] of this.failureWindows.entries()) {
      entry.timestamps = entry.timestamps.filter((ts) => ts >= windowCutoff)
      if (!entry.timestamps.length) {
        this.failureWindows.delete(ip)
      }
    }

    for (const [key, ts] of this.alertCooldowns.entries()) {
      if (now - ts > 24 * 3600 * 1000) {
        this.alertCooldowns.delete(key)
      }
    }

    for (const [ip, ts] of this.blockedEventThrottles.entries()) {
      if (now - ts > 60 * 60 * 1000) {
        this.blockedEventThrottles.delete(ip)
      }
    }

    if (Database.securityBanModel) {
      try {
        await Database.securityBanModel.destroy({
          where: {
            expiresAt: { [Op.lte]: now }
          }
        })
      } catch (err) {
        Logger.error('[SecurityManager] Failed cleaning expired bans:', err)
      }
    }

    if (Database.securityEventModel) {
      try {
        const retentionCutoff = now - settings.securityEventRetentionDays * 24 * 3600 * 1000
        await Database.securityEventModel.destroy({
          where: {
            eventTime: { [Op.lt]: retentionCutoff }
          }
        })

        // Cap table size at MAX_STORED_EVENTS
        const totalEvents = await Database.securityEventModel.count()
        if (totalEvents > MAX_STORED_EVENTS) {
          const excess = totalEvents - MAX_STORED_EVENTS
          const oldest = await Database.securityEventModel.findAll({
            attributes: ['id'],
            order: [['eventTime', 'ASC']],
            limit: excess
          })
          if (oldest.length) {
            await Database.securityEventModel.destroy({
              where: {
                id: { [Op.in]: oldest.map((r) => r.id) }
              }
            })
          }
        }
      } catch (err) {
        Logger.error('[SecurityManager] Failed pruning security events:', err)
      }
    }
  }

  /**
   * Resolve and cache spoof-proof client info on request/handshake.
   * @param {any} reqOrHandshake
   */
  getClientInfo(reqOrHandshake) {
    if (reqOrHandshake?.realClientInfo) {
      return reqOrHandshake.realClientInfo
    }
    const settings = this.getSettings()
    const info = resolveClientIp(reqOrHandshake, {
      trustedProxies: settings.securityTrustedProxies,
      verifyCloudflareIp: settings.securityVerifyCloudflareIp
    })
    if (reqOrHandshake && typeof reqOrHandshake === 'object') {
      reqOrHandshake.realClientInfo = info
    }
    return info
  }

  /**
   * Check whether an IP is in the ban-exemption allowlist.
   * @param {string} ip
   * @returns {boolean}
   */
  isAllowlisted(ip) {
    const norm = normalizeIp(ip)
    if (!norm) return false
    const settings = this.getSettings()
    return isIpInList(norm, settings.securityAllowlistIps)
  }

  /**
   * Return active ban entry for IP if currently banned, lazily expiring stale entries.
   * @param {string} ip
   */
  getActiveBan(ip) {
    const norm = normalizeIp(ip)
    if (!norm) return null
    const ban = this.activeBans.get(norm)
    if (!ban) return null
    if (ban.expiresAt <= Date.now()) {
      this.activeBans.delete(norm)
      if (Database.securityBanModel) {
        Database.securityBanModel.destroy({ where: { ip: norm } }).catch(() => {})
      }
      return null
    }
    return ban
  }

  /**
   * Subtle 40-120ms randomized delay to mask silent ban timing vs bcrypt/DB checks.
   */
  async silentDelay() {
    if (!this.silentDelayEnabled) return
    const ms = 40 + crypto.randomInt(80)
    await new Promise((resolve) => setTimeout(resolve, ms))
  }

  /**
   * Persist a security event row (non-fatal on DB errors).
   */
  async recordEvent({ eventType, ip, username = null, country = null, userAgent = null, path = null, details = null }) {
    if (!Database.securityEventModel) return null
    try {
      return await Database.securityEventModel.create({
        eventType,
        ip: normalizeIp(ip) || String(ip || 'unknown'),
        username: username ? String(username).slice(0, 128) : null,
        country: country ? String(country).slice(0, 16) : null,
        userAgent: userAgent ? String(userAgent).slice(0, 255) : null,
        path: path ? String(path).slice(0, 255) : null,
        details: details || null,
        eventTime: Date.now()
      })
    } catch (err) {
      Logger.debug(`[SecurityManager] Failed recording security event (${eventType}): ${err.message}`)
      return null
    }
  }

  /**
   * Increment blocked counter and record throttled blocked event (at most 1 event per IP per 60s).
   */
  recordBlockedRequest(ban, clientInfo, reqLike) {
    ban.blockedCount = (ban.blockedCount || 0) + 1
    ban.dirtyBlockedCount = true

    const now = Date.now()
    const lastRecorded = this.blockedEventThrottles.get(ban.ip) || 0
    if (now - lastRecorded >= 60 * 1000) {
      this.blockedEventThrottles.set(ban.ip, now)
      const ua = reqLike?.headers?.['user-agent'] || null
      const path = reqLike?.originalUrl || reqLike?.url || reqLike?.path || null
      this.recordEvent({
        eventType: 'banned_request_blocked',
        ip: ban.ip,
        country: clientInfo?.country || ban.country,
        userAgent: ua,
        path,
        details: {
          blockedCount: ban.blockedCount,
          expiresAt: ban.expiresAt
        }
      }).catch(() => {})
    }
  }

  /**
   * Global request context middleware: resolves real client IP and flags header spoof/bypass attempts.
   */
  requestContextMiddleware(req, res, next) {
    const info = this.getClientInfo(req)

    if (info.spoofAttempt && this.isEnabled()) {
      const settings = this.getSettings()
      const ua = req.headers?.['user-agent'] || null
      const path = req.originalUrl || req.url || req.path || null
      const cooldownKey = `spoof:${info.ip}`
      const now = Date.now()
      const last = this.alertCooldowns.get(cooldownKey) || 0

      if (now - last >= 15 * 60 * 1000) {
        Logger.warn(`[SecurityManager] Direct-origin bypass or CF-Connecting-IP spoof attempt from peer ${info.ip} (forged CF-Connecting-IP: ${info.spoofedHeaderValue}) on ${path}`)
        this.recordEvent({
          eventType: 'spoof_attempt',
          ip: info.ip,
          userAgent: ua,
          path,
          details: {
            forgedCfConnectingIp: info.spoofedHeaderValue,
            rawSocketIp: info.rawSocketIp,
            proxyPeerIp: info.proxyPeerIp
          }
        }).catch(() => {})

        if (settings.securityNotifyOnSpoofAttempt) {
          this.sendGotifyAlert({
            title: 'ABS Security: Direct-Origin Bypass / Header Spoof',
            priority: 8,
            dedupKey: cooldownKey,
            cooldownMs: 15 * 60 * 1000,
            message: [
              `**Real Peer IP:** \`${info.ip}\``,
              `**Forged CF-Connecting-IP:** \`${info.spoofedHeaderValue}\``,
              `**Proxy Socket IP:** \`${info.rawSocketIp}\``,
              `**Path:** \`${path || '/'}\``,
              `**User-Agent:** ${ua || 'Unknown'}`
            ].join('\n')
          }).catch(() => {})
        }
      }
    }

    next()
  }

  /**
   * Guard for POST /login: runs BEFORE upstream RateLimiterFactory and passport.authenticate.
   * Silently returns HTTP 401 (no RateLimit-* / Retry-After headers) with randomized jitter.
   */
  async loginBanGuardMiddleware(req, res, next) {
    if (!this.isEnabled()) return next()
    const info = this.getClientInfo(req)
    const ban = this.getActiveBan(info.ip)
    if (!ban) return next()

    this.recordBlockedRequest(ban, info, req)
    await this.silentDelay()
    return res.sendStatus(401)
  }

  /**
   * Guard for POST /auth/refresh: silently rejects banned IPs with 401.
   */
  async refreshBanGuardMiddleware(req, res, next) {
    if (!this.isEnabled()) return next()
    const info = this.getClientInfo(req)
    const ban = this.getActiveBan(info.ip)
    if (!ban) return next()

    this.recordBlockedRequest(ban, info, req)
    await this.silentDelay()
    return res.status(401).json({ error: 'Invalid refresh token' })
  }

  /**
   * Guard for /api/* routes: silently rejects banned IPs with 401.
   */
  apiBanGuardMiddleware(req, res, next) {
    if (!this.isEnabled()) return next()
    const info = this.getClientInfo(req)
    const ban = this.getActiveBan(info.ip)
    if (!ban) return next()

    this.recordBlockedRequest(ban, info, req)
    return res.sendStatus(401)
  }

  /**
   * Guard for Socket.IO auth event.
   * @param {any} socket
   * @returns {boolean}
   */
  isSocketBanned(socket) {
    if (!this.isEnabled()) return false
    const info = this.getClientInfo(socket?.handshake)
    const ban = this.getActiveBan(info.ip)
    if (!ban) return false

    this.recordBlockedRequest(ban, info, {
      originalUrl: '/socket.io',
      headers: socket?.handshake?.headers || {}
    })
    return true
  }

  /**
   * Shared per-IP sliding-window tracker, persistent ban trigger, and early-warning Gotify alerter.
   *
   * @param {import('express').Request} req
   * @param {{ eventType: string, username?: string|null, reason: string, defaultPath?: string }} opts
   */
  async recordAuthFailure(req, { eventType, username = null, reason, defaultPath = '/login' }) {
    const settings = this.getSettings()
    const info = this.getClientInfo(req)
    const ip = info.ip
    const ua = req?.headers?.['user-agent'] || null
    const path = req?.originalUrl || req?.url || defaultPath
    const cleanUsername = typeof username === 'string' ? username.trim() : username ? String(username) : ''
    const now = Date.now()
    const allowlisted = this.isAllowlisted(ip)

    // Synchronously update sliding window & ban cache BEFORE any await so sequential requests cannot race
    let shouldBan = false
    let currentFailuresCount = 0
    let usernamesTried = []

    if (settings.securityEnabled && ip && ip !== 'unknown') {
      const windowCutoff = now - settings.securityWindowMinutes * 60 * 1000
      let windowEntry = this.failureWindows.get(ip)
      if (!windowEntry) {
        windowEntry = { timestamps: [], usernames: [] }
        this.failureWindows.set(ip, windowEntry)
      }

      windowEntry.timestamps = windowEntry.timestamps.filter((ts) => ts >= windowCutoff)
      windowEntry.timestamps.push(now)
      if (cleanUsername && !windowEntry.usernames.includes(cleanUsername)) {
        windowEntry.usernames.push(cleanUsername)
        if (windowEntry.usernames.length > 10) {
          windowEntry.usernames = windowEntry.usernames.slice(-10)
        }
      }

      currentFailuresCount = windowEntry.timestamps.length
      usernamesTried = [...windowEntry.usernames]

      if (!allowlisted && currentFailuresCount >= settings.securityMaxFailedAttempts) {
        shouldBan = true
        const banDurationMs = settings.securityBanDurationMinutes * 60 * 1000
        const expiresAt = now + banDurationMs
        const banRecord = {
          ip,
          reason: `Exceeded ${settings.securityMaxFailedAttempts} failed auth attempts in ${settings.securityWindowMinutes}m`,
          failedAttempts: currentFailuresCount,
          blockedCount: 0,
          dirtyBlockedCount: false,
          usernamesTried,
          country: info.country || null,
          userAgent: ua ? String(ua).slice(0, 255) : null,
          cfRay: info.cfRay || null,
          isManual: false,
          bannedAt: now,
          expiresAt
        }
        this.activeBans.set(ip, banRecord)
        this.failureWindows.delete(ip)
      }
    }

    await this.recordEvent({
      eventType,
      ip,
      username: cleanUsername || null,
      country: info.country,
      userAgent: ua,
      path,
      details: {
        reason,
        failuresInWindow: currentFailuresCount,
        allowlisted,
        viaCloudflare: info.viaCloudflare,
        cfRay: info.cfRay
      }
    })

    if (!settings.securityEnabled) return

    if (shouldBan) {
      const ban = this.activeBans.get(ip)
      Logger.warn(`[SecurityManager] SILENT BAN activated for IP ${ip} (${info.country || 'unknown'}) for ${settings.securityBanDurationMinutes}m after ${currentFailuresCount} failed auth attempts. Usernames: ${usernamesTried.join(', ')}`)

      await this.persistBan(ban)
      await this.recordEvent({
        eventType: 'ip_banned',
        ip,
        username: usernamesTried[usernamesTried.length - 1] || cleanUsername || null,
        country: info.country,
        userAgent: ua,
        path,
        details: {
          failedAttempts: currentFailuresCount,
          windowMinutes: settings.securityWindowMinutes,
          banDurationMinutes: settings.securityBanDurationMinutes,
          usernamesTried,
          expiresAt: ban?.expiresAt,
          cfRay: info.cfRay
        }
      })

      if (settings.securityNotifyOnBan) {
        const expiryStr = ban ? new Date(ban.expiresAt).toLocaleString() : ''
        await this.sendGotifyAlert({
          title: `ABS Security: IP Banned (${ip})`,
          priority: 8,
          dedupKey: `ban:${ip}`,
          cooldownMs: 60 * 1000,
          message: [
            `**Real Client IP:** \`${ip}\`${info.country ? ` (${info.country})` : ''}`,
            `**Action:** ${settings.securityBanDurationMinutes}-minute silent ban`,
            `**Reason:** ${currentFailuresCount} failed attempts in ${settings.securityWindowMinutes}-minute window`,
            `**Usernames Tried:** ${usernamesTried.length ? usernamesTried.map((u) => `\`${u}\``).join(', ') : 'N/A'}`,
            `**Ban Expires:** ${expiryStr}`,
            `**User-Agent:** ${ua || 'Unknown'}`,
            info.cfRay ? `**CF-Ray:** \`${info.cfRay}\`` : null
          ]
            .filter(Boolean)
            .join('\n')
        })
      }
      return
    }

    // Early Warning check (threshold OR root/admin target)
    let isTargetAdmin = cleanUsername.toLowerCase() === 'root'
    if (!isTargetAdmin && cleanUsername && Database.userModel) {
      try {
        const targetUser = await Database.userModel.getUserByUsername(cleanUsername.toLowerCase())
        if (targetUser?.isAdminOrUp) {
          isTargetAdmin = true
        }
      } catch {
        // Ignore lookup error
      }
    }

    const hitWarningThreshold = settings.securityNotifyOnWarning && currentFailuresCount === settings.securityWarningThreshold
    const hitAdminTarget = settings.securityNotifyOnAdminFailure && isTargetAdmin

    if (hitWarningThreshold || hitAdminTarget) {
      const triggerLabel = hitAdminTarget
        ? `Failed login targeting admin/root account \`${cleanUsername}\` (${currentFailuresCount}/${settings.securityMaxFailedAttempts} in ${settings.securityWindowMinutes}m)`
        : `Reached ${currentFailuresCount}/${settings.securityMaxFailedAttempts} failed auth attempts in ${settings.securityWindowMinutes}m`

      await this.sendGotifyAlert({
        title: `ABS Security Warning: ${ip}${hitAdminTarget ? ' (Admin Target)' : ''}`,
        priority: hitAdminTarget ? 7 : 5,
        dedupKey: hitAdminTarget ? `warn-admin:${ip}:${cleanUsername.toLowerCase()}` : `warn-thresh:${ip}`,
        cooldownMs: 10 * 60 * 1000,
        message: [
          `**Real Client IP:** \`${ip}\`${info.country ? ` (${info.country})` : ''}${allowlisted ? ' *(Allowlisted)*' : ''}`,
          `**Trigger:** ${triggerLabel}`,
          `**Last Reason:** ${reason}`,
          `**Usernames Tried:** ${usernamesTried.length ? usernamesTried.map((u) => `\`${u}\``).join(', ') : 'N/A'}`,
          `**User-Agent:** ${ua || 'Unknown'}`,
          info.cfRay ? `**CF-Ray:** \`${info.cfRay}\`` : null
        ]
          .filter(Boolean)
          .join('\n')
      })
    }
  }

  /**
   * Record a failed local login attempt, update sliding window, trigger silent ban at threshold,
   * and fire early warning / ban alerts to Gotify.
   *
   * @param {import('express').Request} req
   * @param {string} username
   * @param {string} reason
   */
  async recordFailedLogin(req, username, reason) {
    return this.recordAuthFailure(req, {
      eventType: 'failed_login',
      username,
      reason,
      defaultPath: '/login'
    })
  }

  /**
   * Record an invalid/forged refresh token attempt against POST /auth/refresh.
   * Ignores normal expired refresh tokens so sleeping clients are never penalized.
   *
   * @param {import('express').Request} req
   * @param {string} errorReason
   */
  async recordFailedRefresh(req, errorReason) {
    if (!errorReason || errorReason === 'Refresh token expired') return
    return this.recordAuthFailure(req, {
      eventType: 'failed_refresh',
      username: null,
      reason: errorReason,
      defaultPath: '/auth/refresh'
    })
  }

  /**
   * Record a successful login: clears failure window for IP and alerts on brand-new admin IPs.
   *
   * @param {import('express').Request} req
   * @param {import('../models/User')} user
   */
  async recordSuccessfulLogin(req, user) {
    const settings = this.getSettings()
    const info = this.getClientInfo(req)
    const ip = info.ip

    if (ip && ip !== 'unknown') {
      this.failureWindows.delete(ip)
    }

    if (!settings.securityEnabled || !user?.isAdminOrUp || !ip || ip === 'unknown') return

    let knownSet = this.knownAdminIps.get(user.id)
    if (!knownSet) {
      knownSet = new Set()
      this.knownAdminIps.set(user.id, knownSet)
    }

    if (!knownSet.has(ip)) {
      knownSet.add(ip)
      const ua = req?.headers?.['user-agent'] || null
      const path = req?.originalUrl || req?.url || '/login'

      Logger.info(`[SecurityManager] Admin "${user.username}" logged in from new IP ${ip} (${info.country || 'unknown'})`)

      await this.recordEvent({
        eventType: 'admin_new_ip_login',
        ip,
        username: user.username,
        country: info.country,
        userAgent: ua,
        path,
        details: {
          userType: user.type,
          viaCloudflare: info.viaCloudflare,
          cfRay: info.cfRay
        }
      })

      if (settings.securityNotifyOnAdminNewIp) {
        await this.sendGotifyAlert({
          title: `ABS Security: Admin Login from New IP`,
          priority: 6,
          dedupKey: `admin-ip:${user.id}:${ip}`,
          cooldownMs: 15 * 60 * 1000,
          message: [
            `**Admin User:** \`${user.username}\` (${user.type})`,
            `**New IP:** \`${ip}\`${info.country ? ` (${info.country})` : ''}`,
            `**Via Cloudflare:** ${info.viaCloudflare ? 'Yes' : 'No (Direct / LAN)'}`,
            `**User-Agent:** ${ua || 'Unknown'}`,
            info.cfRay ? `**CF-Ray:** \`${info.cfRay}\`` : null
          ]
            .filter(Boolean)
            .join('\n')
        })
      }
    }
  }

  /**
   * Persist or update a ban record in SQLite.
   */
  async persistBan(ban) {
    if (!Database.securityBanModel || !ban) return
    try {
      const existing = await Database.securityBanModel.findOne({ where: { ip: ban.ip } })
      const payload = {
        ip: ban.ip,
        reason: ban.reason,
        failedAttempts: ban.failedAttempts || 0,
        blockedCount: ban.blockedCount || 0,
        usernamesTried: ban.usernamesTried || [],
        country: ban.country || null,
        userAgent: ban.userAgent || null,
        cfRay: ban.cfRay || null,
        isManual: Boolean(ban.isManual),
        bannedAt: ban.bannedAt,
        expiresAt: ban.expiresAt
      }
      if (existing) {
        await existing.update(payload)
      } else {
        await Database.securityBanModel.create(payload)
      }
    } catch (err) {
      Logger.error(`[SecurityManager] Failed persisting ban for ${ban.ip}:`, err)
    }
  }

  /**
   * Manually ban an IP address.
   */
  async manualBanIp(ip, { durationMinutes = 60, reason = 'Manual admin ban', actorUsername = 'admin' } = {}) {
    const normIp = normalizeIp(ip)
    if (!normIp) {
      throw new Error('Invalid IP address')
    }
    const now = Date.now()
    const mins = Math.max(1, Number(durationMinutes) || 60)
    const ban = {
      ip: normIp,
      reason: String(reason || 'Manual admin ban').slice(0, 255),
      failedAttempts: 0,
      blockedCount: 0,
      dirtyBlockedCount: false,
      usernamesTried: [],
      country: null,
      userAgent: null,
      cfRay: null,
      isManual: true,
      bannedAt: now,
      expiresAt: now + mins * 60 * 1000
    }
    this.activeBans.set(normIp, ban)
    this.failureWindows.delete(normIp)
    await this.persistBan(ban)
    await this.recordEvent({
      eventType: 'manual_ban',
      ip: normIp,
      username: actorUsername,
      details: {
        reason: ban.reason,
        durationMinutes: mins,
        expiresAt: ban.expiresAt
      }
    })
    Logger.info(`[SecurityManager] Admin "${actorUsername}" manually banned IP ${normIp} for ${mins}m (${ban.reason})`)
    return ban
  }

  /**
   * Immediately unban an IP address (in-memory + SQLite).
   */
  async unbanIp(ip, actorUsername = 'admin') {
    const normIp = normalizeIp(ip) || String(ip || '').trim()
    if (!normIp) return false

    const existedInMem = this.activeBans.delete(normIp)
    this.failureWindows.delete(normIp)

    let deletedRows = 0
    if (Database.securityBanModel) {
      try {
        deletedRows = await Database.securityBanModel.destroy({ where: { ip: normIp } })
      } catch (err) {
        Logger.error(`[SecurityManager] Failed deleting ban for ${normIp}:`, err)
      }
    }

    const unbanned = existedInMem || deletedRows > 0
    if (unbanned) {
      await this.recordEvent({
        eventType: 'ip_unbanned',
        ip: normIp,
        username: actorUsername,
        details: { unbannedBy: actorUsername }
      })
      Logger.info(`[SecurityManager] Admin "${actorUsername}" unbanned IP ${normIp}`)
    }
    return unbanned
  }

  /**
   * Clear historical security events.
   */
  async clearEvents() {
    if (!Database.securityEventModel) return 0
    return Database.securityEventModel.destroy({ where: {} })
  }

  /**
   * Send a Gotify push notification (non-fatal on failure, with optional dedup cooldown).
   */
  async sendGotifyAlert({ title, message, priority = 5, dedupKey = null, cooldownMs = 0 }) {
    const settings = this.getSettings()
    const baseUrl = (settings.securityGotifyUrl || '').replace(/\/+$/, '')
    const token = settings.securityGotifyToken

    if (!baseUrl || !token) {
      return { sent: false, skipped: true, reason: 'Gotify URL or token not configured' }
    }

    const now = Date.now()
    if (dedupKey && cooldownMs > 0) {
      const lastSent = this.alertCooldowns.get(dedupKey) || 0
      if (now - lastSent < cooldownMs) {
        return { sent: false, skipped: true, reason: 'Cooldown active' }
      }
      this.alertCooldowns.set(dedupKey, now)
    }

    try {
      const res = await axios.post(
        `${baseUrl}/message`,
        {
          title,
          message,
          priority,
          extras: {
            'client::display': {
              contentType: 'text/markdown'
            }
          }
        },
        {
          headers: {
            'X-Gotify-Key': token
          },
          timeout: 5000
        }
      )
      return { sent: true, status: res.status }
    } catch (err) {
      const detail = err.response?.data?.errorDescription || err.response?.data?.error || err.message
      Logger.error(`[SecurityManager] Gotify delivery failed: ${detail}`)
      return { sent: false, error: detail }
    }
  }

  /**
   * Send a synchronous diagnostic test notification to Gotify and return status/latency.
   */
  async testGotify(actorUsername = 'admin') {
    const settings = this.getSettings()
    const baseUrl = (settings.securityGotifyUrl || '').replace(/\/+$/, '')
    const token = settings.securityGotifyToken

    if (!baseUrl || !token) {
      return {
        success: false,
        error: 'Gotify URL and App Token must be configured and saved first'
      }
    }

    const started = Date.now()
    try {
      const res = await axios.post(
        `${baseUrl}/message`,
        {
          title: 'Audiobookshelf Security: Test Notification',
          message: [
            `Gotify alerting is configured and reachable.`,
            `**Triggered By:** \`${actorUsername}\``,
            `**Threshold:** ${settings.securityMaxFailedAttempts} failures / ${settings.securityWindowMinutes}m → ${settings.securityBanDurationMinutes}m silent ban`,
            `**Timestamp:** ${new Date().toLocaleString()}`
          ].join('\n'),
          priority: 5,
          extras: {
            'client::display': {
              contentType: 'text/markdown'
            }
          }
        },
        {
          headers: {
            'X-Gotify-Key': token
          },
          timeout: 5000
        }
      )
      return {
        success: true,
        status: res.status,
        latencyMs: Date.now() - started
      }
    } catch (err) {
      const detail = err.response?.data?.errorDescription || err.response?.data?.error || err.message
      return {
        success: false,
        status: err.response?.status || null,
        latencyMs: Date.now() - started,
        error: detail
      }
    }
  }

  /**
   * Build admin dashboard overview payload.
   */
  async getOverview({ eventType = '', ip = '', limit = 100 } = {}) {
    const now = Date.now()
    const last24h = now - 24 * 3600 * 1000

    // Clean expired entries in memory first
    const activeBans = []
    for (const [banIp, ban] of this.activeBans.entries()) {
      if (ban.expiresAt <= now) {
        this.activeBans.delete(banIp)
        continue
      }
      activeBans.push({
        ip: ban.ip,
        reason: ban.reason,
        failedAttempts: ban.failedAttempts,
        blockedCount: ban.blockedCount,
        usernamesTried: ban.usernamesTried || [],
        country: ban.country,
        userAgent: ban.userAgent,
        cfRay: ban.cfRay,
        isManual: ban.isManual,
        bannedAt: ban.bannedAt,
        expiresAt: ban.expiresAt,
        remainingMs: Math.max(0, ban.expiresAt - now)
      })
    }
    activeBans.sort((a, b) => b.bannedAt - a.bannedAt)

    let failedLogins24h = 0
    let blockedRequests24h = 0
    let uniqueAttackingIps24h = 0
    let recentEvents = []

    if (Database.securityEventModel) {
      try {
        const events24h = await Database.securityEventModel.findAll({
          where: {
            eventTime: { [Op.gte]: last24h }
          },
          attributes: ['eventType', 'ip', 'details']
        })

        const attackingIps = new Set()
        for (const ev of events24h) {
          if (ev.eventType === 'failed_login') {
            failedLogins24h++
            if (ev.ip) attackingIps.add(ev.ip)
          } else if (ev.eventType === 'ip_banned' || ev.eventType === 'spoof_attempt') {
            if (ev.ip) attackingIps.add(ev.ip)
          } else if (ev.eventType === 'banned_request_blocked') {
            blockedRequests24h++
          }
        }
        uniqueAttackingIps24h = attackingIps.size

        // Also include live in-memory blockedCount from active bans created in last 24h if higher
        const memBlockedTotal = activeBans.reduce((sum, b) => sum + (b.blockedCount || 0), 0)
        if (memBlockedTotal > blockedRequests24h) {
          blockedRequests24h = memBlockedTotal
        }

        const where = {}
        if (eventType && typeof eventType === 'string') {
          where.eventType = eventType.trim()
        }
        if (ip && typeof ip === 'string') {
          where.ip = { [Op.like]: `%${ip.trim()}%` }
        }

        const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 500)
        const rows = await Database.securityEventModel.findAll({
          where,
          order: [['eventTime', 'DESC']],
          limit: safeLimit
        })
        recentEvents = rows.map((r) => ({
          id: r.id,
          eventType: r.eventType,
          ip: r.ip,
          username: r.username,
          country: r.country,
          userAgent: r.userAgent,
          path: r.path,
          details: r.details,
          eventTime: Number(r.eventTime)
        }))
      } catch (err) {
        Logger.error('[SecurityManager] Failed loading security overview events:', err)
      }
    }

    let settings = Database.serverSettings?.securitySettingsForAdmin
    if (!settings) {
      const raw = this.getSettings()
      const { securityGotifyToken, ...safeSettings } = raw
      settings = { ...safeSettings, hasGotifyToken: Boolean(securityGotifyToken) }
    }
    return {
      kpis: {
        activeBansCount: activeBans.length,
        failedLogins24h,
        blockedRequests24h,
        uniqueAttackingIps24h
      },
      activeBans,
      recentEvents,
      settings
    }
  }
}

module.exports = SecurityManager
