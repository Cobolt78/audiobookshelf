const net = require('net')
const axios = require('axios')
const Logger = require('../Logger')

const DEFAULT_TRUSTED_PROXIES = '127.0.0.1, ::1, 192.168.61.249'

// Official Cloudflare IPv4 ranges (https://www.cloudflare.com/ips-v4)
const DEFAULT_CLOUDFLARE_IPV4_CIDRS = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22'
]

// Official Cloudflare IPv6 ranges (https://www.cloudflare.com/ips-v6)
const DEFAULT_CLOUDFLARE_IPV6_CIDRS = [
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32'
]

let activeCloudflareIpv4Cidrs = [...DEFAULT_CLOUDFLARE_IPV4_CIDRS]
let activeCloudflareIpv6Cidrs = [...DEFAULT_CLOUDFLARE_IPV6_CIDRS]

/**
 * Normalize an IP address string (handles ::ffff: IPv4-mapped IPv6, brackets, ports, zone IDs).
 * @param {string|null|undefined} raw
 * @returns {string}
 */
function normalizeIp(raw) {
  if (!raw || typeof raw !== 'string') return ''
  let ip = raw.trim()
  if (!ip) return ''

  // Strip surrounding brackets e.g. [::1]:1234 -> ::1
  if (ip.startsWith('[')) {
    const closeIdx = ip.indexOf(']')
    if (closeIdx !== -1) {
      ip = ip.slice(1, closeIdx)
    }
  } else if (ip.includes('.') && ip.includes(':') && !ip.startsWith('::')) {
    // Handle IPv4 with port e.g. 203.0.113.5:54321
    const parts = ip.split(':')
    if (parts.length === 2 && net.isIPv4(parts[0])) {
      ip = parts[0]
    }
  }

  // Strip IPv6 zone index e.g. fe80::1%eth0
  const zoneIdx = ip.indexOf('%')
  if (zoneIdx !== -1) {
    ip = ip.slice(0, zoneIdx)
  }

  ip = ip.toLowerCase()

  // Strip IPv4-mapped IPv6 prefix ::ffff:
  if (ip.startsWith('::ffff:')) {
    const v4 = ip.slice(7)
    if (net.isIPv4(v4)) {
      ip = v4
    }
  }

  return net.isIP(ip) ? ip : ''
}

/**
 * Convert an IPv4 address to an unsigned 32-bit integer.
 * @param {string} ip
 * @returns {number|null}
 */
function ipv4ToInt(ip) {
  if (!net.isIPv4(ip)) return null
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((n) => isNaN(n) || n < 0 || n > 255)) return null
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
}

/**
 * Parse an IPv6 address into a 128-bit BigInt.
 * @param {string} ip
 * @returns {bigint|null}
 */
function ipv6ToBigInt(ip) {
  if (!net.isIPv6(ip)) return null

  let expanded = ip.toLowerCase()
  // Handle embedded IPv4 suffix e.g. ::ffff:192.0.2.128
  const lastColon = expanded.lastIndexOf(':')
  if (lastColon !== -1 && expanded.slice(lastColon + 1).includes('.')) {
    const v4Int = ipv4ToInt(expanded.slice(lastColon + 1))
    if (v4Int === null) return null
    const hi = ((v4Int >>> 16) & 0xffff).toString(16)
    const lo = (v4Int & 0xffff).toString(16)
    expanded = `${expanded.slice(0, lastColon)}:${hi}:${lo}`
  }

  const halves = expanded.split('::')
  if (halves.length > 2) return null

  const left = halves[0] ? halves[0].split(':').filter(Boolean) : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : []
  const missing = 8 - (left.length + right.length)
  if (halves.length === 1 && left.length !== 8) return null
  if (halves.length === 2 && missing < 0) return null

  const groups = halves.length === 2 ? [...left, ...Array(missing).fill('0'), ...right] : left
  if (groups.length !== 8) return null

  let result = 0n
  for (const g of groups) {
    const val = parseInt(g, 16)
    if (isNaN(val) || val < 0 || val > 0xffff) return null
    result = (result << 16n) | BigInt(val)
  }
  return result
}

/**
 * Match an IPv4 or IPv6 address against an exact IP or CIDR range.
 * @param {string} ip
 * @param {string} cidr
 * @returns {boolean}
 */
function ipInCidr(ip, cidr) {
  const normIp = normalizeIp(ip)
  if (!normIp || !cidr || typeof cidr !== 'string') return false

  const [rawRange, bitsStr] = cidr.trim().split('/')
  const normRange = normalizeIp(rawRange)
  if (!normRange) return false

  if (bitsStr === undefined || bitsStr === '') {
    return normIp === normRange
  }

  const bits = Number(bitsStr)
  if (!Number.isInteger(bits) || bits < 0) return false

  const ipVer = net.isIP(normIp)
  const rangeVer = net.isIP(normRange)
  if (ipVer !== rangeVer) return false

  if (ipVer === 4) {
    if (bits > 32) return false
    const ipInt = ipv4ToInt(normIp)
    const rangeInt = ipv4ToInt(normRange)
    if (ipInt === null || rangeInt === null) return false
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
    return (ipInt & mask) === (rangeInt & mask)
  }

  if (ipVer === 6) {
    if (bits > 128) return false
    const ipBig = ipv6ToBigInt(normIp)
    const rangeBig = ipv6ToBigInt(normRange)
    if (ipBig === null || rangeBig === null) return false
    if (bits === 0) return true
    const shift = BigInt(128 - bits)
    return (ipBig >> shift) === (rangeBig >> shift)
  }

  return false
}

