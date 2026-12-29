/* Helpers for showing an AI answer as readable text, shared by the
   private report and the client portal. */

/** Turns an answer's markdown into readable plain paragraphs. */
export function plainParagraphs(markdown: string): string[] {
  return markdown
    .replace(/\(\[[^\]]*\]\([^)]*\)\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*\|?\s*:?-{2,}.*$/gm, "")
    .replace(/^\s*[-*]\s+/gm, "• ")
    .split(/\n{2,}/)
    .map((block) => block.replace(/\s*\|\s*/g, "  ·  ").replace(/^ · |\s·\s*$/g, "").trim())
    .filter(Boolean);
}

/** Wraps every mention of the brand in a <mark>. */
export function Highlighted({ text, brand, className }: { text: string; brand: string; className?: string }) {
  const pattern = new RegExp(`(${brand.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
  const parts = text.split(pattern);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <mark key={index} className={className}>
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}
