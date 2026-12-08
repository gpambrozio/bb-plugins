/**
 * A thread's git repositories as bb's Git plugin lists them (bb 0.51, get-bb/bb#8062): the workspace's
 * own (`label` ""), and the repositories of the project's extra folders or found inside the workspace.
 * The Git plugin lists every repository's changed files in one list, a path outside the workspace's own
 * repository written `<label>/<path>`; patches, file sides and Viewed marks take those paths as they
 * are. A label is the repository's folder relative to the workspace (`../shared`, `packages/api`), or
 * its absolute path on another drive, so it never collides with a path inside the workspace's own.
 * No SDK import: the app groups its file list with this too.
 */
import { z } from "zod";

export const diffRepoSchema = z
  .object({
    /** "" for the workspace's own repository. */
    label: z.string(),
    /** The repository's top level on the workspace's machine. */
    rootPath: z.string(),
    /** `main`, `folder` (an extra folder) or `discovered` (found inside a folder); open to more. */
    source: z.string(),
    /** Why this repository's changes could not be read, or null. */
    error: z.string().nullable(),
  })
  .strict();
export type DiffRepo = z.infer<typeof diffRepoSchema>;

/**
 * The repository a listed path belongs to and the path inside it, as the Git plugin's
 * `locateGitDiffRepoPath` finds it: the longest label that prefixes the path, else the unlabelled
 * repository. Null when no repository claims the path.
 */
export function locateRepoPath<Repo extends { label: string }>(repos: readonly Repo[], path: string): { repo: Repo; relativePath: string } | null {
  let found: { repo: Repo; relativePath: string } | null = null;
  for (const repo of repos) {
    if (repo.label.length === 0) {
      if (found === null) found = { repo, relativePath: path };
      continue;
    }
    const prefix = `${repo.label}/`;
    if (path.startsWith(prefix) && (found === null || found.repo.label.length < repo.label.length)) {
      found = { repo, relativePath: path.slice(prefix.length) };
    }
  }
  return found;
}

/** A repository's name in the file list: its label, or the last folder of its root for the unlabelled one. */
export function repoDisplayName(repo: Pick<DiffRepo, "label" | "rootPath">): string {
  if (repo.label.length > 0) return repo.label;
  return repo.rootPath.split(/[\\/]/u).filter(Boolean).at(-1) ?? repo.rootPath;
}

/** The header drawn above a repository's first file in the list. */
export interface RepoHeader {
  name: string;
  rootPath: string;
  fileCount: number;
}

/**
 * The repository headers of a file list, keyed by the path of each repository's first file in it, as
 * bb's Changes panel draws them: none unless the thread has two repositories or more.
 */
export function repoHeaders(repos: readonly DiffRepo[], files: readonly { path: string }[]): Map<string, RepoHeader> {
  const headers = new Map<string, RepoHeader>();
  if (repos.length < 2) return headers;
  const byRepo = new Map<DiffRepo, { first: string; count: number }>();
  for (const file of files) {
    const located = locateRepoPath(repos, file.path);
    if (located === null) continue;
    const current = byRepo.get(located.repo);
    if (current === undefined) byRepo.set(located.repo, { first: file.path, count: 1 });
    else current.count += 1;
  }
  for (const [repo, { first, count }] of byRepo) headers.set(first, { name: repoDisplayName(repo), rootPath: repo.rootPath, fileCount: count });
  return headers;
}
