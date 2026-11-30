const Path = require('path')
const readline = require('readline')
const date = require('../libs/dateAndTime')
const fs = require('../libs/fsExtra')
const Logger = require('../Logger')

const MAX_IN_MEMORY_LOGS = 5000
const IN_MEMORY_TRIM_THRESHOLD = 5500
const MAX_TAIL_READ_BYTES = 10 * 1024 * 1024

class DailyLog {
  /**
   *
   * @param {string} dailyLogDirPath Path to daily logs /metadata/logs/daily
   * @param {Object} [options]
   * @param {number} [options.maxInMemoryLogs]
   * @param {number} [options.maxTailReadBytes]
   */
  constructor(dailyLogDirPath, options = {}) {
    this.id = date.format(new Date(), 'YYYY-MM-DD')

    this.dailyLogDirPath = dailyLogDirPath
    this.filename = this.id + '.txt'
    this.fullPath = Path.join(this.dailyLogDirPath, this.filename)

    this.createdAt = Date.now()
    this.maxInMemoryLogs = options.maxInMemoryLogs || MAX_IN_MEMORY_LOGS
    this.maxTailReadBytes = options.maxTailReadBytes || MAX_TAIL_READ_BYTES

    /** @type {import('../managers/LogManager').LogObject[]} */
    this.logs = []
    /** @type {string[]} */
    this.bufferedLogLines = []

    this.locked = false
  }

  static getCurrentDailyLogFilename() {
    return date.format(new Date(), 'YYYY-MM-DD') + '.txt'
  }

  static getCurrentDateString() {
    return date.format(new Date(), 'YYYY-MM-DD')
  }

  toJSON() {
    return {
      id: this.id,
      dailyLogDirPath: this.dailyLogDirPath,
      fullPath: this.fullPath,
      filename: this.filename,
      createdAt: this.createdAt
    }
  }

  /**
   * Append all buffered lines to daily log file
   */
  appendBufferedLogs() {
    let buffered = [...this.bufferedLogLines]
    this.bufferedLogLines = []

    let oneBigLog = ''
    buffered.forEach((logLine) => {
      oneBigLog += logLine
    })
    return this.appendLogLine(oneBigLog)
  }

  /**
   *
   * @param {import('../managers/LogManager').LogObject} logObj
   */
  appendLog(logObj) {
    this.logs.push(logObj)
    // Trim periodically so in-memory logs stay bounded without slicing on every line
    const trimThreshold = Math.max(this.maxInMemoryLogs, IN_MEMORY_TRIM_THRESHOLD)
    if (this.logs.length > trimThreshold || (this.maxInMemoryLogs < IN_MEMORY_TRIM_THRESHOLD && this.logs.length > this.maxInMemoryLogs)) {
      this.logs = this.logs.slice(-this.maxInMemoryLogs)
    }
    return this.appendLogLine(JSON.stringify(logObj) + '\n')
  }

  /**
   * Append log to daily log file
   * 
   * @param {string} line 
   */
  async appendLogLine(line) {
    if (this.locked) {
      this.bufferedLogLines.push(line)
      return
    }
    this.locked = true

    await fs.writeFile(this.fullPath, line, { flag: "a+" }).catch((error) => {
      console.log('[DailyLog] Append log failed', error)
    })

    this.locked = false
    if (this.bufferedLogLines.length) {
      await this.appendBufferedLogs()
    }
  }

  /**
   * Load the most recent logs from file (streaming only the tail when files are large)
   * Parses lines and re-saves small files if bad lines are removed
   */
  async loadLogs() {
    if (!(await fs.pathExists(this.fullPath))) {
      console.error('Daily log does not exist')
      return
    }

    const stat = await fs.stat(this.fullPath)
    if (!stat.size) {
      this.logs = []
      Logger.debug(`[DailyLog] ${this.id}: Loaded 0 Logs`)
      return
    }

    const startByte = Math.max(0, stat.size - this.maxTailReadBytes)
    const isTailRead = startByte > 0
    let skippedPartialFirstLine = !isTailRead
    let hasFailures = false
    const parsedLogs = []

    const stream = fs.createReadStream(this.fullPath, {
      encoding: 'utf8',
      start: startByte
    })
    const rl = readline.createInterface({
      input: stream,
      crlfDelay: Infinity
    })

    for await (const line of rl) {
      if (!skippedPartialFirstLine) {
        skippedPartialFirstLine = true
        continue
      }
      if (!line) {
        hasFailures = true
        continue
      }
      try {
        parsedLogs.push(JSON.parse(line))
        if (parsedLogs.length > this.maxInMemoryLogs + 500) {
          parsedLogs.splice(0, parsedLogs.length - this.maxInMemoryLogs)
        }
      } catch (err) {
        console.error('Failed to parse log line', line, err)
        hasFailures = true
      }
    }

    this.logs = parsedLogs.length > this.maxInMemoryLogs ? parsedLogs.slice(-this.maxInMemoryLogs) : parsedLogs

    // Rewrite log file to remove bad lines only when the full file was inspected (never truncate tail-read large logs)
    if (!isTailRead && hasFailures) {
      const newLogLines = this.logs.map((l) => JSON.stringify(l)).join('\n') + '\n'
      await fs.writeFile(this.fullPath, newLogLines)
      console.log('Re-Saved log file to remove bad lines')
    }

    Logger.debug(`[DailyLog] ${this.id}: Loaded ${this.logs.length} Logs`)
  }
}
DailyLog.MAX_IN_MEMORY_LOGS = MAX_IN_MEMORY_LOGS
DailyLog.MAX_TAIL_READ_BYTES = MAX_TAIL_READ_BYTES
module.exports = DailyLog