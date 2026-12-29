import {
  escapePostgrestValue,
  buildPostgrestFilter,
} from "@/libs/utils/postgrest";

describe("postgrest utils", () => {
  describe("escapePostgrestValue", () => {
    it("値を二重引用符で囲み、内部の二重引用符を二重化する", () => {
      expect(escapePostgrestValue("%Rock%")).toBe('"%Rock%"');
      expect(escapePostgrestValue('%"Rock"%')).toBe('"%""Rock""%"');
      expect(escapePostgrestValue("%Rock),id.eq.1%")).toBe(
        '"%Rock),id.eq.1%"'
      );
    });
  });

  describe("buildPostgrestFilter", () => {
    it("column.op.value 形式の安全なフィルタ文字列を返す", () => {
      expect(buildPostgrestFilter("genre", "ilike", "%Rock%")).toBe(
        'genre.ilike."%Rock%"'
      );
      expect(buildPostgrestFilter("genre", "ilike", '%a,b)"c%')).toBe(
        'genre.ilike."%a,b)""c%"'
      );
    });
  });
});
