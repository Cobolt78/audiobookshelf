const os = require('os')
const { expect } = require('chai')
const express = require('express')
const http = require('http')
const axios = require('axios')
const sinon = require('sinon')
const { Sequelize } = require('sequelize')

const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')
const ServerSettings = require('../../../server/objects/settings/ServerSettings')
const SecurityManager = require('../../../server/managers/SecurityManager')

function listen(app) {
  const server = http.createServer(app)
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port })
    })
  })
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()))
  })
}

function httpRequest(port, path, { method = 'POST', headers = {}, body = '{}' } = {}) {
  return new Promise((resolve, reject) => {
    const hasBody = method !== 'GET' && method !== 'HEAD'
    const reqHeaders = {
      'User-Agent': 'security-test-client',
      ...headers
    }
    if (hasBody) {
      reqHeaders['Content-Type'] = 'application/json'
      reqHeaders['Content-Length'] = Buffer.byteLength(body)
    }
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: reqHeaders
      },
      (res) => {
        let data = ''
        res.on('data', (chunk) => {
          data += chunk
        })
        res.on('end', () => {
          resolve({ status: res.statusCode, body: data, headers: res.headers })
        })
      }
    )
    req.on('error', reject)
    if (hasBody) {
      req.write(body)
    }
    req.end()
  })
}

function cfReq(clientIp, { country = 'AU', cfRay = 'ray-123', userAgent = 'Mozilla/5.0', path = '/login' } = {}) {
  return {
    socket: { remoteAddress: '::ffff:192.168.61.249' },
    headers: {
      'x-real-ip': '104.16.10.20',
      'x-forwarded-for': `${clientIp}, 104.16.10.20`,
      'cf-connecting-ip': clientIp,
      'cf-ipcountry': country,
      'cf-ray': cfRay,
      'user-agent': userAgent
    },
    originalUrl: path
  }
}

