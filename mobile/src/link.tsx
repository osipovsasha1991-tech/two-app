import type { ComponentProps } from "react";
import { useRouter } from "./navigation";

export default function Link({ href, ...props }: ComponentProps<"a"> & { href: string }) {
  const router = useRouter();
  return <a {...props} href={href} onClick={event => {
    event.preventDefault();
    router.push(href);
  }} />;
}