/**
 * Parse a comma/whitespace-separated string or array into a normalized list of entries.
 * @param {string|string[]|null|undefined} listOrCsv
 * @returns {string[]}
 */
function parseIpList(listOrCsv) {
  if (!listOrCsv) return []
  if (Array.isArray(listOrCsv)) {
    return listOrCsv.map((s) => String(s).trim()).filter(Boolean)
  }
  if (typeof listOrCsv === 'string') {
    return listOrCsv
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter(Boolean)
  }
  return []
}

/**
 * Check whether an IP matches any IP or CIDR entry in a list/CSV.
 * @param {string} ip
 * @param {string|string[]|null|undefined} listOrCsv
 * @returns {boolean}
 */
function isIpInList(ip, listOrCsv) {
  const normIp = normalizeIp(ip)
  if (!normIp) return false
  const entries = parseIpList(listOrCsv)
  for (const entry of entries) {
    if (ipInCidr(normIp, entry)) return true
  }
  return false
}

/**
 * Check if an IP belongs to Cloudflare's edge network ranges.
 * @param {string} ip
 * @returns {boolean}
 */
function isCloudflareIp(ip) {
  const normIp = normalizeIp(ip)
  if (!normIp) return false
  if (net.isIPv4(normIp)) {
    return activeCloudflareIpv4Cidrs.some((cidr) => ipInCidr(normIp, cidr))
  }
  if (net.isIPv6(normIp)) {
    return activeCloudflareIpv6Cidrs.some((cidr) => ipInCidr(normIp, cidr))
  }
  return false
}

/**
 * Refresh Cloudflare IPv4/IPv6 CIDR lists in background.
 * @returns {Promise<boolean>}
 */
async function refreshCloudflareIps() {
  try {
    const [v4Res, v6Res] = await Promise.all([
      axios.get('https://www.cloudflare.com/ips-v4', { timeout: 5000, responseType: 'text' }),
      axios.get('https://www.cloudflare.com/ips-v6', { timeout: 5000, responseType: 'text' })
    ])

    const parseCidrs = (text, ver) =>
      String(text || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => {
          if (!line) return false
          const [base, bits] = line.split('/')
          if (ver === 4) return net.isIPv4(base) && (!bits || (Number(bits) >= 0 && Number(bits) <= 32))
          return net.isIPv6(base) && (!bits || (Number(bits) >= 0 && Number(bits) <= 128))
        })

    const nextV4 = parseCidrs(v4Res.data, 4)
    const nextV6 = parseCidrs(v6Res.data, 6)

    if (nextV4.length >= 5 && nextV6.length >= 3) {
      activeCloudflareIpv4Cidrs = nextV4
      activeCloudflareIpv6Cidrs = nextV6
      Logger.debug(`[clientIp] Refreshed Cloudflare IP ranges (${nextV4.length} IPv4, ${nextV6.length} IPv6)`)
      return true
    }
    return false
  } catch (error) {
    Logger.debug(`[clientIp] Could not refresh Cloudflare IP ranges (using bundled list): ${error.message}`)
    return false
  }
}

/**
 * Reset active Cloudflare CIDRs back to bundled defaults (mainly for tests).
 */
function resetCloudflareIps() {
  activeCloudflareIpv4Cidrs = [...DEFAULT_CLOUDFLARE_IPV4_CIDRS]
  activeCloudflareIpv6Cidrs = [...DEFAULT_CLOUDFLARE_IPV6_CIDRS]
}

/**
 * Extract lowercase header map from an Express req or Socket.IO handshake.
 * @param {any} reqOrHandshake
 * @returns {Record<string, string>}
 */
function getHeadersMap(reqOrHandshake) {
  const rawHeaders = reqOrHandshake?.headers || {}
  const map = {}
  for (const key of Object.keys(rawHeaders)) {
    const val = rawHeaders[key]
    if (typeof val === 'string') {
      map[key.toLowerCase()] = val
    } else if (Array.isArray(val) && val.length) {
      map[key.toLowerCase()] = String(val[0])
    }
  }
  return map
}

/**
 * Sanitize short metadata header (e.g. CF-IPCountry, CF-Ray).
 * @param {string|undefined} val
 * @param {number} [maxLen=64]
 * @returns {string|null}
 */
function sanitizeHeader(val, maxLen = 64) {
  if (!val || typeof val !== 'string') return null
  const clean = val.replace(/[\r\n\t]/g, '').trim()
  return clean ? clean.slice(0, maxLen) : null
}

