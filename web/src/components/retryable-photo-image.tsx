"use client";

import { useState } from "react";
import Image from "next/image";

type RetryablePhotoImageProps = {
  src: string;
  alt: string;
  width: number;
  height: number;
  containerClassName?: string;
  imageClassName?: string;
  onOpen?: () => void;
  onDoubleClick?: () => void;
};

/** Protected photo URLs can briefly fail while storage or connectivity recovers. */
export default function RetryablePhotoImage({
  src,
  alt,
  width,
  height,
  containerClassName = "",
  imageClassName = "",
  onOpen,
  onDoubleClick,
}: RetryablePhotoImageProps) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);

  return (
    <div className={`relative ${containerClassName}`}>
      {failed ? (
        <div role="img" aria-label={alt} className="flex min-h-24 h-full w-full flex-col items-center justify-center gap-2 bg-[#eeeae1] px-3 py-4 text-center text-xs text-[var(--muted)]">
          <span>Фото временно недоступно</span>
          <button
            type="button"
            aria-label={`Повторить загрузку: ${alt}`}
            onClick={() => {
              setFailed(false);
              setAttempt((current) => current + 1);
            }}
            className="min-h-9 rounded-full border border-[var(--line)] bg-white px-3 text-xs font-medium text-[var(--forest)] hover:bg-[var(--ivory)]"
          >
            Повторить
          </button>
        </div>
      ) : (
        <>
          {onOpen ? (
            <button type="button" onClick={onOpen} aria-label={`Открыть фотографию ${alt}`} className="block h-full w-full">
              <Image key={attempt} src={src} alt={alt} width={width} height={height} unoptimized loading="lazy" onError={() => setFailed(true)} onDoubleClick={onDoubleClick} className={imageClassName} />
            </button>
          ) : (
            <Image key={attempt} src={src} alt={alt} width={width} height={height} unoptimized loading="lazy" onError={() => setFailed(true)} onDoubleClick={onDoubleClick} className={imageClassName} />
          )}
        </>
      )}
    </div>
  );
}
