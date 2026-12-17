const passport = require('passport')
const LocalStrategy = require('../libs/passportLocal')
const Database = require('../Database')
const Logger = require('../Logger')

const bcrypt = require('../libs/bcryptjs')
const { getRealClientIp } = require('../utils/clientIp')

const BCRYPT_ROUNDS = 12
// Pre-computed valid cost-12 hash used for constant-time dummy compare on missing/inactive users
const DUMMY_BCRYPT_HASH = '$2a$12$VPJDdyZa9CZ7sxCp9.j7gO3flUFHNNWfvGHUtazq6D4/frervP/8O'

/**
 * Parse bcrypt work factor from a modular crypt hash string.
 * @param {string} hash
 * @returns {number}
 */
function getBcryptCost(hash) {
  if (typeof hash !== 'string') return 0
  const match = hash.match(/^\$2[aby]\$(\d{2})\$/)
  return match ? parseInt(match[1], 10) : 0
}

/**
 * Local authentication strategy using username/password
 */
class LocalAuthStrategy {
  constructor() {
    this.name = 'local'
    this.strategy = null
  }

  /**
   * Get the passport strategy instance
   * @returns {LocalStrategy}
   */
  getStrategy() {
    if (!this.strategy) {
      this.strategy = new LocalStrategy({ passReqToCallback: true }, this.verifyCredentials.bind(this))
    }
    return this.strategy
  }

  /**
   * Initialize the strategy with passport
   */
  init() {
    passport.use(this.name, this.getStrategy())
  }

  /**
   * Remove the strategy from passport
   */
  unuse() {
    passport.unuse(this.name)
    this.strategy = null
  }

  /**
   * Verify user credentials
   * @param {import('express').Request} req
   * @param {string} username
   * @param {string} password
   * @param {Function} done - Passport callback
   */
  async verifyCredentials(req, username, password, done) {
    if (typeof username !== 'string' || typeof password !== 'string') {
      this.logFailedLoginAttempt(req, typeof username === 'string' ? username : '[non-string]', 'Invalid username or password')
      done(null, null)
      return
    }

    // Load the user given it's username
    const user = await Database.userModel.getUserByUsername(username.toLowerCase())

    if (!user?.isActive) {
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH)
      if (user) {
        this.logFailedLoginAttempt(req, user.username, 'User is not active')
      } else {
        this.logFailedLoginAttempt(req, username, 'User not found')
      }
      done(null, null)
      return
    }

    // Check passwordless root user
    if (user.type === 'root' && !user.pash) {
      if (password) {
        // deny login
        this.logFailedLoginAttempt(req, user.username, 'Root user has no password set')
        done(null, null)
        return
      }
      // approve login
      Logger.info(`[LocalAuth] User "${user.username}" logged in from ip ${getRealClientIp(req)}`)
      global.Server?.securityManager?.recordSuccessfulLogin(req, user)?.catch?.(() => {})

      done(null, user)
      return
    } else if (!user.pash) {
      await bcrypt.compare(password, DUMMY_BCRYPT_HASH)
      this.logFailedLoginAttempt(req, user.username, 'User has no password set. Might have been created with OpenID')
      done(null, null)
      return
    }

    // Check password match
    const compare = await bcrypt.compare(password, user.pash)
    if (compare) {
      if (getBcryptCost(user.pash) < BCRYPT_ROUNDS) {
        try {
          const upgradedHash = await this.hashPassword(password)
          if (upgradedHash) {
            await user.update({ pash: upgradedHash })
            Logger.info(`[LocalAuth] Upgraded password hash for user "${user.username}" to bcrypt cost ${BCRYPT_ROUNDS}`)
          }
        } catch (upgradeErr) {
          Logger.warn(`[LocalAuth] Failed upgrading password hash for user "${user.username}": ${upgradeErr.message}`)
        }
      }

      // approve login
      Logger.info(`[LocalAuth] User "${user.username}" logged in from ip ${getRealClientIp(req)}`)
      global.Server?.securityManager?.recordSuccessfulLogin(req, user)?.catch?.(() => {})

      done(null, user)
      return
    }

    // deny login
    this.logFailedLoginAttempt(req, user.username, 'Invalid password')
    done(null, null)
  }

  /**
   * Log failed login attempts
   * @param {import('express').Request} req
   * @param {string} username
   * @param {string} message
   */
  logFailedLoginAttempt(req, username, message) {
    if (!req || !username || !message) return
    Logger.error(`[LocalAuth] Failed login attempt for username "${username}" from ip ${getRealClientIp(req)} (${message})`)
    global.Server?.securityManager?.recordFailedLogin(req, username, message)?.catch?.(() => {})
  }

  /**
   * Hash a password with bcrypt
   * @param {string} password
   * @returns {Promise<string>} hash
   */
  hashPassword(password) {
    return new Promise((resolve) => {
      bcrypt.hash(password, BCRYPT_ROUNDS, (err, hash) => {
        if (err) {
          resolve(null)
        } else {
          resolve(hash)
        }
      })
    })
  }

  /**
   * Compare password with user's hashed password
   * @param {string} password
   * @param {import('../models/User')} user
   * @returns {Promise<boolean>}
   */
  comparePassword(password, user) {
    if (user.type === 'root' && !password && !user.pash) return true
    if (!password || !user.pash) return false
    return bcrypt.compare(password, user.pash)
  }

  /**
   * Change user password
   * @param {import('../models/User')} user
   * @param {string} password
   * @param {string} newPassword
   */
  async changePassword(user, password, newPassword) {
    // Only root can have an empty password
    if (user.type !== 'root' && !newPassword) {
      return {
        error: 'Invalid new password - Only root can have an empty password'
      }
    }

    // Check password match
    const compare = await this.comparePassword(password, user)
    if (!compare) {
      return {
        error: 'Invalid password'
      }
    }

    let pw = ''
    if (newPassword) {
      pw = await this.hashPassword(newPassword)
      if (!pw) {
        return {
          error: 'Hash failed'
        }
      }
    }

    try {
      await user.update({ pash: pw })
      Logger.info(`[LocalAuth] User "${user.username}" changed password`)
      return {
        success: true
      }
    } catch (error) {
      Logger.error(`[LocalAuth] User "${user.username}" failed to change password`, error)
      return {
        error: 'Unknown error'
      }
    }
  }
}

module.exports = LocalAuthStrategy
