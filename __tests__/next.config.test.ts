/**
 * @jest-environment node
 */
import path from "path";

describe("next.config.js", () => {
  it("Server Actions の bodySizeLimit が 50mb に設定されている", () => {
    const nextConfig = require(path.resolve(__dirname, "../next.config.js"));
    expect(nextConfig.experimental?.serverActions?.bodySizeLimit).toBe("50mb");
  });
});
