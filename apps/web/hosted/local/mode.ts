import path from "node:path";

/* ---------------------------------------------------------------
   Local mode: the portal for one person and one workspace, opened with
   `answerkit open` on their own computer. The command starts this app
   with the settings below; without ANSWERKIT_LOCAL_FOLDER this module
   says null and the app is the server it always was.

     ANSWERKIT_LOCAL_FOLDER  the workspace, or the folder one will be made in
     ANSWERKIT_LOCAL_DATA    where the portal's own notes are kept (its database)
     ANSWERKIT_LOCAL_KEY     made at each start; the address the command opens carries it
     ANSWERKIT_LOCAL_DEMO    "1" for the kit's example: read-only, no keys

   There is one user and one brand, so their ids are constants: nothing
   in the database of one workspace is ever mixed with another's.
   --------------------------------------------------------------- */

export const LOCAL_ORG = "a0000000-0000-4000-8000-000000000001";
export const LOCAL_USER = "a0000000-0000-4000-8000-000000000002";
/** The brand's place in the portal's addresses. */
export const LOCAL_SLUG = "here";

export type LocalMode = { folder: string; data: string; key: string; demo: boolean };

let mode: LocalMode | null | undefined;

/** The settings `answerkit open` started this app with; null on a server. */
export function localMode(): LocalMode | null {
  if (mode !== undefined) return mode;
  const folder = process.env.ANSWERKIT_LOCAL_FOLDER;
  if (!folder) return (mode = null);
  const data = process.env.ANSWERKIT_LOCAL_DATA;
  const key = process.env.ANSWERKIT_LOCAL_KEY;
  // Never half a local mode: a server started without a key would let anyone on this computer in.
  if (!data || !key || key.length < 32) throw new Error("Local mode needs ANSWERKIT_LOCAL_DATA and a long ANSWERKIT_LOCAL_KEY. Start it with: npx answerkit open");
  return (mode = { folder: path.resolve(/* turbopackIgnore: true */ folder), data: path.resolve(/* turbopackIgnore: true */ data), key, demo: process.env.ANSWERKIT_LOCAL_DEMO === "1" });
}

export const isLocal = () => localMode() !== null;
export const isDemo = () => localMode()?.demo ?? false;
