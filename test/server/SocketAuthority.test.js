const { expect } = require('chai')
const sinon = require('sinon')

const Logger = require('../../../server/Logger')
const SocketAuthority = require('../../../server/SocketAuthority')

describe('SocketAuthority security hardening', () => {
  let prevAllowCors
  let prevIsDev
  let prevServerSettings

  beforeEach(() => {
    prevAllowCors = global.AllowCors
    prevIsDev = Logger.isDev
    prevServerSettings = global.ServerSettings
    global.AllowCors = false
    Logger.isDev = false
    global.ServerSettings = { allowedOrigins: ['https://custom.example.com'] }
    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
  })

  afterEach(() => {
    global.AllowCors = prevAllowCors
    Logger.isDev = prevIsDev
    global.ServerSettings = prevServerSettings
    SocketAuthority.clients = {}
    sinon.restore()
  })

  describe('isSocketOriginAllowed', () => {
    it('allows native mobile clients without an Origin header', () => {
      expect(SocketAuthority.isSocketOriginAllowed({ headers: { host: 'audiobookshelf.nexly.au' } })).to.equal(true)
    })

    it('allows same-origin browser connections matching host or x-forwarded-host', () => {
      expect(
        SocketAuthority.isSocketOriginAllowed({
          headers: {
            origin: 'https://audiobookshelf.nexly.au',
            'x-forwarded-host': 'audiobookshelf.nexly.au',
            host: '192.168.61.100:13381'
          }
        })
      ).to.equal(true)

      expect(
        SocketAuthority.isSocketOriginAllowed({
          headers: {
            origin: 'http://192.168.61.100:13381',
            host: '192.168.61.100:13381'
          }
        })
      ).to.equal(true)
    })

    it('allows capacitor/localhost and configured allowedOrigins while rejecting foreign origins', () => {
      expect(
        SocketAuthority.isSocketOriginAllowed({
          headers: { origin: 'capacitor://localhost', host: 'audiobookshelf.nexly.au' }
        })
      ).to.equal(true)
      expect(
        SocketAuthority.isSocketOriginAllowed({
          headers: { origin: 'https://custom.example.com', host: 'audiobookshelf.nexly.au' }
        })
      ).to.equal(true)
      expect(
        SocketAuthority.isSocketOriginAllowed({
          headers: { origin: 'https://evil.example', host: 'audiobookshelf.nexly.au' }
        })
      ).to.equal(false)
    })
  })

  describe('handleCoverSearch permissions', () => {
    it('rejects regular users without canUpdate or admin privileges', async () => {
      const emit = sinon.spy()
      SocketAuthority.clients['sock-1'] = {
        id: 'sock-1',
        socket: { id: 'sock-1', emit },
        user: { username: 'listener', canUpdate: false, isAdminOrUp: false }
      }

      await SocketAuthority.handleCoverSearch({ id: 'sock-1', emit }, { requestId: 'req-1', title: 'Dune' })

      expect(emit.calledOnceWith('cover_search_error', { requestId: 'req-1', error: 'Forbidden' })).to.equal(true)
    })
  })
})
