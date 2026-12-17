const { DataTypes, Model } = require('sequelize')

class SecurityBan extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {number} */
    this.id
    /** @type {string} */
    this.ip
    /** @type {string} */
    this.reason
    /** @type {number} */
    this.failedAttempts
    /** @type {number} */
    this.blockedCount
    /** @type {string[]} */
    this.usernamesTried
    /** @type {string|null} */
    this.country
    /** @type {string|null} */
    this.userAgent
    /** @type {string|null} */
    this.cfRay
    /** @type {boolean} */
    this.isManual
    /** @type {number} */
    this.bannedAt
    /** @type {number} */
    this.expiresAt
    /** @type {Date} */
    this.createdAt
    /** @type {Date} */
    this.updatedAt
  }

  /**
   * Initialize model
   * @param {import('../Database').sequelize} sequelize
   */
  static init(sequelize) {
    super.init(
      {
        id: {
          type: DataTypes.INTEGER,
          primaryKey: true,
          autoIncrement: true
        },
        ip: {
          type: DataTypes.STRING,
          allowNull: false
        },
        reason: {
          type: DataTypes.STRING,
          allowNull: false
        },
        failedAttempts: {
          type: DataTypes.INTEGER,
          defaultValue: 0
        },
        blockedCount: {
          type: DataTypes.INTEGER,
          defaultValue: 0
        },
        usernamesTried: {
          type: DataTypes.JSON,
          defaultValue: []
        },
        country: {
          type: DataTypes.STRING,
          allowNull: true
        },
        userAgent: {
          type: DataTypes.STRING,
          allowNull: true
        },
        cfRay: {
          type: DataTypes.STRING,
          allowNull: true
        },
        isManual: {
          type: DataTypes.BOOLEAN,
          defaultValue: false
        },
        bannedAt: {
          type: DataTypes.BIGINT,
          allowNull: false
        },
        expiresAt: {
          type: DataTypes.BIGINT,
          allowNull: false
        }
      },
      {
        sequelize,
        modelName: 'securityBan',
        indexes: [
          {
            unique: true,
            fields: ['ip']
          },
          {
            fields: ['expiresAt']
          }
        ]
      }
    )
  }
}

module.exports = SecurityBan
