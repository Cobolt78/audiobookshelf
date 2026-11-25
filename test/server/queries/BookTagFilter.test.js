const { expect } = require('chai')
const { Sequelize } = require('sequelize')

const Database = require('../../../server/Database')
const libraryItemsBookFilters = require('../../../server/utils/queries/libraryItemsBookFilters')

describe('Book Missing Tags (1 or Fewer) Filter', () => {
  let sequelize
  let user
  let library

  beforeEach(async () => {
    global.ServerSettings = {}
    sequelize = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false })
    sequelize.uppercaseFirst = (str) => (str ? `${str[0].toUpperCase()}${str.substr(1)}` : '')
    Database.sequelize = sequelize
    await Database.buildModels()

    user = await Database.userModel.create({
      username: 'admin',
      type: 'root',
      isActive: true,
      permissions: Database.userModel.getDefaultPermissionsForUserType('root')
    })

    library = await Database.libraryModel.create({
      name: 'Audiobooks',
      mediaType: 'book',
      icon: 'audiobookshelf',
      displayOrder: 1,
      settings: {}
    })

    const specs = [
      { title: 'Zero Tags Null', tags: null },
      { title: 'Zero Tags Empty', tags: [] },
      { title: 'One Tag Book', tags: ['Fantasy'] },
      { title: 'Two Tags Book', tags: ['Fantasy', 'Magic'] }
    ]

    for (let i = 0; i < specs.length; i++) {
      const book = await Database.bookModel.create({
        title: specs[i].title,
        tags: specs[i].tags,
        audioFiles: [],
        chapters: []
      })
      await Database.libraryItemModel.create({
        ino: `ino-tag-${i}`,
        path: `/books/tag-${i}`,
        relPath: `tag-${i}`,
        mediaType: 'book',
        mediaId: book.id,
        libraryId: library.id,
        libraryFiles: []
      })
    }
  })

  afterEach(async () => {
    if (sequelize) {
      await sequelize.close()
    }
  })

  it('returns books with 0 or 1 tags and excludes books with 2+ tags', async () => {
    const result = await libraryItemsBookFilters.getFilteredLibraryItems(
      library.id,
      user,
      'missing',
      'tags-one-or-fewer',
      null,
      false,
      false,
      [],
      null,
      null
    )

    const titles = result.libraryItems.map((li) => li.media.title).sort()
    expect(titles).to.deep.equal(['One Tag Book', 'Zero Tags Empty', 'Zero Tags Null'])
  })
})
