export function imageContentType(file: { type?: string; name?: string } | null | undefined): string | null;
export const PHOTO_BATCH_SIZE: number;
export function photoBatches(files: File[]): File[][];

export function uploadPresignedImage(
  url: string,
  fields: Record<string, string>,
  file: File,
  options?: {
    onProgress?: (percent: number) => void;
    onXhr?: (xhr: XMLHttpRequest) => void;
    timeoutMs?: number;
  },
): Promise<void>;
