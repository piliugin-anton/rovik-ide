import { createContext, useContext } from 'solid-js';
import { openInEditor, type OpenInEditor } from './openInEditor';
import { preparationToRetry } from './planPreparation';
import { harnessRequest } from './polyglotHarness';
import { notify } from './notifications';

/** The chat and turn that produced a file link, including partially loaded history. */
export interface PreparationFileOrigin {
  root: string;
  dialogId: string;
  preparationId?: string;
  /** The request may be on a page before this message. */
  beforeSeq?: number;
}

/** Markdown, code fences and tool buttons inherit the owning message's workspace. */
export const PreparationFileContext = createContext<() => PreparationFileOrigin | undefined>();

function stagedPath(path: string): string | undefined {
  const normalized = path.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.startsWith('.rovik-preparation/')) return normalized;
  // Tools also report absolute host paths. Only the private relative suffix reaches the host.
  if (/^(?:\/|[A-Za-z]:\/)/.test(normalized))
    return /\/(\.rovik-preparation\/.+)$/.exec(normalized)?.[1];
}

/** Opens the staged text on the owning host, with the same editor navigation as a project file. */
export function usePreparationFiles() {
  const originOf = useContext(PreparationFileContext);
  function matches(path: string) {
    return !!originOf?.() && !!stagedPath(path);
  }
  async function read(
    origin: PreparationFileOrigin,
    path: string,
    at: OpenInEditor['at'],
    openProject: () => Promise<void>
  ) {
    try {
      const { root, dialogId, beforeSeq } = origin;
      const id =
        origin.preparationId ?? (await preparationToRetry(dialogId, beforeSeq))?.preparationId;
      if (!id) return await openProject();
      const text = await harnessRequest<string>(
        { root, dialogId },
        {
          action: 'readPreparationFile',
          dialogId,
          preparationId: id,
          path,
        }
      );
      const name = path.split('/').pop()!;
      await openInEditor({
        path: ['preparation', dialogId, id, path].join(':'),
        at,
        focus: true,
        marks: {
          compare: { title: name + ' (preparation)', fileName: path, before: text, after: text },
        },
      });
    } catch (cause) {
      notify({
        kind: 'error',
        title: 'Couldn’t open the preparation file',
        message: String(cause),
      });
    }
  }
  function open(request: OpenInEditor, openProject = () => openInEditor(request)) {
    const origin = originOf?.();
    const relative = stagedPath(request.path);
    if (origin && relative) void read(origin, relative, request.at, openProject);
    else void openProject();
  }
  return { matches, open };
}
