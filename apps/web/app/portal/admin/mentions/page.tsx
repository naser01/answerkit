import type { Metadata } from "next";
import { MentionsView } from "@/components/admin/AdminViews";
import { PageHeader } from "@/components/portal/ui/parts";
import { mentionsMatrix } from "@/hosted/portal-data.ts";
import { staffPage } from "@/lib/server/staff";

export const metadata: Metadata = { title: "Question mentions · Agency", robots: { index: false, follow: false } };

export default async function MentionsPage({ searchParams }: PageProps<"/portal/admin/mentions">) {
  const params = await searchParams;
  const requested = typeof params.brand === "string" ? params.brand : null;
  const { orgs, data } = await staffPage("/portal/admin/mentions", async (sql) => {
    const slug = requested ?? (await sql`select slug from organizations order by case kind when 'client' then 0 else 1 end, name limit 1`)[0]?.slug ?? null;
    return { slug: slug as string | null, matrix: slug ? await mentionsMatrix(sql, slug) : null };
  });

  return (
    <>
      <PageHeader eyebrow="Agency" title="Question mentions" />
      <MentionsView matrix={data.matrix} brands={orgs.map((org) => ({ slug: org.slug, name: org.name }))} brand={data.slug} base="/portal/admin" />
    </>
  );
}
