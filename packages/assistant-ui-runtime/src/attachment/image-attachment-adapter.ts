/**
 * 图片附件适配器：让输入框的 `+` 能选图，并在提交时把图片转成 data URL。
 *
 * assistant-ui 自带的 `SimpleImageAttachmentAdapter` 没有体积约束，
 * 而图片 data URL 会随消息原文落库（`vico_messages.content`），
 * 不设上限会撑大存储并拖慢上下文，因此这里在 `add()` 阶段先按体积挡掉。
 */
import {
  SimpleImageAttachmentAdapter,
  type AttachmentAdapter,
  type CompleteAttachment,
  type PendingAttachment,
} from '@assistant-ui/react';

/** 单张图片体积上限（8MB）：覆盖常见照片，又不至于把消息体撑到几十 MB */
export const DEFAULT_MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export interface ImageAttachmentAdapterOptions {
  /** 单张图片允许的最大字节数，默认 {@link DEFAULT_MAX_IMAGE_BYTES} */
  maxBytes?: number;
}

/** 字节数 → 便于阅读的 MB 文案 */
function toMegabytes(bytes: number): string {
  return `${Math.round((bytes / (1024 * 1024)) * 100) / 100}MB`;
}

/**
 * 创建图片附件适配器（只接受 `image/*`）。
 *
 * @param options - 体积上限
 * @returns 供 `useLocalRuntime` 的 `adapters.attachments` 使用
 */
export function createImageAttachmentAdapter({
  maxBytes = DEFAULT_MAX_IMAGE_BYTES,
}: ImageAttachmentAdapterOptions = {}): AttachmentAdapter {
  const base = new SimpleImageAttachmentAdapter();

  return {
    accept: base.accept,
    async add({file}): Promise<PendingAttachment> {
      if (file.size > maxBytes) {
        // 文案用英文：这类失败会直接抛到 UI 的附件状态上
        throw new Error(
          `Image is too large: ${toMegabytes(file.size)} (max ${toMegabytes(maxBytes)})`,
        );
      }
      return base.add({file});
    },
    async send(attachment, options): Promise<CompleteAttachment> {
      return base.send(attachment, options);
    },
    async remove(): Promise<void> {
      return base.remove();
    },
  };
}
