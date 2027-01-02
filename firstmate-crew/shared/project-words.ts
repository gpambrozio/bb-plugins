/** "Acme Web", "acme-web" and "acme_web" are one project: bb and a backlog line may spell it differently. */
export function projectWords(name: string): string {
  return name.trim().toLowerCase().replace(/[\s_-]+/g, "-");
}
