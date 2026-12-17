const { expect } = require('chai')
const sinon = require('sinon')

const bcrypt = require('../../../server/libs/bcryptjs')
const Database = require('../../../server/Database')
const Logger = require('../../../server/Logger')

function loadLocalAuthStrategy() {
  delete require.cache[require.resolve('../../../server/auth/LocalAuthStrategy')]
  return require('../../../server/auth/LocalAuthStrategy')
}

describe('LocalAuthStrategy', () => {
  let strategy

  beforeEach(() => {
    const LocalAuthStrategy = loadLocalAuthStrategy()
    strategy = new LocalAuthStrategy()
    sinon.stub(Logger, 'info')
    sinon.stub(Logger, 'warn')
    sinon.stub(Logger, 'error')
  })

  afterEach(() => {
    sinon.restore()
  })

  it('hashes new passwords with bcrypt cost 12', async () => {
    const hash = await strategy.hashPassword('MySecretPass123!')
    expect(hash).to.be.a('string')
    expect(hash.startsWith('$2a$12$') || hash.startsWith('$2b$12$')).to.equal(true)
  })

  it('transparently upgrades legacy $2a$08$ hashes to cost 12 on successful login', async () => {
    const legacyHash = await new Promise((resolve) => {
      bcrypt.hash('CorrectHorseBattery', 8, (err, h) => resolve(h))
    })
    expect(legacyHash.startsWith('$2a$08$')).to.equal(true)

    const userRecord = {
      id: 'u-1',
      username: 'alice',
      type: 'user',
      isActive: true,
      pash: legacyHash,
      update: sinon.stub().resolves()
    }

    sinon.stub(Database, 'userModel').get(() => ({
      getUserByUsername: sinon.stub().resolves(userRecord)
    }))

    const req = { socket: { remoteAddress: '127.0.0.1' }, headers: {} }
    const done = sinon.spy()

    await strategy.verifyCredentials(req, 'alice', 'CorrectHorseBattery', done)

    expect(done.calledOnceWith(null, userRecord)).to.equal(true)
    expect(userRecord.update.calledOnce).to.equal(true)
    const updatedPash = userRecord.update.firstCall.args[0].pash
    expect(updatedPash.startsWith('$2a$12$') || updatedPash.startsWith('$2b$12$')).to.equal(true)
  })

  it('runs a dummy bcrypt.compare on missing users to prevent username timing enumeration', async () => {
    sinon.stub(Database, 'userModel').get(() => ({
      getUserByUsername: sinon.stub().resolves(null)
    }))
    const compareSpy = sinon.spy(bcrypt, 'compare')

    const req = { socket: { remoteAddress: '127.0.0.1' }, headers: {} }
    const done = sinon.spy()

    await strategy.verifyCredentials(req, 'nonexistent', 'guess123', done)

    expect(compareSpy.calledOnce).to.equal(true)
    expect(done.calledOnceWith(null, null)).to.equal(true)
  })
})
