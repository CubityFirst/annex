import type { FolderContents } from "@/hooks/useFolderContents";

// What the File Manager last showed for each folder, so going back to one can
// show it at once while it is fetched again. In memory only: a reload starts
// afresh. The keys carry the sign-in token, because another tab can switch
// accounts, and people see different things in the same folder.

export const MAX_FOLDER_COPIES = 20;
const copies = new Map<string, FolderContents>();

export function folderCopy(key: string): FolderContents | undefined {
  return copies.get(key);
}

export function saveFolderCopy(contents: FolderContents): void {
  if (contents.key === null) return;
  copies.delete(contents.key); // so it goes back in as the newest
  copies.set(contents.key, contents);
  if (copies.size > MAX_FOLDER_COPIES) copies.delete(copies.keys().next().value!);
}

/** Without a key, forgets every folder: apiFetch does that whenever the user
 *  changes something, so nobody is shown a folder without their own change. */
export function forgetFolderCopies(key?: string): void {
  if (key === undefined) copies.clear();
  else copies.delete(key);
}
