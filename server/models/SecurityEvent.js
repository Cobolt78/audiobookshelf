const { DataTypes, Model } = require('sequelize')

class SecurityEvent extends Model {
  constructor(values, options) {
    super(values, options)

    /** @type {number} */
    this.id
    /** @type {string} */
    this.eventType
    /** @type {string} */
    this.ip
    /** @type {string|null} */
    this.username
    /** @type {string|null} */
    this.country
    /** @type {string|null} */
    this.userAgent
    /** @type {string|null} */
    this.path
    /** @type {Object|null} */
    this.details
    /** @type {number} */
    this.eventTime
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
        eventType: {
          type: DataTypes.STRING,
          allowNull: false
        },
        ip: {
          type: DataTypes.STRING,
          allowNull: false
        },
        username: {
          type: DataTypes.STRING,
          allowNull: true
        },
        country: {
          type: DataTypes.STRING,
          allowNull: true
        },
        userAgent: {
          type: DataTypes.STRING,
          allowNull: true
        },
        path: {
          type: DataTypes.STRING,
          allowNull: true
        },
        details: {
          type: DataTypes.JSON,
          allowNull: true
        },
        eventTime: {
          type: DataTypes.BIGINT,
          allowNull: false
        }
      },
      {
        sequelize,
        modelName: 'securityEvent',
        indexes: [
          {
            fields: ['eventType']
          },
          {
            fields: ['ip']
          },
          {
            fields: ['eventTime']
          }
        ]
      }
    )
  }
}

module.exports = SecurityEvent
