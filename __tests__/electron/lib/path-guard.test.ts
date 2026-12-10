import { hasPathTraversal } from "../../../electron/lib/path-guard";

describe("electron/lib/path-guard", () => {
  describe("hasPathTraversal", () => {
    it("allows consecutive dots inside filenames or directory names", () => {
      expect(hasPathTraversal("song...remix.mp3")).toBe(false);
      expect(hasPathTraversal("/music/artist..name/song...remix.mp3")).toBe(false);
      expect(hasPathTraversal("C:\\music\\foo..bar\\track..01.mp3")).toBe(false);
    });

    it("rejects dot-dot path traversal segments", () => {
      expect(hasPathTraversal("..")).toBe(true);
      expect(hasPathTraversal("../song.mp3")).toBe(true);
      expect(hasPathTraversal("..\\song.mp3")).toBe(true);
      expect(hasPathTraversal("/music/../etc/passwd")).toBe(true);
      expect(hasPathTraversal("/music/..\\etc/passwd")).toBe(true);
      expect(hasPathTraversal("a/../b")).toBe(true);
      expect(hasPathTraversal("a/..")).toBe(true);
    });
  });
});
