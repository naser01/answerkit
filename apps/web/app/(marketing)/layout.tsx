import Link from "next/link";
import type { ReactNode } from "react";
import Logo from "@/components/site/Logo";

/** The pages anyone can read (the content API's docs): the logo, which leads to the portal, and the page. */
export default function PublicLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="absolute inset-x-0 top-0 z-[2] mx-auto flex h-20 max-w-[1320px] items-center px-5 sm:px-8">
        <Link href="/portal">
          <Logo className="h-7 w-auto" eager />
        </Link>
      </header>
      {children}
    </>
  );
}
