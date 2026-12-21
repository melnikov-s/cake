import { Store } from "r-state-tree";
import type {
  ProjectSessionAttachInput,
  ProjectSessionAttachResult,
} from "../../contracts/project-sessions/project-session-data";
import { describeError } from "../lib/error-details";
import { ClientContext } from "./context/ClientContext";
import { ModelCatalogContext } from "./context/ModelCatalogContext";
import { ProjectCatalogContext } from "./context/ProjectCatalogContext";

/** Owns the "Attach session…" dialog: attach an existing external integration session to a
 * Project by its native ID, then open it. The ID field is the single source of the chosen
 * session, so a future `history.discover` list can fill it without changing the workflow. */
export class ProjectSessionAttachStore extends Store<{
  openSession(sessionId: string): Promise<boolean | void>;
}> {
  projectPath: string | undefined;
  integration = "";
  nativeRef = "";
  busy = false;
  error: string | undefined;
  /** Shown only after a submit attempt, so an empty field is not an error while typing. */
  showValidation = false;
  private revision = 0;

  private get client() {
    return ClientContext.consume(this)!;
  }

  private get directory() {
    return ModelCatalogContext.consume(this)!.integrations;
  }

  get projectName() {
    return this.projectPath
      ? ProjectCatalogContext.consume(this)!.nameForPath(this.projectPath)
      : "Project";
  }

  /** Installed, healthy custom integrations. Pi sessions are discovered, never attached. */
  get integrations() {
    return this.directory.entries.filter((entry) => !entry.builtin && !entry.error);
  }

  /** Loads the installed directory on demand; it never lists external sessions. */
  async available() {
    if (!this.directory.loaded) await this.directory.load();
    return this.integrations.length > 0;
  }

  get nativeRefError() {
    return this.showValidation && !this.nativeRef.trim()
      ? "Enter the external session ID."
      : undefined;
  }

  get integrationError() {
    return this.showValidation && !this.integrations.some((entry) => entry.id === this.integration)
      ? "Choose an installed integration."
      : undefined;
  }

  get canSubmit() {
    return Boolean(this.projectPath && !this.busy);
  }

  async show(projectPath: string) {
    this.revision++;
    this.projectPath = projectPath;
    this.nativeRef = "";
    this.error = undefined;
    this.showValidation = false;
    this.busy = false;
    await this.available();
    if (!this.integrations.some((entry) => entry.id === this.integration))
      this.integration = this.integrations[0]?.id ?? "";
  }

  close() {
    if (this.busy) return;
    this.revision++;
    this.projectPath = undefined;
    this.error = undefined;
  }

  setIntegration(id: string) {
    this.integration = id;
    this.error = undefined;
  }

  setNativeRef(value: string) {
    this.nativeRef = value;
    this.error = undefined;
  }

  /** Attach then open. A reference that is already attached opens its existing session. */
  async submit() {
    const projectPath = this.projectPath;
    if (!projectPath || this.busy) return;
    this.showValidation = true;
    if (this.nativeRefError || this.integrationError) return;
    const revision = ++this.revision;
    this.busy = true;
    this.error = undefined;
    try {
      const result = await this.attach({
        projectPath,
        integration: this.integration,
        nativeRef: this.nativeRef.trim(),
      });
      if (revision !== this.revision) return;
      this.busy = false;
      this.close();
      await this.props.openSession(result.sessionId);
    } catch (error) {
      if (revision === this.revision) this.error = describeError(error).message;
    } finally {
      if (revision === this.revision) this.busy = false;
    }
  }

  /** The shared attach call for the dialog and the `sessions.attach` agent operation. */
  attach(input: ProjectSessionAttachInput): Promise<ProjectSessionAttachResult> {
    return this.client.projectSessions.attach(input, { signal: this.signal });
  }
}
