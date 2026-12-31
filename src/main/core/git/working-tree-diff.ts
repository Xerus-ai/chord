/**
 * `git diff` of a checkout for the views that poll it. Paths come back as they
 * are on disk (git quotes and octal-escapes a non-ASCII one by default), and
 * the read leaves the index alone: by default `git diff` rewrites the index
 * when a file's timestamp changed, taking the lock a stage or commit needs.
 */
export const WORKING_TREE_DIFF = [
  '-c',
  'core.quotepath=false',
  '-c',
  'diff.autoRefreshIndex=false',
  'diff',
];

/** git's id for the empty tree: the base of a checkout with no commit yet. */
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
