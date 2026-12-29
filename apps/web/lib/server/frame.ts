import { revalidatePath } from "next/cache";

/**
 * After an action that changes what a brand's frame shows (drafts
 * waiting, a trial started, the plan, a revision under way): the
 * brand's layout is drawn again with the page the action goes back to.
 * A layout is otherwise kept as the person moves between pages.
 *
 * Next.js wants a layout named by its route pattern; this marks every
 * brand's frame, which costs nothing: none of it is kept on the server,
 * and the browser keeps only the brand it shows.
 */
export function frameChanged() {
  revalidatePath("/portal/[slug]", "layout");
}
