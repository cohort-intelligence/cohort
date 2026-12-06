export function filterContextFiles<T extends { path: string }>(
  files: readonly T[],
  search: string,
): T[] {
  const query = search.trim().replaceAll('\\', '/').toLowerCase()
  return files.filter((file) => file.path.replaceAll('\\', '/').toLowerCase().includes(query))
}