/**
 * Resolve Synology's immediate peer IP from X-Real-IP or right-to-left X-Forwarded-For.
 * Never trusts left-most X-Forwarded-For or X-Client-IP.
 * @param {Record<string, string>} headers
 * @param {string|string[]} trustedProxies
 * @returns {string}
 */
function extractProxyPeerIp(headers, trustedProxies) {
  const xRealIp = normalizeIp(headers['x-real-ip'])
  if (xRealIp && !isIpInList(xRealIp, trustedProxies)) {
    return xRealIp
  }

  const xff = headers['x-forwarded-for']
  if (xff && typeof xff === 'string') {
    const candidates = xff
      .split(',')
      .map((part) => normalizeIp(part))
      .filter(Boolean)

    // Walk right-to-left so spoofed left-side values injected by clients are ignored
    for (let i = candidates.length - 1; i >= 0; i--) {
      if (!isIpInList(candidates[i], trustedProxies)) {
        return candidates[i]
      }
    }
    if (candidates.length > 0) {
      return candidates[candidates.length - 1]
    }
  }

  return xRealIp || ''
}

/**
 * Resolve the real client IP & proxy metadata from an Express Request or Socket.IO handshake.
 *
 * @param {any} reqOrHandshake
 * @param {{ trustedProxies?: string|string[], verifyCloudflareIp?: boolean }} [options]
 * @returns {{
 *   ip: string,
 *   rawSocketIp: string,
 *   proxyPeerIp: string|null,
 *   viaTrustedProxy: boolean,
 *   viaCloudflare: boolean,
 *   country: string|null,
 *   cfRay: string|null,
 *   spoofAttempt: boolean,
 *   spoofedHeaderValue?: string
 * }}
 */
function resolveClientIp(reqOrHandshake, options = {}) {
  const rawAddr = reqOrHandshake?.socket?.remoteAddress || reqOrHandshake?.connection?.remoteAddress || reqOrHandshake?.address || ''
  const rawSocketIp = normalizeIp(rawAddr)

  const trustedProxies = options.trustedProxies ?? global.ServerSettings?.securityTrustedProxies ?? DEFAULT_TRUSTED_PROXIES
  const verifyCloudflareIp = options.verifyCloudflareIp ?? global.ServerSettings?.securityVerifyCloudflareIp !== false

  if (!rawSocketIp || !isIpInList(rawSocketIp, trustedProxies)) {
    return {
      ip: rawSocketIp || 'unknown',
      rawSocketIp,
      proxyPeerIp: null,
      viaTrustedProxy: false,
      viaCloudflare: false,
      country: null,
      cfRay: null,
      spoofAttempt: false
    }
  }

  const headers = getHeadersMap(reqOrHandshake)
  const peerIp = extractProxyPeerIp(headers, trustedProxies)
  const cfConnectingIp = normalizeIp(headers['cf-connecting-ip'])
  const peerIsCloudflare = peerIp ? isCloudflareIp(peerIp) : false

  if (cfConnectingIp && net.isIP(cfConnectingIp)) {
    if (!verifyCloudflareIp || peerIsCloudflare) {
      return {
        ip: cfConnectingIp,
        rawSocketIp,
        proxyPeerIp: peerIp || null,
        viaTrustedProxy: true,
        viaCloudflare: true,
        country: sanitizeHeader(headers['cf-ipcountry'], 16),
        cfRay: sanitizeHeader(headers['cf-ray'], 64),
        spoofAttempt: false
      }
    }

    // Trusted proxy forwarded CF-Connecting-IP, but immediate peer was NOT Cloudflare
    return {
      ip: peerIp || rawSocketIp,
      rawSocketIp,
      proxyPeerIp: peerIp || null,
      viaTrustedProxy: true,
      viaCloudflare: false,
      country: null,
      cfRay: null,
      spoofAttempt: true,
      spoofedHeaderValue: cfConnectingIp
    }
  }

  return {
    ip: peerIp || rawSocketIp,
    rawSocketIp,
    proxyPeerIp: peerIp || null,
    viaTrustedProxy: true,
    viaCloudflare: false,
    country: null,
    cfRay: null,
    spoofAttempt: false
  }
}

/**
 * Convenience helper returning just the verified client IP string.
 * @param {any} reqOrHandshake
 * @param {{ trustedProxies?: string|string[], verifyCloudflareIp?: boolean }} [options]
 * @returns {string}
 */
function getRealClientIp(reqOrHandshake, options = {}) {
  if (reqOrHandshake?.realClientInfo?.ip) {
    return reqOrHandshake.realClientInfo.ip
  }
  return resolveClientIp(reqOrHandshake, options).ip
}

module.exports = {
  DEFAULT_TRUSTED_PROXIES,
  DEFAULT_CLOUDFLARE_IPV4_CIDRS,
  DEFAULT_CLOUDFLARE_IPV6_CIDRS,
  normalizeIp,
  ipInCidr,
  parseIpList,
  isIpInList,
  isCloudflareIp,
  refreshCloudflareIps,
  resetCloudflareIps,
  resolveClientIp,
  getRealClientIp
}
