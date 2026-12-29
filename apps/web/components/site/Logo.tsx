import Image from "next/image";
import { instance } from "@/instance.config";

/** The instance's logo, or its name in words. */
export default function Logo({
  tone = "dark",
  className = "h-7 w-auto",
  eager = false,
}: {
  tone?: "dark" | "light";
  className?: string;
  eager?: boolean;
}) {
  if (instance.logo) return <Image src={instance.logo} alt={instance.name} width={180} height={32} unoptimized className={className} loading={eager ? "eager" : "lazy"} />;
  return (
    <span className={`inline-flex items-center gap-2 whitespace-nowrap text-[19px] font-semibold leading-none tracking-[-0.03em] ${tone === "dark" ? "text-obsidian" : "text-porcelain"} ${className}`}>
      <span aria-hidden="true" className="size-3 rounded-full bg-signal ring-1 ring-obsidian/20" />
      {instance.name}
    </span>
  );
}
