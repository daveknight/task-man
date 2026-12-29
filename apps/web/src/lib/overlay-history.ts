/**
 * The address for the task sheet, the image preview, the completed log, and Home todos.
 *
 *   /                              the board
 *   /completed                     the completed log
 *   /home                          Home todos
 *   /tasks/<taskId>                the task sheet, or the detail pane on a wide window
 *   /tasks/<taskId>/files/<fileId> a previewable image on that task
 *   /home/tasks/<taskId>           a Home todos task
 *   /home/tasks/<taskId>/files/<fileId>
 *
 * The query string stays put (`?today=`, `?autosignin=`). A file that is not
 * previewable never uses the files path: it still opens its signed URL.
 * A shared or refreshed link is stacked as board, then task, then preview, so
 * Back closes the preview, then the task, then leaves the board. A completed
 * log link is stacked as board, then the log, so Back returns to the board
 * and Forward opens the log again. Which weeks are open is remembered on the
 * device, so coming back shows the log as it was left. A Home todos link is
 * stacked as board, then Home todos. A Home todos task is stacked as board,
 * then Home todos, then the task.
 */

export const COMPLETED_PATH = '/completed';
export const HOME_PATH = '/home';

export type OverlayAddress = {
  taskId: string | null;
  fileId: string | null;
  log: boolean;
  home: boolean;
};

export type OverlayHistoryState = {
  overlay: 'board' | 'task' | 'file' | 'log' | 'home';
  /** The screen under a completed-log entry this screen pushed, so Back can restore it before popstate. */
  logBack?: OverlayAddress;
};

export type OverlayEntry = {
  overlay: OverlayHistoryState['overlay'];
  path: string;
  search: string;
};

export type HistoryAction =
  | { type: 'none' }
  | { type: 'push'; overlay: 'task' | 'file' | 'log' | 'home'; url: string }
  | { type: 'replace'; overlay: 'board' | 'task' | 'file' | 'home'; url: string }
  | { type: 'back'; steps: 1 | 2 | 3 };

const BOARD: OverlayAddress = { taskId: null, fileId: null, log: false, home: false };

const TASK_PATH = /^\/tasks\/([^/]+)$/;
const FILE_PATH = /^\/tasks\/([^/]+)\/files\/([^/]+)$/;
const HOME_TASK_PATH = /^\/home\/tasks\/([^/]+)$/;
const HOME_FILE_PATH = /^\/home\/tasks\/([^/]+)\/files\/([^/]+)$/;

function normalizePath(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) return pathname.slice(0, -1);
  return pathname;
}

