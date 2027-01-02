/**
 * Which bb project each card belongs to, and its name. bb stamps every worker's thread with its project's id;
 * the tag `crew spawn` leaves beside it is whatever the first mate typed, an id or a name, and a backlog line
 * has a name. So the thread's id decides, a line's name is matched to bb's projects, and the names are bb's.
 */
import { projectWords } from "../shared/project-words";
import type { FleetCard } from "../shared/types";
import { errorText, type Log } from "./log";
import type { ProjectsPort } from "./ports";

export type NamedProject = Awaited<ReturnType<ProjectsPort["list"]>>[number];

/** How long a list is good for: a renamed project shows its new name within this. */
export const PROJECTS_FRESH_MS = 60_000;

/** What a project is called when neither bb nor the first mate's words name it. Never its id. */
export const UNKNOWN_PROJECT = "Unknown project";

/** How bb spells a project's id. */
const PROJECT_ID = /^proj_[a-z0-9]+$/;

/**
 * bb's projects, kept between the board's refreshes. Read again once a minute, and at once for an id not asked
 * for before, such as a project just added. A read that fails is logged and leaves the list as it was.
 */
export class ProjectList {
  private known: readonly NamedProject[] = [];
  private readAt: number | null = null;
  /** Ids bb did not list at the last read, so a deleted project does not cause a read on every refresh. */
  private absent: ReadonlySet<string> = new Set();
  private reading: Promise<void> | null = null;

  constructor(
    private readonly projects: () => Pick<ProjectsPort, "list">,
    private readonly log: Log,
    private readonly now: () => number = Date.now,
  ) {}

  /** The projects, as of the last minute or so, with these ids looked for. */
  async read(ids: readonly string[]): Promise<readonly NamedProject[]> {
    if (this.reading !== null) await this.reading;
    if (!this.covers(ids)) await (this.reading ??= this.refresh(ids).finally(() => (this.reading = null)));
    return this.known;
  }

  private covers(ids: readonly string[]): boolean {
    if (this.readAt === null || this.now() - this.readAt >= PROJECTS_FRESH_MS) return false;
    return ids.every((id) => this.absent.has(id) || this.known.some((project) => project.id === id));
  }

  private async refresh(ids: readonly string[]): Promise<void> {
    try {
      this.known = await this.projects().list();
    } catch (error) {
      this.log.error(`Could not read bb's projects: ${errorText(error)}`);
    }
    this.readAt = this.now();
    this.absent = new Set(ids.filter((id) => !this.known.some((project) => project.id === id)));
  }
}

/** The cards with bb's names for their projects; bb is not asked when no card has a project. */
export async function withProjectNames(cards: readonly FleetCard[], list: ProjectList): Promise<FleetCard[]> {
  if (!cards.some(({ crew, backlog }) => crew !== null || backlog?.project)) return [...cards];
  return nameProjects(cards, await list.read(projectIdsOf(cards)));
}

/** The project ids these cards name, for `ProjectList.read`. */
export function projectIdsOf(cards: readonly FleetCard[]): string[] {
  const ids = cards.flatMap(({ crew, backlog }) => [crew?.projectId, backlog?.project]);
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && PROJECT_ID.test(id)))];
}

/** The text when it is a name, and null for an id or nothing. */
function asName(text: string | null | undefined): string | null {
  return text && !PROJECT_ID.test(text) ? text : null;
}

/**
 * The cards with their project's id and name. What a worker's backlog line, or else its tag, calls its project
 * names one bb does not list (deleted, or the list could not be read), and files other lines that use a name
 * bb no longer has (a renamed project). A name several projects share means the one with a worker on the
 * board, else the first.
 */
export function nameProjects(cards: readonly FleetCard[], projects: readonly NamedProject[]): FleetCard[] {
  const listed = new Map(projects.map(({ id, name }) => [id, name]));
  /** The project of the card's worker. One without a tag is in its thread's project unless its backlog line says another. */
  const ofWorker = ({ crew, backlog }: FleetCard): string | null => {
    if (!crew) return null;
    return crew.project !== null || (!backlog?.project && listed.has(crew.projectId)) ? crew.projectId : null;
  };

  const withWorkers = new Set(cards.map(ofWorker));
  const calledBy = (words: (card: FleetCard) => string | null | undefined): NamedProject[] =>
    cards.flatMap((card) => {
      const id = ofWorker(card);
      const name = asName(words(card));
      return id === null || name === null ? [] : [{ id, name }];
    });
  const called = [...calledBy((card) => card.backlog?.project), ...calledBy((card) => card.crew?.project)];

  const named = (name: string): string | null => {
    const spelled = (each: NamedProject) => projectWords(each.name) === projectWords(name);
    const matches = [projects.filter((each) => each.name === name), projects.filter(spelled), called.filter(spelled)];
    const same = matches.find((some) => some.length > 0) ?? [];
    return (same.find(({ id }) => withWorkers.has(id)) ?? same[0])?.id ?? null;
  };
  const nameOf = (id: string) => listed.get(id) ?? called.find((each) => each.id === id)?.name ?? UNKNOWN_PROJECT;

  return cards.map((card) => {
    const line = card.backlog?.project ?? null;
    const id = ofWorker(card) ?? (line === null ? null : PROJECT_ID.test(line) ? line : named(line));
    return id === null ? card : { ...card, projectId: id, project: nameOf(id) };
  });
}
