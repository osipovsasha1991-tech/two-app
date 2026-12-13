import { useEffect, useRef, useState, type ComponentProps } from "react";
import { ios, resolveImage } from "./api";

type Props = ComponentProps<"img"> & { src: string; unoptimized?: boolean };

// Wait until the image is near the viewport before requesting its short-lived S3 URL.
function ProtectedImage({ src, ...props }: Props) {
  const ref = useRef<HTMLImageElement>(null);
  const [url, setURL] = useState<string>();
  useEffect(() => {
    const image = ref.current!;
    let active = true;
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      void resolveImage(src).then(value => {
        if (active) setURL(value);
      }).catch(() => {
        if (active) image.dispatchEvent(new Event("error"));
      });
    }, { rootMargin: "200px" });
    observer.observe(image);
    return () => { active = false; observer.disconnect(); };
  }, [src]);
  return <img {...props} ref={ref} src={url} referrerPolicy="no-referrer" />;
}

export default function Image({ unoptimized, ...props }: Props) {
  void unoptimized;
  return ios && props.src.startsWith("/api/")
    ? <ProtectedImage key={props.src} {...props} />
    : <img {...props} />;
}
