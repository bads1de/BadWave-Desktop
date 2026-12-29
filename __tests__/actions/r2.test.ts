/**
 * @jest-environment node
 */
import { uploadFileToR2, deleteFileFromR2 } from "@/actions/r2";
import { requireAdmin } from "@/libs/admin";
import { PutObjectCommand } from "@aws-sdk/client-s3";

jest.mock("@/libs/admin");
jest.mock("@aws-sdk/client-s3", () => ({
  PutObjectCommand: jest.fn(),
  DeleteObjectCommand: jest.fn(),
}));
jest.mock("@/libs/s3", () => ({
  __esModule: true,
  default: {
    send: jest.fn(),
  },
}));
jest.mock("@/libs/utils", () => ({
  sanitizeTitle: jest.fn((title: string) => title),
}));

describe("r2 actions", () => {
  const mockFile = new File(["test content"], "test.mp3", { type: "audio/mpeg" });

  beforeEach(() => {
    jest.clearAllMocks();
    (requireAdmin as jest.Mock).mockResolvedValue(undefined);
  });

  describe("uploadFileToR2", () => {
    it("should return error when admin check fails", async () => {
      (requireAdmin as jest.Mock).mockRejectedValue(new Error("管理者権限が必要です"));

      const formData = new FormData();
      formData.append("file", mockFile);
      formData.append("bucketName", "song");

      const result = await uploadFileToR2(formData);
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return error when file is missing", async () => {
      const formData = new FormData();
      formData.append("bucketName", "song");

      const result = await uploadFileToR2(formData);
      expect(result.success).toBe(false);
      expect(result.error).toBe("ファイルとバケット名は必須です");
    });

    it("should return error when file field is not an uploadable File object", async () => {
      const { default: s3Client } = require("@/libs/s3");
      const formData = new FormData();
      formData.append("file", "not-a-file");
      formData.append("bucketName", "song");

      const result = await uploadFileToR2(formData);
      expect(result.success).toBe(false);
      expect(result.error).toBe("ファイルとバケット名は必須です");
      expect(s3Client.send).not.toHaveBeenCalled();
    });

    it("should return error when bucketName is missing", async () => {
      const formData = new FormData();
      formData.append("file", mockFile);

      const result = await uploadFileToR2(formData);
      expect(result.success).toBe(false);
      expect(result.error).toBe("ファイルとバケット名は必須です");
    });

    it("should return error for invalid bucket name without calling s3Client.send", async () => {
      const { default: s3Client } = require("@/libs/s3");
      const formData = new FormData();
      formData.append("file", mockFile);
      formData.append("bucketName", "invalid-bucket");

      const result = await uploadFileToR2(formData);
      expect(result.success).toBe(false);
      expect(result.error).toBe("不正なバケット名です");
      expect(s3Client.send).not.toHaveBeenCalled();
    });

    it("should successfully upload file to R2", async () => {
      const { default: s3Client } = require("@/libs/s3");
      s3Client.send.mockResolvedValue({});

      process.env.R2_SONG_URL = "https://r2.example.com/songs";

      const formData = new FormData();
      formData.append("file", mockFile);
      formData.append("bucketName", "song");

      const result = await uploadFileToR2(formData);
      expect(result.success).toBe(true);
      expect(result.url).toBeDefined();
      expect(result.url).toContain("r2.example.com");
    });

    it("should fail when bucket public URL env var is missing or blank", async () => {
      const { default: s3Client } = require("@/libs/s3");
      const originalUrl = process.env.R2_SONG_URL;
      try {
        delete process.env.R2_SONG_URL;

        const formData = new FormData();
        formData.append("file", mockFile);
        formData.append("bucketName", "song");

        const missingResult = await uploadFileToR2(formData);
        expect(missingResult.success).toBe(false);
        expect(missingResult.error).toBe("R2の公開URLが設定されていません");

        process.env.R2_SONG_URL = "   ";
        const blankResult = await uploadFileToR2(formData);
        expect(blankResult.success).toBe(false);
        expect(blankResult.error).toBe("R2の公開URLが設定されていません");
        expect(s3Client.send).not.toHaveBeenCalled();
      } finally {
        if (originalUrl === undefined) {
          delete process.env.R2_SONG_URL;
        } else {
          process.env.R2_SONG_URL = originalUrl;
        }
      }
    });

    it("should reject disallowed MIME type or extension for the target bucket", async () => {
      const { default: s3Client } = require("@/libs/s3");
      const originalSongUrl = process.env.R2_SONG_URL;
      const originalImageUrl = process.env.R2_IMAGE_URL;
      const originalSpotlightUrl = process.env.R2_SPOTLIGHT_URL;
      try {
        process.env.R2_SONG_URL = "https://r2.example.com/songs";
        process.env.R2_IMAGE_URL = "https://r2.example.com/images";
        process.env.R2_SPOTLIGHT_URL = "https://r2.example.com/spotlight";

        const htmlFormData = new FormData();
        htmlFormData.append(
          "file",
          new File(["<h1>hi</h1>"], "evil.html", { type: "text/html" })
        );
        htmlFormData.append("bucketName", "song");

        const svgFormData = new FormData();
        svgFormData.append(
          "file",
          new File(["<svg></svg>"], "xss.svg", { type: "image/svg+xml" })
        );
        svgFormData.append("bucketName", "image");

        const mismatchFormData = new FormData();
        mismatchFormData.append(
          "file",
          new File(["img"], "pic.png", { type: "image/png" })
        );
        mismatchFormData.append("bucketName", "spotlight");

        const htmlResult = await uploadFileToR2(htmlFormData);
        const svgResult = await uploadFileToR2(svgFormData);
        const mismatchResult = await uploadFileToR2(mismatchFormData);

        expect(htmlResult.success).toBe(false);
        expect(htmlResult.error).toBe("サポートされていないファイル形式です");
        expect(svgResult.success).toBe(false);
        expect(svgResult.error).toBe("サポートされていないファイル形式です");
        expect(mismatchResult.success).toBe(false);
        expect(mismatchResult.error).toBe("サポートされていないファイル形式です");
        expect(s3Client.send).not.toHaveBeenCalled();
      } finally {
        if (originalSongUrl === undefined) {
          delete process.env.R2_SONG_URL;
        } else {
          process.env.R2_SONG_URL = originalSongUrl;
        }
        if (originalImageUrl === undefined) {
          delete process.env.R2_IMAGE_URL;
        } else {
          process.env.R2_IMAGE_URL = originalImageUrl;
        }
        if (originalSpotlightUrl === undefined) {
          delete process.env.R2_SPOTLIGHT_URL;
        } else {
          process.env.R2_SPOTLIGHT_URL = originalSpotlightUrl;
        }
      }
    });

    it("should not send ACL public-read header to R2", async () => {
      const { default: s3Client } = require("@/libs/s3");
      const originalUrl = process.env.R2_SONG_URL;
      try {
        s3Client.send.mockResolvedValue({});
        process.env.R2_SONG_URL = "https://r2.example.com/songs";

        const formData = new FormData();
        formData.append("file", mockFile);
        formData.append("bucketName", "song");

        const result = await uploadFileToR2(formData);
        expect(result.success).toBe(true);
        expect(PutObjectCommand).toHaveBeenCalledWith(
          expect.not.objectContaining({ ACL: expect.anything() })
        );
      } finally {
        if (originalUrl === undefined) {
          delete process.env.R2_SONG_URL;
        } else {
          process.env.R2_SONG_URL = originalUrl;
        }
      }
    });
  });

  describe("deleteFileFromR2", () => {
    it("should return error when admin check fails", async () => {
      (requireAdmin as jest.Mock).mockRejectedValue(new Error("管理者権限が必要です"));

      const result = await deleteFileFromR2("song", "test.mp3");
      expect(result.success).toBe(false);
    });

    it("should return error when params are missing", async () => {
      const result = await deleteFileFromR2("" as any, "");
      expect(result.success).toBe(false);
      expect(result.error).toBe("バケット名とファイルパスは必須です");
    });

    it("should successfully delete file", async () => {
      const { default: s3Client } = require("@/libs/s3");
      s3Client.send.mockResolvedValue({});

      const result = await deleteFileFromR2("song", "test.mp3");
      expect(result.success).toBe(true);
    });

    it("should reject invalid bucket name or unsafe filePath", async () => {
      const { default: s3Client } = require("@/libs/s3");

      const badBucket = await deleteFileFromR2("invalid" as any, "test.mp3");
      expect(badBucket.success).toBe(false);
      expect(badBucket.error).toBe("不正なバケット名です");

      const badPath = await deleteFileFromR2("song", "../secret.mp3");
      expect(badPath.success).toBe(false);
      expect(s3Client.send).not.toHaveBeenCalled();
    });
  });
});
