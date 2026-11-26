const { expect } = require('chai')
const AudioFile = require('../../../server/objects/files/AudioFile')
const FileMetadata = require('../../../server/objects/metadata/FileMetadata')
const AudioMetaTags = require('../../../server/objects/metadata/AudioMetaTags')

describe('AudioFile sampleRate & channels persistence', () => {
  it('captures sampleRate, channels, and channelLayout from probeData and preserves them in toJSON/construct', () => {
    const af = new AudioFile()
    const fileMeta = new FileMetadata({
      filename: 'book.m4b',
      ext: '.m4b',
      path: '/books/book.m4b',
      relPath: 'book.m4b',
      size: 123456
    })

    af.setDataFromProbe(
      { ino: 'ino-1', metadata: fileMeta },
      {
        format: 'QuickTime / MOV',
        duration: 3600,
        bitRate: 64000,
        language: 'eng',
        codec: 'aac',
        timeBase: '1/44100',
        channels: 2,
        channelLayout: 'stereo',
        sampleRate: 44100,
        chapters: [],
        audioMetaTags: new AudioMetaTags({}),
        embeddedCoverArt: null
      }
    )

    const json = af.toJSON()
    expect(json.sampleRate).to.equal(44100)
    expect(json.channels).to.equal(2)
    expect(json.channelLayout).to.equal('stereo')

    const reconstructed = new AudioFile(json)
    expect(reconstructed.sampleRate).to.equal(44100)
    expect(reconstructed.channels).to.equal(2)
    expect(reconstructed.channelLayout).to.equal('stereo')
  })

  it('updates sampleRate when updateFromScan receives newly probed sampleRate', () => {
    const existing = new AudioFile({
      index: 1,
      ino: 'ino-1',
      metadata: { filename: 'book.m4b', ext: '.m4b', path: '/books/book.m4b', relPath: 'book.m4b' },
      channels: 1,
      channelLayout: 'mono',
      sampleRate: null,
      chapters: []
    })

    const rescanned = new AudioFile({
      index: 1,
      ino: 'ino-1',
      metadata: { filename: 'book.m4b', ext: '.m4b', path: '/books/book.m4b', relPath: 'book.m4b' },
      channels: 1,
      channelLayout: 'mono',
      sampleRate: 22050,
      chapters: []
    })

    const updated = existing.updateFromScan(rescanned)
    expect(updated).to.equal(true)
    expect(existing.sampleRate).to.equal(22050)
  })
})
