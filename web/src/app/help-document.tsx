import Link from "next/link";
import type { ReactNode } from "react";

export function Contact() {
  const email = "osipov.sasha.1991@gmail.com";
  return <a className="break-all underline underline-offset-4" href={`mailto:${email}`}>{email}</a>;
}

export default function HelpDocument({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-12 leading-relaxed text-[#254638]">
      <Link href="/" className="font-bold tracking-[0.3em]">TWO</Link>
      <h1 className="mt-10 mb-8 font-serif text-4xl text-balance">{title}</h1>
      <article className="space-y-4 text-[#252923] [&_h2]:mt-8 [&_h2]:text-xl [&_h2]:font-semibold">{children}</article>
      <nav className="mt-12 flex flex-wrap gap-5 border-t border-[#dedbd2] pt-6 underline underline-offset-4">
        <Link href="/support">Поддержка</Link>
        <Link href="/privacy">Конфиденциальность</Link>
      </nav>
    </main>
  );
}
