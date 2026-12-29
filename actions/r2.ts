"use server";

import { PutObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { sanitizeTitle } from "@/libs/utils";
import s3Client from "@/libs/s3";
import { requireAdmin } from "@/libs/admin";
import { getErrorMessage } from "../electron/lib/error";

// ============================================================================
// Types
// ============================================================================

/**
 * R2のバケット名
 */
export type BucketName = "spotlight" | "song" | "image" | "video" | "pulse";

const BUCKET_URL_MAP: Record<BucketName, () => string | undefined> = {
  spotlight: () => process.env.R2_SPOTLIGHT_URL,
  song: () => process.env.R2_SONG_URL,
  image: () => process.env.R2_IMAGE_URL,
  video: () => process.env.R2_VIDEO_URL,
  pulse: () => process.env.R2_PULSE_URL,
};

function getBucketBaseUrl(bucketName: string | null | undefined): string | null {
  if (!bucketName || !Object.prototype.hasOwnProperty.call(BUCKET_URL_MAP, bucketName)) {
    return null;
  }
  return BUCKET_URL_MAP[bucketName as BucketName]() ?? "";
}

function isUploadableFile(value: unknown): value is File {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as File).name === "string" &&
    typeof (value as File).size === "number" &&
    typeof (value as File).arrayBuffer === "function"
  );
}

function isSafeObjectKey(filePath: string): boolean {
  return (
    filePath.length > 0 &&
    !filePath.includes("..") &&
    !filePath.includes("/") &&
    !filePath.includes("\\")
  );
}

/**
 * アップロード結果
 */
export interface UploadResult {
  success: boolean;
  url?: string;
  error?: string;
}

/**
 * 削除結果
 */
export interface DeleteResult {
  success: boolean;
  error?: string;
}

// ============================================================================
// Upload
// ============================================================================

/**
 * R2にファイルをアップロードし、アップロードされたファイルのURLを返します。
 * これはServer Actionです - クライアントから直接呼び出せます。
 *
 * @param formData - アップロードするファイルとメタデータを含むFormData
 * @returns {Promise<UploadResult>} - アップロード結果
 */
export async function uploadFileToR2(
  formData: FormData
): Promise<UploadResult> {
  try {
    // 管理者権限チェック
    await requireAdmin();

    const rawFile = formData.get("file");
    const bucketName = formData.get("bucketName") as BucketName | null;
    const fileNamePrefix = formData.get("fileNamePrefix") as string | null;

    if (!isUploadableFile(rawFile) || !bucketName) {
      return {
        success: false,
        error: "ファイルとバケット名は必須です",
      };
    }

    const file = rawFile;

    const baseUrl = getBucketBaseUrl(bucketName);
    if (baseUrl === null) {
      return {
        success: false,
        error: "不正なバケット名です",
      };
    }

    const maxSize = 50 * 1024 * 1024; // 50MB

    if (file.size > maxSize) {
      return {
        success: false,
        error: "ファイルのサイズが50MBを超えています",
      };
    }

    // ファイル名から拡張子を抽出
    const originalName = file.name;
    const lastDotIndex = originalName.lastIndexOf(".");
    const extension =
      lastDotIndex !== -1 ? originalName.slice(lastDotIndex) : "";
    const baseName =
      lastDotIndex !== -1 ? originalName.slice(0, lastDotIndex) : originalName;

    const fileName = `${fileNamePrefix || "file"}-${sanitizeTitle(
      baseName
    )}-${Date.now()}${extension}`;

    // FileをBuffer/Uint8Arrayに変換
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: fileName,
      Body: buffer,
      ContentType: file.type,
      ACL: "public-read",
    });

    await s3Client.send(command);

    return {
      success: true,
      url: `${baseUrl}/${fileName}`,
    };
  } catch (error: unknown) {
    console.error("R2 upload error:", error);
    return {
      success: false,
      error: getErrorMessage(error, "ファイルのアップロードに失敗しました"),
    };
  }
}

// ============================================================================
// Delete
// ============================================================================

/**
 * Cloudflare R2から指定したファイルを削除する
 * これはServer Actionです - クライアントから直接呼び出せます。
 *
 * @param bucketName - バケット名
 * @param filePath - 削除するファイルのパス（ファイル名のみ）
 * @returns {Promise<DeleteResult>} - 削除結果
 */
export async function deleteFileFromR2(
  bucketName: BucketName,
  filePath: string
): Promise<DeleteResult> {
  try {
    // 管理者権限チェック
    await requireAdmin();

    if (!bucketName || !filePath) {
      return {
        success: false,
        error: "バケット名とファイルパスは必須です",
      };
    }

    if (getBucketBaseUrl(bucketName) === null) {
      return {
        success: false,
        error: "不正なバケット名です",
      };
    }

    if (!isSafeObjectKey(filePath)) {
      return {
        success: false,
        error: "不正なファイルパスです",
      };
    }

    const command = new DeleteObjectCommand({
      Bucket: bucketName,
      Key: filePath,
    });

    await s3Client.send(command);

    return {
      success: true,
    };
  } catch (error: unknown) {
    console.error("R2 delete error:", error);
    return {
      success: false,
      error: getErrorMessage(error, "ファイルの削除に失敗しました"),
    };
  }
}