describe('SecurityManager', () => {
  let sequelize
  let securityManager
  let axiosPostStub
  let axiosGetStub

  let prevMetadataPath

  beforeEach(async () => {
    prevMetadataPath = global.MetadataPath
    global.MetadataPath = os.tmpdir()
    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
    sinon.stub(Logger, 'debug')

    axiosPostStub = sinon.stub(axios, 'post').resolves({ status: 200, data: { id: 1 } })
    axiosGetStub = sinon.stub(axios, 'get').rejects(new Error('offline test'))

    sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    Database.sequelize = sequelize
    await Database.buildModels()

    const ss = new ServerSettings()
    ss.securityEnabled = true
    ss.securityMaxFailedAttempts = 6
    ss.securityWindowMinutes = 15
    ss.securityBanDurationMinutes = 60
    ss.securityTrustedProxies = '127.0.0.1, ::1, 192.168.61.249'
    ss.securityAllowlistIps = '192.168.61.0/24, 127.0.0.1, ::1, 100.105.0.0/16'
    ss.securityVerifyCloudflareIp = true
    ss.securityGotifyUrl = 'http://192.168.61.225:8888'
    ss.securityGotifyToken = 'test-gotify-secret'
    ss.securityWarningThreshold = 3
    Database.serverSettings = ss
    global.ServerSettings = ss

    securityManager = new SecurityManager()
    securityManager.silentDelayEnabled = false
    await securityManager.init()
  })

  afterEach(async () => {
    if (securityManager) {
      await securityManager.stop()
    }
    if (sequelize) {
      await sequelize.close()
    }
    sinon.restore()
    delete global.ServerSettings
    Database.serverSettings = null
    if (prevMetadataPath === undefined) delete global.MetadataPath
    else global.MetadataPath = prevMetadataPath
  })

  it('tracks failed attempts by real client IP in a 15-minute sliding window and bans on attempt 6', async () => {
    const attackerIp = '203.0.113.50'

    for (let i = 1; i <= 5; i++) {
      await securityManager.recordFailedLogin(cfReq(attackerIp), `user${i}`, 'Invalid password')
      expect(securityManager.getActiveBan(attackerIp)).to.equal(null)
    }

    await securityManager.recordFailedLogin(cfReq(attackerIp), 'user6', 'Invalid password')

    const ban = securityManager.getActiveBan(attackerIp)
    expect(ban).to.exist
    expect(ban.ip).to.equal(attackerIp)
    expect(ban.failedAttempts).to.equal(6)
    expect(ban.country).to.equal('AU')
    expect(ban.usernamesTried).to.deep.equal(['user1', 'user2', 'user3', 'user4', 'user5', 'user6'])

    // Verify persisted in SQLite
    const dbBan = await Database.securityBanModel.findOne({ where: { ip: attackerIp } })
    expect(dbBan).to.exist
    expect(dbBan.failedAttempts).to.equal(6)
  })

  it('expires failures outside the 15-minute sliding window', async () => {
    const clock = sinon.useFakeTimers({ now: 1_700_000_000_000, shouldAdvanceTime: false })
    try {
      const ip = '203.0.113.60'
      for (let i = 0; i < 5; i++) {
        await securityManager.recordFailedLogin(cfReq(ip), 'alice', 'Invalid password')
      }
      expect(securityManager.getActiveBan(ip)).to.equal(null)

      // Advance 16 minutes -> previous 5 attempts expire out of sliding window
      clock.tick(16 * 60 * 1000)
      await securityManager.recordFailedLogin(cfReq(ip), 'alice', 'Invalid password')
      expect(securityManager.getActiveBan(ip)).to.equal(null)
      expect(securityManager.failureWindows.get(ip).timestamps).to.have.lengthOf(1)
    } finally {
      clock.restore()
    }
  })

  it('silently rejects banned IPs on /login, /auth/refresh, /api/*, and Socket.IO with zero RateLimit headers', async () => {
    const bannedIp = '198.51.100.88'
    await securityManager.manualBanIp(bannedIp, { durationMinutes: 60, reason: 'test ban' })

    const app = express()
    app.use(securityManager.requestContextMiddleware.bind(securityManager))

    let downstreamLoginCalled = false
    app.post('/login', securityManager.loginBanGuardMiddleware.bind(securityManager), (req, res) => {
      downstreamLoginCalled = true
      res.status(200).json({ ok: true })
    })

    app.post('/auth/refresh', securityManager.refreshBanGuardMiddleware.bind(securityManager), (req, res) => {
      res.status(200).json({ ok: true })
    })

    app.use('/api', securityManager.apiBanGuardMiddleware.bind(securityManager), (req, res) => {
      res.status(200).json({ libraries: [] })
    })

    const { server, port } = await listen(app)
    try {
      // Simulate request arriving via localhost trusted proxy + Cloudflare peer
      const proxyHeaders = {
        'x-real-ip': '104.16.10.20',
        'x-forwarded-for': `${bannedIp}, 104.16.10.20`,
        'cf-connecting-ip': bannedIp,
        'cf-ipcountry': 'RU'
      }

      const loginRes = await httpRequest(port, '/login', { method: 'POST', headers: proxyHeaders })
      expect(loginRes.status).to.equal(401)
      expect(loginRes.body).to.equal('Unauthorized')
      expect(downstreamLoginCalled).to.equal(false)
      expect(loginRes.headers['ratelimit-limit']).to.equal(undefined)
      expect(loginRes.headers['retry-after']).to.equal(undefined)

      const refreshRes = await httpRequest(port, '/auth/refresh', { method: 'POST', headers: proxyHeaders })
      expect(refreshRes.status).to.equal(401)

      const apiRes = await httpRequest(port, '/api/libraries', { method: 'GET', headers: proxyHeaders })
      expect(apiRes.status).to.equal(401)

      // Socket check
      const socketBanned = securityManager.isSocketBanned({
        handshake: {
          address: '192.168.61.249',
          headers: proxyHeaders
        }
      })
      expect(socketBanned).to.equal(true)

      // Legitimate unbanned IP passes cleanly
      const legitHeaders = {
        'x-real-ip': '104.16.10.20',
        'x-forwarded-for': '203.0.113.10, 104.16.10.20',
        'cf-connecting-ip': '203.0.113.10'
      }
      const legitLogin = await httpRequest(port, '/login', { method: 'POST', headers: legitHeaders })
      expect(legitLogin.status).to.equal(200)
      expect(downstreamLoginCalled).to.equal(true)
    } finally {
      await closeServer(server)
    }
  })

  it('persists active bans across restarts and prunes expired bans on init', async () => {
    const activeIp = '203.0.113.71'
    const expiredIp = '203.0.113.72'
    const now = Date.now()

    await Database.securityBanModel.create({
      ip: activeIp,
      reason: 'Persisted ban',
      failedAttempts: 6,
      blockedCount: 2,
      usernamesTried: ['admin'],
      bannedAt: now - 1000,
      expiresAt: now + 30 * 60 * 1000
    })

    await Database.securityBanModel.create({
      ip: expiredIp,
      reason: 'Expired ban',
      failedAttempts: 6,
      blockedCount: 0,
      usernamesTried: ['root'],
      bannedAt: now - 120 * 60 * 1000,
      expiresAt: now - 1000
    })

    const freshManager = new SecurityManager()
    await freshManager.init()
    try {
      expect(freshManager.getActiveBan(activeIp)).to.exist
      expect(freshManager.getActiveBan(expiredIp)).to.equal(null)
      const expiredRow = await Database.securityBanModel.findOne({ where: { ip: expiredIp } })
      expect(expiredRow).to.equal(null)
    } finally {
      await freshManager.stop()
    }
  })

  it('never bans allowlisted LAN, loopback, or NetBird 100.105.x.x IPs', async () => {
    const allowlistedIps = ['192.168.61.50', '100.105.12.34', '127.0.0.1']

    for (const ip of allowlistedIps) {
      for (let i = 0; i < 8; i++) {
        await securityManager.recordFailedLogin(
          { socket: { remoteAddress: ip }, headers: {} },
          'alice',
          'Invalid password'
        )
      }
      expect(securityManager.getActiveBan(ip)).to.equal(null)
    }
  })

  it('fires Gotify alerts for early warning, root/admin target, bans, spoof attempts, and admin new-IP logins', async () => {
    const ip = '203.0.113.99'

    // 1. Root target triggers immediate alert on attempt #1
    await securityManager.recordFailedLogin(cfReq(ip), 'root', 'Invalid password')
    expect(axiosPostStub.calledOnce).to.equal(true)
    expect(axiosPostStub.firstCall.args[0]).to.equal('http://192.168.61.225:8888/message')
    expect(axiosPostStub.firstCall.args[2].headers['X-Gotify-Key']).to.equal('test-gotify-secret')
    expect(axiosPostStub.firstCall.args[1].title).to.include('Admin Target')

    // 2. Threshold warning at attempt #3 (non-admin username)
    await securityManager.recordFailedLogin(cfReq(ip), 'bob', 'Invalid password')
    await securityManager.recordFailedLogin(cfReq(ip), 'charlie', 'Invalid password')
    expect(axiosPostStub.callCount).to.equal(2)
    expect(axiosPostStub.secondCall.args[1].title).to.include('Warning')

    // 3. Attempts 4, 5, 6 -> Ban alert at #6
    await securityManager.recordFailedLogin(cfReq(ip), 'dave', 'Invalid password')
    await securityManager.recordFailedLogin(cfReq(ip), 'eve', 'Invalid password')
    await securityManager.recordFailedLogin(cfReq(ip), 'frank', 'Invalid password')
    expect(axiosPostStub.callCount).to.equal(3)
    expect(axiosPostStub.thirdCall.args[1].title).to.include('IP Banned')
    expect(axiosPostStub.thirdCall.args[1].priority).to.equal(8)

    // 4. Spoof attempt alert via requestContextMiddleware
    const spoofReq = {
      socket: { remoteAddress: '192.168.61.249' },
      headers: {
        'x-real-ip': '198.51.100.77',
        'cf-connecting-ip': '127.0.0.1',
        'user-agent': 'evil-bot'
      },
      originalUrl: '/login'
    }
    await new Promise((resolve) => securityManager.requestContextMiddleware(spoofReq, {}, resolve))
    // Give non-blocking alert promise a tick
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(axiosPostStub.callCount).to.equal(4)
    expect(axiosPostStub.getCall(3).args[1].title).to.include('Spoof')

    // 5. Admin login from brand-new IP triggers alert once, not twice
    const adminUser = { id: 'admin-1', username: 'Cobolt78', type: 'admin', isAdminOrUp: true }
    await securityManager.recordSuccessfulLogin(cfReq('125.253.24.50'), adminUser)
    expect(axiosPostStub.callCount).to.equal(5)
    expect(axiosPostStub.getCall(4).args[1].title).to.include('Admin Login from New IP')

    await securityManager.recordSuccessfulLogin(cfReq('125.253.24.50'), adminUser)
    expect(axiosPostStub.callCount).to.equal(5)
  })

  it('supports manual unban and never leaks securityGotifyToken in overview or toJSONForBrowser', async () => {
    const ip = '203.0.113.120'
    await securityManager.manualBanIp(ip, { durationMinutes: 60, reason: 'manual test', actorUsername: 'Cobolt78' })
    expect(securityManager.getActiveBan(ip)).to.exist

    const overview = await securityManager.getOverview()
    expect(overview.kpis.activeBansCount).to.equal(1)
    expect(overview.settings.hasGotifyToken).to.equal(true)
    expect(overview.settings.securityGotifyToken).to.equal(undefined)

    const browserSettings = Database.serverSettings.toJSONForBrowser()
    expect(browserSettings.securityGotifyToken).to.equal(undefined)

    const unbanned = await securityManager.unbanIp(ip, 'Cobolt78')
    expect(unbanned).to.equal(true)
    expect(securityManager.getActiveBan(ip)).to.equal(null)
  })

  it('tracks invalid refresh token attempts toward silent ban while ignoring normal expired tokens', async () => {
    const ip = '203.0.113.150'

    // Normal expired tokens should never accumulate toward a ban
    for (let i = 0; i < 10; i++) {
      await securityManager.recordFailedRefresh(cfReq(ip, { path: '/auth/refresh' }), 'Refresh token expired')
    }
    expect(securityManager.getActiveBan(ip)).to.equal(null)

    // 6 malformed/invalid refresh token attempts trigger a ban
    for (let i = 0; i < 6; i++) {
      await securityManager.recordFailedRefresh(cfReq(ip, { path: '/auth/refresh' }), 'Invalid refresh token')
    }
    expect(securityManager.getActiveBan(ip)).to.exist
  })
})
