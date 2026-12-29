import { redirect } from "next/navigation";

/** The app has no site of its own: the front page is the portal's. A deployment can put one here. */
export default function Home() {
  redirect("/portal");
}
