const { expect } = require('chai')
const {
  normalizeIp,
  ipInCidr,
  isIpInList,
  isCloudflareIp,
  resolveClientIp,
  getRealClientIp
} = require('../../../server/utils/clientIp')

describe('clientIp utility', () => {
  it('normalizes IPv4, IPv4-mapped IPv6, brackets, ports, and zone IDs', () => {
    expect(normalizeIp('::ffff:192.168.61.249')).to.equal('192.168.61.249')
    expect(normalizeIp('203.0.113.5:54321')).to.equal('203.0.113.5')
    expect(normalizeIp('[2001:db8::1]:443')).to.equal('2001:db8::1')
    expect(normalizeIp('fe80::1%eth0')).to.equal('fe80::1')
    expect(normalizeIp('not-an-ip')).to.equal('')
  })

  it('matches IPv4 and IPv6 CIDRs including NetBird and LAN ranges', () => {
    expect(ipInCidr('192.168.61.50', '192.168.61.0/24')).to.equal(true)
    expect(ipInCidr('192.168.62.50', '192.168.61.0/24')).to.equal(false)
    expect(ipInCidr('100.105.42.7', '100.105.0.0/16')).to.equal(true)
    expect(ipInCidr('100.106.42.7', '100.105.0.0/16')).to.equal(false)
    expect(ipInCidr('::1', '::1')).to.equal(true)
    expect(ipInCidr('2606:4700:10::5', '2606:4700::/32')).to.equal(true)
    expect(isIpInList('::ffff:100.105.1.2', '192.168.61.0/24, 127.0.0.1, ::1, 100.105.0.0/16')).to.equal(true)
  })

  it('ignores all spoofed forwarded headers on direct untrusted connections', () => {
    const req = {
      socket: { remoteAddress: '198.51.100.99' },
      headers: {
        'x-client-ip': '127.0.0.1',
        'x-forwarded-for': '1.2.3.4, 104.16.10.20',
        'x-real-ip': '104.16.10.20',
        'cf-connecting-ip': '5.6.7.8',
        'cf-ipcountry': 'AU'
      }
    }

    const info = resolveClientIp(req, { trustedProxies: '127.0.0.1, ::1, 192.168.61.249' })
    expect(info.ip).to.equal('198.51.100.99')
    expect(info.viaTrustedProxy).to.equal(false)
    expect(info.viaCloudflare).to.equal(false)
    expect(info.spoofAttempt).to.equal(false)
  })

  it('trusts CF-Connecting-IP when via Synology and Cloudflare IPv4 peer while ignoring spoofed X-Client-IP/left-XFF', () => {
    const req = {
      socket: { remoteAddress: '::ffff:192.168.61.249' },
      headers: {
        'x-client-ip': '9.9.9.9',
        'x-forwarded-for': '8.8.8.8, 203.0.113.45, 104.16.10.20',
        'x-real-ip': '104.16.10.20',
        'cf-connecting-ip': '203.0.113.45',
        'cf-ipcountry': 'AU',
        'cf-ray': '89abc-SYD'
      }
    }

    const info = resolveClientIp(req, {
      trustedProxies: '127.0.0.1, ::1, 192.168.61.249',
      verifyCloudflareIp: true
    })
    expect(info.ip).to.equal('203.0.113.45')
    expect(info.viaTrustedProxy).to.equal(true)
    expect(info.viaCloudflare).to.equal(true)
    expect(info.country).to.equal('AU')
    expect(info.cfRay).to.equal('89abc-SYD')
    expect(info.spoofAttempt).to.equal(false)
    expect(getRealClientIp(req)).to.equal('203.0.113.45')
  })

  it('trusts CF-Connecting-IP when Cloudflare peer is IPv6', () => {
    expect(isCloudflareIp('2606:4700:4700::1111')).to.equal(true)
    const req = {
      socket: { remoteAddress: '192.168.61.249' },
      headers: {
        'x-forwarded-for': '198.51.100.12, 2606:4700:4700::1111',
        'cf-connecting-ip': '198.51.100.12',
        'cf-ipcountry': 'US'
      }
    }

    const info = resolveClientIp(req, {
      trustedProxies: '127.0.0.1, ::1, 192.168.61.249',
      verifyCloudflareIp: true
    })
    expect(info.ip).to.equal('198.51.100.12')
    expect(info.viaCloudflare).to.equal(true)
    expect(info.spoofAttempt).to.equal(false)
  })

  it('rejects forged CF-Connecting-IP from a non-Cloudflare peer behind Synology and flags spoofAttempt', () => {
    const req = {
      socket: { remoteAddress: '192.168.61.249' },
      headers: {
        'x-forwarded-for': '1.1.1.1, 198.51.100.77',
        'x-real-ip': '198.51.100.77',
        'cf-connecting-ip': '127.0.0.1',
        'cf-ipcountry': 'AU'
      }
    }

    const info = resolveClientIp(req, {
      trustedProxies: '127.0.0.1, ::1, 192.168.61.249',
      verifyCloudflareIp: true
    })
    expect(info.ip).to.equal('198.51.100.77')
    expect(info.viaTrustedProxy).to.equal(true)
    expect(info.viaCloudflare).to.equal(false)
    expect(info.spoofAttempt).to.equal(true)
    expect(info.spoofedHeaderValue).to.equal('127.0.0.1')
    expect(info.country).to.equal(null)
  })

  it('resolves LAN peer cleanly when hitting Synology without Cloudflare headers', () => {
    const req = {
      socket: { remoteAddress: '192.168.61.249' },
      headers: {
        'x-real-ip': '192.168.61.55',
        'x-forwarded-for': '192.168.61.55'
      }
    }

    const info = resolveClientIp(req, { trustedProxies: '127.0.0.1, ::1, 192.168.61.249' })
    expect(info.ip).to.equal('192.168.61.55')
    expect(info.viaTrustedProxy).to.equal(true)
    expect(info.viaCloudflare).to.equal(false)
    expect(info.spoofAttempt).to.equal(false)
  })
})
