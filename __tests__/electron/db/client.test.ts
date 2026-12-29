const mockClose = jest.fn();
const mockPragma = jest.fn();
const mockDatabaseInstance = {
  open: true,
  pragma: mockPragma,
  close: mockClose,
};
const mockDatabase = jest.fn(() => mockDatabaseInstance);
const mockDrizzle = jest.fn((sqlite: unknown, _options: unknown) => ({
  __sqlite: sqlite,
}));

jest.mock("better-sqlite3", () => mockDatabase);
jest.mock("drizzle-orm/better-sqlite3", () => ({
  drizzle: (sqlite: unknown, options: unknown) => mockDrizzle(sqlite, options),
}));
jest.mock("electron", () => ({
  app: {
    getPath: jest.fn(() => "/tmp/userData"),
  },
}));

describe("electron/db/client", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockDatabaseInstance.open = true;
  });

  it("closes the SQLite connection and resets the cached instance on closeDb()", () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getDb, closeDb } = require("@/electron/db/client");

      const firstDb = getDb();
      expect(mockDatabase).toHaveBeenCalledTimes(1);
      expect(getDb()).toBe(firstDb);

      closeDb();
      expect(mockClose).toHaveBeenCalledTimes(1);

      // 二重呼び出しは安全に no-op になる
      closeDb();
      expect(mockClose).toHaveBeenCalledTimes(1);

      // 再取得時は新しい接続を張り直す
      getDb();
      expect(mockDatabase).toHaveBeenCalledTimes(2);
    });
  });

  it("skips sqlite.close() when the connection is already closed", () => {
    jest.isolateModules(() => {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { getDb, closeDb } = require("@/electron/db/client");

      getDb();
      mockDatabaseInstance.open = false;

      closeDb();
      expect(mockClose).not.toHaveBeenCalled();

      getDb();
      expect(mockDatabase).toHaveBeenCalledTimes(2);
    });
  });
});