function decodeSegment(value: string): string | null {
  try {
    const decoded = decodeURIComponent(value);
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

function withSearch(path: string, search: string): string {
  if (!search) return path;
  return path + (search.startsWith('?') ? search : `?${search}`);
}

function address(partial: Partial<OverlayAddress> = {}): OverlayAddress {
  return { taskId: null, fileId: null, log: false, home: false, ...partial };
}

/** The task, preview file, completed log, or Home todos named by the path. */
export function parseOverlayPath(pathname: string): OverlayAddress {
  const path = normalizePath(pathname);
  if (path === COMPLETED_PATH) return address({ log: true });
  if (path === HOME_PATH) return address({ home: true });
  const homeFile = HOME_FILE_PATH.exec(path);
  if (homeFile) {
    const taskId = decodeSegment(homeFile[1] ?? '');
    const fileId = decodeSegment(homeFile[2] ?? '');
    if (taskId && fileId) return address({ taskId, fileId, home: true });
  }
  const homeTask = HOME_TASK_PATH.exec(path);
  if (homeTask) {
    const taskId = decodeSegment(homeTask[1] ?? '');
    if (taskId) return address({ taskId, home: true });
  }
  const file = FILE_PATH.exec(path);
  if (file) {
    const taskId = decodeSegment(file[1] ?? '');
    const fileId = decodeSegment(file[2] ?? '');
    if (taskId && fileId) return address({ taskId, fileId });
  }
  const task = TASK_PATH.exec(path);
  if (task) {
    const taskId = decodeSegment(task[1] ?? '');
    if (taskId) return address({ taskId });
  }
  return BOARD;
}

/** Path for a task, a preview, Home todos, or the board. Ids are encoded. */
export function overlayPath(taskId: string | null, fileId: string | null, home = false): string {
  if (!taskId) return home ? HOME_PATH : '/';
  const task = `${home ? HOME_PATH : ''}/tasks/${encodeURIComponent(taskId)}`;
  if (!fileId) return task;
  return `${task}/files/${encodeURIComponent(fileId)}`;
}

/**
 * History entries for a loaded address, oldest first. Null for the design
 * screens, which are not the board. A task or preview gets a board entry under
 * it. Anything else under `/tasks` is sent back to the board.
 */
export function overlayHistoryEntries(pathname: string, search: string): OverlayEntry[] | null {
  const path = normalizePath(pathname);
  if (path === '/design' || path.startsWith('/design/')) return null;
  const query = search && !search.startsWith('?') ? `?${search}` : search;
  if (path === COMPLETED_PATH) {
    return [
      { overlay: 'board', path: '/', search: query },
      { overlay: 'log', path: COMPLETED_PATH, search: query },
    ];
  }
  if (path === HOME_PATH) {
    return [
      { overlay: 'board', path: '/', search: query },
      { overlay: 'home', path: HOME_PATH, search: query },
    ];
  }
  const address = parseOverlayPath(path);
  if (address.taskId) {
    const entries: OverlayEntry[] = address.home
      ? [
          { overlay: 'board', path: '/', search: query },
          { overlay: 'home', path: HOME_PATH, search: query },
          { overlay: 'task', path: overlayPath(address.taskId, null, true), search: query },
        ]
      : [
          { overlay: 'board', path: '/', search: query },
          { overlay: 'task', path: overlayPath(address.taskId, null), search: query },
        ];
    if (address.fileId) entries.push({ overlay: 'file', path: overlayPath(address.taskId, address.fileId, address.home), search: query });
    return entries;
  }
  if (path.startsWith('/tasks') || path.startsWith('/home/')) return [{ overlay: 'board', path: '/', search: query }];
  return [{ overlay: 'board', path: path || '/', search: query }];
}

/** Opening a task from the board or Home todos pushes. Switching tasks replaces. A preview stays put. */
export function openTaskAction(current: OverlayAddress, taskId: string, search: string): HistoryAction {
  if (!taskId || current.fileId || current.taskId === taskId || current.log) return { type: 'none' };
  const url = withSearch(overlayPath(taskId, null, current.home), search);
  if (current.taskId) return { type: 'replace', overlay: 'task', url };
  return { type: 'push', overlay: 'task', url };
}

/** A preview pushes on top of its task. Another preview of the same task replaces. */
export function openFileAction(current: OverlayAddress, taskId: string, fileId: string, search: string): HistoryAction {
  if (!taskId || !fileId || current.taskId !== taskId || current.fileId === fileId) return { type: 'none' };
  const url = withSearch(overlayPath(taskId, fileId, current.home), search);
  if (current.fileId) return { type: 'replace', overlay: 'file', url };
  return { type: 'push', overlay: 'file', url };
}

/** Opening the completed log pushes it on top of the board, a task, or a preview. */
export function openLogAction(current: OverlayAddress, search: string): HistoryAction {
  if (current.log) return { type: 'none' };
  return { type: 'push', overlay: 'log', url: withSearch(COMPLETED_PATH, search) };
}

/** Opening Home todos pushes it on top of the board, a task, or a preview. */
export function openHomeAction(current: OverlayAddress, search: string): HistoryAction {
  if (current.home && !current.taskId) return { type: 'none' };
  return { type: 'push', overlay: 'home', url: withSearch(HOME_PATH, search) };
}

/**
 * Where Back from the completed log returns. A log this screen pushed remembers
 * the screen under it. A direct link has the board stacked under it instead.
 */
export function logReturnAddress(state: OverlayHistoryState | null): OverlayAddress {
  const back = state?.logBack;
  if (!back || back.log) return BOARD;
  return address({ taskId: back.taskId, fileId: back.fileId, home: back.home });
}

/** Close the completed log. Back when we pushed it; otherwise replace so a direct link doesn't leave the site. */
export function closeLogAction(current: OverlayAddress, state: OverlayHistoryState | null, search: string): HistoryAction {
  if (!current.log) return { type: 'none' };
  if (state?.overlay === 'log') return { type: 'back', steps: 1 };
  return { type: 'replace', overlay: 'board', url: withSearch('/', search) };
}

/**
 * Close Home todos. Back when we pushed it; otherwise replace so a direct link
 * doesn't leave the site. An open Home todos task steps back past the task too.
 */
export function closeHomeAction(current: OverlayAddress, state: OverlayHistoryState | null, search: string): HistoryAction {
  if (!current.home) return { type: 'none' };
  if (current.fileId && state?.overlay === 'file') return { type: 'back', steps: 3 };
  if (current.taskId && !current.fileId && state?.overlay === 'task') return { type: 'back', steps: 2 };
  if (!current.taskId && state?.overlay === 'home') return { type: 'back', steps: 1 };
  return { type: 'replace', overlay: 'board', url: withSearch('/', search) };
}

/** Close the preview. Back when we pushed it; otherwise replace so a direct link doesn't leave the site. */
export function closeFileAction(current: OverlayAddress, state: OverlayHistoryState | null, search: string): HistoryAction {
  if (!current.fileId || !current.taskId) return { type: 'none' };
  if (state?.overlay === 'file') return { type: 'back', steps: 1 };
  return { type: 'replace', overlay: 'task', url: withSearch(overlayPath(current.taskId, null, current.home), search) };
}

/**
 * Close the task. Back when we pushed it. A preview still on top steps back
 * past both, which is how a deleted task leaves. Otherwise replace with the board
 * or Home todos.
 */
export function closeTaskAction(current: OverlayAddress, state: OverlayHistoryState | null, search: string): HistoryAction {
  if (!current.taskId) return { type: 'none' };
  if (current.fileId && state?.overlay === 'file') return { type: 'back', steps: 2 };
  if (!current.fileId && state?.overlay === 'task') return { type: 'back', steps: 1 };
  if (current.home) return { type: 'replace', overlay: 'home', url: withSearch(HOME_PATH, search) };
  return { type: 'replace', overlay: 'board', url: withSearch('/', search) };
}

export interface HistoryHost {
  location: { readonly pathname: string; readonly search: string };
  history: {
    readonly state: OverlayHistoryState | null;
    replaceState(state: OverlayHistoryState, title: string, url: string): void;
    pushState(state: OverlayHistoryState, title: string, url: string): void;
  };
}

/** Tag the current entry, and stack the board (and the task) under a deep link. Safe to call again. */
export function installOverlayHistory(host: HistoryHost) {
  const entries = overlayHistoryEntries(host.location.pathname, host.location.search);
  if (!entries || entries.length === 0) return;
  const top = entries[entries.length - 1]!;
  const state = host.history.state;
  if (state?.overlay === top.overlay && host.location.pathname === top.path && host.location.search === top.search) return;
  const [first, ...rest] = entries;
  host.history.replaceState({ overlay: first!.overlay }, '', first!.path + first!.search);
  for (const entry of rest) host.history.pushState({ overlay: entry.overlay }, '', entry.path + entry.search);
}
