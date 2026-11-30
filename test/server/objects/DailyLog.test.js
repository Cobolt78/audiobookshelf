const { expect } = require('chai')
const sinon = require('sinon')
const os = require('os')
const path = require('path')
const fs = require('../../../server/libs/fsExtra')
const DailyLog = require('../../../server/objects/DailyLog')
const Logger = require('../../../server/Logger')

describe('DailyLog', function () {
  let tempDir

  beforeEach(async function () {
    sinon.stub(Logger, 'debug')
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'abs-dailylog-test-'))
  })

  afterEach(async function () {
    sinon.restore()
    if (tempDir) {
      await fs.remove(tempDir)
    }
  })

  it('caps in-memory logs on appendLog while still persisting all lines to disk', async function () {
    const dailyLog = new DailyLog(tempDir, { maxInMemoryLogs: 5 })

    for (let i = 1; i <= 12; i++) {
      await dailyLog.appendLog({ timestamp: `t${i}`, source: 'test.js:1', message: `msg-${i}`, levelName: 'INFO', level: 2 })
    }

    expect(dailyLog.logs.length).to.equal(5)
    expect(dailyLog.logs.map((l) => l.message)).to.deep.equal(['msg-8', 'msg-9', 'msg-10', 'msg-11', 'msg-12'])

    const diskLines = (await fs.readFile(dailyLog.fullPath, 'utf8')).trim().split(/\r?\n/)
    expect(diskLines.length).to.equal(12)
  })

  it('streams only the tail of oversized log files without throwing or dropping disk history', async function () {
    const dailyLog = new DailyLog(tempDir, { maxInMemoryLogs: 4, maxTailReadBytes: 700 })
    const lines = []
    for (let i = 1; i <= 30; i++) {
      lines.push(JSON.stringify({ timestamp: `t${i}`, source: 'test.js:1', message: `line-${i}`, levelName: 'INFO', level: 2 }))
    }
    const content = lines.join('\n') + '\n'
    await fs.writeFile(dailyLog.fullPath, content, 'utf8')
    const initialSize = (await fs.stat(dailyLog.fullPath)).size

    await dailyLog.loadLogs()

    expect(dailyLog.logs.length).to.equal(4)
    expect(dailyLog.logs.map((l) => l.message)).to.deep.equal(['line-27', 'line-28', 'line-29', 'line-30'])
    expect((await fs.stat(dailyLog.fullPath)).size).to.equal(initialSize)
  })

  it('cleans malformed lines on small files when reading from byte 0', async function () {
    const dailyLog = new DailyLog(tempDir, { maxInMemoryLogs: 10, maxTailReadBytes: 10000 })
    const valid1 = JSON.stringify({ timestamp: 't1', source: 's', message: 'first', levelName: 'INFO', level: 2 })
    const valid2 = JSON.stringify({ timestamp: 't2', source: 's', message: 'second', levelName: 'INFO', level: 2 })
    await fs.writeFile(dailyLog.fullPath, `${valid1}\nnot-json\n${valid2}\n`, 'utf8')

    await dailyLog.loadLogs()

    expect(dailyLog.logs.map((l) => l.message)).to.deep.equal(['first', 'second'])
    const rewritten = (await fs.readFile(dailyLog.fullPath, 'utf8')).trim().split(/\r?\n/)
    expect(rewritten.length).to.equal(2)
  })
})
