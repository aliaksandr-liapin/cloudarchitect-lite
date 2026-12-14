import { awsCatalog, samples } from '@cloudarchitect/catalog';
import {
  MODEL_OPTIONS,
  modelWithProvider,
  Project,
  applyPatch,
  migrateProject,
  setAdviceStatus,
  validateProject,
  YOU_DECIDE,
  type AdviceStatus,
  type Container,
  type Finding,
  type GapTopic,
  type GenerateResponse,
  type PatchOp,
  type Requirement,
  type ReviewQuestion,
  type ReviewResponse,
  type ReviewTopic,
} from '@cloudarchitect/domain';
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  EdgeChangeset,
  type Connection,
  type Edge,
  type FitViewOptions,
  type Node,
  type NodeChangeset,
  type ReactFlowInstance,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type ReviewRequestInput } from './api';
import { errorCode, errorMessage, isTransient } from './errors';
import { ClarifyCard } from './ClarifyCard';
import { GeneratePanel, type GenerateInput } from './GeneratePanel';
import { BusyBanner, type StepId } from './GenerationStatus';
import { edgeTypes } from './edges';
import {
  applyLayout,
  type ContainerNodeData,
  type ServiceNodeData,
  containerMinSize,
  dropRoutes,
  fitsChildren,
  needsLayout,
  recoverRoutes,
  keepEdgeState,
  keepFlowState,
  NODE_SIZE,
  toFlow,
  type Routes,
} from './layout';
import {
  DEMO,
  DEMO_BANNER,
  DEMO_EXAMPLE,
  DEMO_OPINION_UNAVAILABLE,
  demoExampleNote,
  REPO_URL,
  demoBootSelection,
  demoIconSource,
  withDemoExample,
} from './demo';
import { AiModelPanel, useModelChoice } from './models';
import {
  containerIcon,
  loadIcons,
  nextIconStep,
  serviceIcon,
  type IconState,
  type IconUrls,
} from './icons';
import { MarkScale, nodeTypes, type EditableData, type ResizeRect } from './nodes';
import { EMPTY_HISTORY, record, redo, undo, type History } from './history';
import { Details, type Selection } from './Details';
import { AddPanel, DRAG_MIME, type AddItem } from './AddPanel';
import {
  absolutePosition,
  atNodeLimit,
  canNest,
  nestRefusal,
  connectionError,
  containerAt,
  deletionOps,
  dragReparents,
  newContainer,
  newEdge,
  newExternalNode,
  newServiceNode,
  placeNew,
  NEW_CONTAINER_SIZE,
  reparentNode,
  selectedIds,
  selectionFrom,
  shouldHandleShortcut,
} from './edit';
import { canExport, exportImage, type ImageFormat } from './exportImage';
import { toMermaid } from './mermaid';
import {
  bootProject,
  downloadBlob,
  downloadJson,
  fileBaseName,
  loadProject,
  readJsonFile,
  saveProject,
} from './storage';
import {
  idbVersionStore,
  confirmReplace,
  keepCurrent,
  prepareReplace,
  unavailableVersionStore,
  type Kept,
  type ProjectVersion,
  type ReplaceUi,
} from './versions';
import {
  clampPanelWidth,
  maxPanelWidth,
  PANEL_MIN,
  PANEL_STEP,
  PANEL_WIDTH_KEY,
  PANEL_DEFAULT,
  readSavedPanelWidth,
  toolbarPanelWidth,
  readExportHistory,
  readTheme,
  EXPORT_HISTORY_KEY,
  THEME_KEY,
  writePref,
  type Theme,
} from './prefs';
import { storeImportedVersions } from './projectFile';
import { findingMarks } from './findingMarks';
import { adviceMarks } from './adviceMarks';
import { applyAnswers, applyOpinion, replaceWithGenerated } from './secondOpinion';
import { SecondOpinionPanel } from './SecondOpinionPanel';
import { HelpLink, PanelToggle, ToolToggles, ToolWindow, WINDOW_TITLES } from './ToolWindow';
import {
  clampWindowWidth,
  freeArea,
  maxWindowWidth,
  readOpenWindows,
  readWindowWidths,
  revealDelta,
  TOOL_WINDOWS_KEY,
  toggleWindow,
  windowWidth,
  writeWindowWidths,
  type Box,
  type ToolWindowId,
  type WindowWidths,
} from './toolWindows';
import { VersionsPanel } from './VersionsPanel';

const services = new Map(awsCatalog.services.map((s) => [s.id, s]));
const displayName = (id: string) => services.get(id)?.displayName ?? id;

type Questions = Extract<GenerateResponse, { status: 'questions' }>;

/** Extraction is quick; after this the request is almost always in the generation step. */
const DESIGNING_AFTER_MS = 8000;
const CANCELLED = 'Generation cancelled.';
const REVIEW_CANCELLED = 'Second opinion cancelled.';
/** The Checks window's one-line explanation (spec §1). */
export const CHECKS_INTRO =
  '26 fixed rules, re-run after every edit. Certain, free, the same every time.';

interface DialogSpec {
  message: string;
  actions: { label: string; value: string; primary?: boolean }[];
}
const replaceDialog = (message: string): DialogSpec => ({
  message,
  actions: [
    { label: 'Cancel', value: 'cancel' },
    { label: 'Replace', value: 'replace', primary: true },
  ],
});
const STORAGE_DIALOG: DialogSpec = {
  message:
    'Could not keep a copy of the current diagram in browser storage. Export it as JSON first, or replace it anyway?',
  actions: [
    { label: 'Cancel', value: 'cancel' },
    { label: 'Replace anyway', value: 'replace' },
    { label: 'Export JSON', value: 'export', primary: true },
  ],
};

type Toast = { text: string; restore?: ProjectVersion; undo?: boolean };

/** Fit the whole diagram with padding, never zooming past 100 %. */
// xyflow 13 reads a bare number as pixels; 5% matches the old 0.12 (legacy units).
const FIT: FitViewOptions = { padding: '5%', maxZoom: 1 };
const NO_ROUTES: Routes = new Map();

/**
 * Keep this identity stable. A new array on every render made React Flow re-attach its key
 * listeners mid-event, so after Ctrl+Z on Windows/Linux it missed the "z" key-up and ignored
 * Delete until the page was reloaded.
 */
const DELETE_KEYS = ['Backspace', 'Delete'];

export function App() {
  const [project, setProject] = useState<Project>();
  const [nodes, setNodes] = useState<Node[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [selected, setSelected] = useState<Selection>();
  const [error, setError] = useState<string>();
  const [setupPending, setSetupPending] = useState(false);
  const modelState = useModelChoice();
  const [step, setStep] = useState<StepId>();
  /** When the running generation or second opinion started: the busy banner's timer. */
  const [startedAt, setStartedAt] = useState<number>();
  /** Startup could not read browser storage: edit in memory only, never save over the stored project. */
  const [storageDown, setStorageDown] = useState(false);
  const storageDownRef = useRef(false);
  const [clarify, setClarify] = useState<Questions>();
  const [versions, setVersions] = useState<ProjectVersion[]>([]);
  const [toast, setToast] = useState<Toast>();
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [exportHistory, setExportHistory] = useState(readExportHistory);
  const [panelWidth, setPanelWidth] = useState(() => readSavedPanelWidth() ?? PANEL_DEFAULT);
  const barActions = useRef<HTMLDivElement>(null);
  // Until the user drags the column, line its left edge up with the toolbar's right-hand group.
  // Plain setPanelWidth: the default is not saved as the user's choice.
  useLayoutEffect(() => {
    if (readSavedPanelWidth() !== undefined || !barActions.current) return;
    setPanelWidth(
      toolbarPanelWidth(window.innerWidth, barActions.current.getBoundingClientRect().left),
    );
  }, []);
  const [winWidth, setWinWidth] = useState(() => window.innerWidth);
  /** Counts versions saved by the replace step or Restore; opens the Versions section. */
  const [openWindows, setOpenWindows] = useState(readOpenWindows);
  const toggleToolWindow = (id: ToolWindowId) => {
    const next = toggleWindow(openWindows, id);
    setOpenWindows(next);
    writePref(TOOL_WINDOWS_KEY, JSON.stringify(next));
  };
  /** Widths the user dragged tool windows to, kept per browser; saved when a gesture ends. */
  const [windowWidths, setWindowWidths] = useState<WindowWidths>(readWindowWidths);
  const windowWidthChangedRef = useRef(false);
  const chooseWindowWidth = (id: ToolWindowId, width: number) => {
    windowWidthChangedRef.current = true;
    setWindowWidths((ws) => ({ ...ws, [id]: Math.round(clampWindowWidth(width, winWidth)) }));
  };
  const saveWindowWidths = () => {
    if (!windowWidthChangedRef.current) return;
    windowWidthChangedRef.current = false;
    writeWindowWidths(windowWidths);
  };
  const resetWindowWidth = (id: ToolWindowId) => {
    const next = { ...windowWidths };
    delete next[id];
    windowWidthChangedRef.current = false;
    setWindowWidths(next);
    writeWindowWidths(next);
  };
  /** The side panel starts shown on every load; hiding it lasts until the next reload. */
  const [sidePanel, setSidePanel] = useState(true);
  const toggleSidePanel = () => setSidePanel(!sidePanel);
  /** The component whose findings a marker click asked to see; they are highlighted in Checks. */
  const [focusedFindings, setFocusedFindings] = useState<string>();
  /** A second-opinion request is running (Cancel aborts it). */
  const [reviewing, setReviewing] = useState(false);
  /** The second opinion's questions, waiting for answers or Skip. */
  const [reviewQuestions, setReviewQuestions] = useState<ReviewQuestion[]>();
  const reviewAbortRef = useRef<AbortController>(undefined);
  const [dialog, setDialog] = useState<DialogSpec & { resolve(value: string): void }>();
  /** The request can still be aborted (false once its response has arrived). */
  const [cancellable, setCancellable] = useState(false);
  /** A replace flow (generated result, Restore) is running; see `exclusive`. */
  const [replacing, setReplacing] = useState(false);
  /** Auto layout's ELK pass is running: the latest project is not committed yet. */
  const [layingOut, setLayingOut] = useState(false);
  const [iconState, setIconState] = useState<IconState>();
  const [iconUrls, setIconUrls] = useState<IconUrls>({});
  const [iconTick, setIconTick] = useState(0);
  const replacingRef = useRef(false);
  const dialogOpenRef = useRef(false);
  const flowRef = useRef<ReactFlowInstance>(undefined);
  /** Fit the viewport once the next committed nodes render (generation, Restore, Import, Auto layout). */
  const fitPendingRef = useRef(false);
  /** ELK edge routes of the last layout pass, minus those a hand move or resize made stale. */
  const routesRef = useRef<Routes>(NO_ROUTES);
  const fileInput = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const abortRef = useRef<AbortController>(undefined);
  /** Latest committed project, for async flows that outlive a render. */
  const projectRef = useRef<Project>(undefined);
  const historyRef = useRef<History<Routes>>(EMPTY_HISTORY);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  /** The diagram the replace step already confirmed and kept, so a retry or Continue does not ask again. */
  const preparedRef = useRef<Kept & { project: Project | undefined }>(undefined);

  const versionStore = () => (storageDownRef.current ? unavailableVersionStore : idbVersionStore);

  const setHistory = useCallback((h: History<Routes>) => {
    historyRef.current = h;
    setCanUndo(h.past.length > 0);
    setCanRedo(h.future.length > 0);
  }, []);

  /** A different design was loaded: nothing before it can be undone. */
  const clearHistory = useCallback(() => setHistory(EMPTY_HISTORY), [setHistory]);

  /**
   * Single entry point for project changes: lay out if needed, persist, re-render. A layout pass
   * replaces the routes; otherwise `opts.routes` (default: the current ones) is drawn. `opts.recover`
   * (a loaded, imported or restored diagram) starts without routes and draws the ones
   * `recoverRoutes` finds still valid. `opts.fit` fits the viewport once the result renders.
   */
  const commit = useCallback(
    async (
      next: Project,
      forceLayout = false,
      opts: { routes?: Routes; recover?: boolean; fit?: boolean } = {},
    ) => {
      let laid = next;
      let routes = opts.recover ? NO_ROUTES : (opts.routes ?? routesRef.current);
      const layout = forceLayout || needsLayout(next);
      if (layout) ({ project: laid, routes } = await applyLayout(next));
      routesRef.current = routes;
      projectRef.current = laid;
      if (opts.fit) fitPendingRef.current = true;
      const flow = toFlow(laid, displayName, routes);
      setProject(laid);
      // Keep the selection (and so the resize handles and Details) and measured sizes across a commit.
      setNodes((current) => keepFlowState(current, flow.nodes));
      setEdges((current) => keepEdgeState(current, flow.edges));
      if (opts.recover && !layout) {
        void recoverRoutes(laid).then(
          (recovered) => {
            // A newer commit owns the diagram (and its routes) now.
            if (projectRef.current !== laid) return;
            routesRef.current = recovered;
            const { edges: next } = toFlow(laid, displayName, recovered);
            setEdges((current) => keepEdgeState(current, next));
          },
          () => undefined,
        );
      }
      if (storageDownRef.current) return;
      await saveProject(laid).catch(() =>
        setError('Could not save to browser storage — export JSON as a backup.'),
      );
    },
    [],
  );

  useEffect(() => {
    const sample = migrateProject(samples.myblog);
    void bootProject(() => loadProject(sample.projectId), sample)
      .then(({ project: loaded, storage }) => {
        const project = DEMO ? withDemoExample(loaded, sample.projectId, DEMO_EXAMPLE) : loaded;
        storageDownRef.current = storage === 'unavailable';
        setStorageDown(storageDownRef.current);
        clearHistory();
        return commit(project, false, { recover: true }).then(() => {
          if (!DEMO) return;
          const id = demoBootSelection(project);
          if (!id) return;
          setSelected({ kind: 'node', id });
          setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
        });
      })
      .catch((err: unknown) => setError(errorMessage(err)));
  }, [commit, clearHistory]);

  useEffect(() => {
    // Self-hosted installs: point to the wizard, but never block the local-first editor.
    if (DEMO) return;
    api.setupStatus().then(
      (s) => setSetupPending(s.available && !s.configured),
      () => undefined,
    );
  }, []);

  const projectId = project?.projectId;
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    const onResize = () => setWinWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const toggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    writePref(THEME_KEY, next);
  };

  const sideWidth = clampPanelWidth(panelWidth, winWidth);
  // Persist the width the user chose (not one a narrow window merely clamped), and only if a gesture changed it.
  const widthChangedRef = useRef(false);
  const chooseWidth = (width: number) => {
    widthChangedRef.current = true;
    setPanelWidth(width);
  };
  const persistWidth = () => {
    if (!widthChangedRef.current) return;
    widthChangedRef.current = false;
    writePref(PANEL_WIDTH_KEY, String(Math.round(panelWidth)));
  };

  const refreshVersions = useCallback(async (id: string) => {
    setVersions(
      await versionStore()
        .list(id)
        .catch(() => []),
    );
  }, []);
  useEffect(() => {
    if (!projectId) return;
    versionStore()
      .list(projectId)
      .then(setVersions, () => setVersions([]));
  }, [projectId]);

  useEffect(() => {
    if (dialog) dialogRef.current?.showModal();
  }, [dialog]);

  useEffect(() => {
    if (!fitPendingRef.current) return;
    fitPendingRef.current = false;
    // React Flow queues this until the new nodes are measured.
    void flowRef.current?.fitView({ ...FIT, duration: 300 });
  }, [nodes]);

  /** In-app confirmation; resolves with the chosen action's value ('cancel' on Escape). Rejects if one is open. */
  const ask = (spec: DialogSpec) =>
    new Promise<string>((resolve, reject) => {
      if (dialogOpenRef.current) return reject(new Error('A dialog is already open'));
      dialogOpenRef.current = true;
      setDialog({
        ...spec,
        resolve: (value) => {
          dialogOpenRef.current = false;
          dialogRef.current?.close();
          setDialog(undefined);
          resolve(value);
        },
      });
    });

  /** Runs one replace flow at a time, so two flows never version the same diagram or race their commits. */
  const exclusive = async (flow: () => Promise<void>) => {
    if (replacingRef.current) return;
    replacingRef.current = true;
    setReplacing(true);
    try {
      await flow();
    } finally {
      replacingRef.current = false;
      setReplacing(false);
    }
  };

  const replaceUi: ReplaceUi = {
    confirmEdits: async (message) => (await ask(replaceDialog(message))) === 'replace',
    storageFailed: async () => (await ask(STORAGE_DIALOG)) as 'cancel' | 'replace' | 'export',
    exportJson: downloadJson,
  };

  /**
   * Replace step (spec §2.4), before any request: confirm hand edits and keep the current diagram
   * as a version. False means "do not generate": no request is sent.
   */
  const prepare = async (): Promise<boolean> => {
    const current = projectRef.current;
    if (preparedRef.current && preparedRef.current.project === current) return true;
    const kept = await prepareReplace(versionStore(), current, replaceUi);
    if (!kept) return false;
    if (kept.saved && current) await refreshVersions(current.projectId);
    preparedRef.current = { ...kept, project: current };
    return true;
  };

  /** Shows a generated (already charged) project. Nothing here can discard it. */
  const showGenerated = async (generated: Project) => {
    const current = projectRef.current;
    const saved = preparedRef.current?.saved ?? undefined;
    preparedRef.current = undefined;
    setStep('checking');
    clearHistory();
    await commit(replaceWithGenerated(generated, current), true, { fit: true });
    setToast({ text: 'New diagram generated', restore: saved });
  };

  /** Restores a kept version; the diagram it replaces is kept as a version too. */
  const restore = (v: ProjectVersion) =>
    exclusive(async () => {
      const current = projectRef.current;
      setToast(undefined);
      if (!(await confirmReplace(current, replaceUi))) return;
      const kept = await keepCurrent(versionStore(), current, replaceUi);
      if (!kept) return;
      if (kept.saved && current) await refreshVersions(current.projectId);
      clearHistory();
      await commit(
        {
          ...migrateProject(v.project),
          projectId: current?.projectId ?? v.project.projectId,
          revision: (current?.revision ?? 0) + 1,
        },
        false,
        { recover: true, fit: true },
      );
    }).catch(showError);

  const showError = (err: unknown, context?: 'review') => {
    if (errorCode(err) === 'setup_required') setSetupPending(true);
    setError(errorMessage(err, context));
  };

  /**
   * Runs one gateway call with step status and Cancel; handles questions, results and errors.
   * `fromClarify` (Continue): the clarification card, with the user's answers and edits, stays
   * until the call succeeds, and also after an error a retry can fix.
   */
  const run = async (
    call: (signal: AbortSignal) => Promise<GenerateResponse>,
    first: StepId,
    fromClarify = false,
  ) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setError(undefined);
    setToast(undefined);
    if (!fromClarify) setClarify(undefined);
    setStep(first);
    setStartedAt(Date.now());
    setCancellable(true);
    const timer =
      first === 'reading'
        ? setTimeout(() => !ac.signal.aborted && setStep('designing'), DESIGNING_AFTER_MS)
        : undefined;
    try {
      const res = await call(ac.signal);
      clearTimeout(timer);
      if (ac.signal.aborted) return;
      // The response is here: nothing left to cancel, the rest happens in the browser.
      abortRef.current = undefined;
      setCancellable(false);
      setStep((s) => (s === 'reading' ? 'designing' : s));
      setClarify(res.status === 'questions' ? res : undefined);
      if (res.status === 'done') await showGenerated(res.project);
    } catch (err) {
      if (ac.signal.aborted) return; // cancel() already reported it
      if (fromClarify && !isTransient(err)) setClarify(undefined);
      if (err instanceof ApiError && err.code === 'client_closed') setToast({ text: CANCELLED });
      else showError(err);
    } finally {
      clearTimeout(timer);
      // A newer run owns the step; otherwise this run is over.
      if (abortRef.current === ac || abortRef.current === undefined) {
        abortRef.current = undefined;
        setCancellable(false);
        setStep(undefined);
      }
    }
  };

  /** Generate and Continue: the replace step first, then the request, as one exclusive flow. */
  const generateFlow = (request: () => Promise<void>) =>
    exclusive(async () => {
      setReviewQuestions(undefined);
      if (await prepare()) await request();
    }).catch(showError);

  const generate = (input: GenerateInput) =>
    generateFlow(() =>
      run(
        (signal) =>
          api.generate(
            {
              prompt: input.prompt,
              toggles: input.toggles,
              reviewRequirements: input.reviewRequirements,
              catalogVersion: awsCatalog.manifest.catalogVersion,
              model: modelState.choice,
            },
            signal,
          ),
        'reading',
      ),
    );

  const continueWith = (
    op: Questions,
    answers: Partial<Record<GapTopic, string>>,
    requirements: Requirement[],
  ) =>
    generateFlow(() =>
      run(
        (signal) =>
          api.continueGenerate(
            {
              operationId: op.operationId,
              operationToken: op.operationToken,
              answers,
              requirements,
            },
            signal,
          ),
        'designing',
        true,
      ),
    );

  const cancel = () => {
    if (!abortRef.current && !clarify) return;
    abortRef.current?.abort();
    abortRef.current = undefined;
    setCancellable(false);
    setStep(undefined);
    setClarify(undefined);
    setToast({ text: CANCELLED });
  };

  // The chosen model: named in the busy banner, with its typical wait (benchmark median).
  const chosenModel = MODEL_OPTIONS.find((m) => m.id === (modelState.choice ?? 'haiku'));
  const typicalSeconds = Math.round(chosenModel?.benchmark?.medianLatencySeconds ?? 0);
  const bannerModel = chosenModel && modelWithProvider(chosenModel);

  /** What to select once the commit that added it has rendered. */
  const pendingSelect = useRef<Selection | undefined>(undefined);
  const canvasRef = useRef<HTMLElement>(null);

  /**
   * A generation, a replace flow, a dialog or Auto layout is in progress: hold every other change to
   * the diagram.
   */
  const busy = step !== undefined || replacing || dialog !== undefined || layingOut || reviewing;

  /**
   * Every hand edit goes through here: the current design is remembered for Undo, then the change
   * is applied (patch ops, or a function of the latest project) and committed. Resolves once the
   * commit has landed (at once when nothing was changed).
   */
  const edit = useCallback(
    (
      change: PatchOp[] | ((p: Project) => Project),
      opts: { routes?: Routes; forceLayout?: boolean; fit?: boolean; toast?: string } = {},
    ): Promise<void> => {
      const current = projectRef.current;
      if (busy || !current) return Promise.resolve();
      let next: Project;
      try {
        next = Array.isArray(change)
          ? applyPatch(current, { baseRevision: current.revision, ops: change })
          : Project.parse({ ...change(current), revision: current.revision + 1 });
      } catch (err) {
        pendingSelect.current = undefined;
        setError(errorMessage(err));
        return Promise.resolve();
      }
      const before = historyRef.current;
      const recorded = record(before, current, routesRef.current);
      setHistory(recorded);
      // A toast's Undo belongs to the edit that raised it: a later edit takes it away.
      setToast((t) => (opts.toast ? { text: opts.toast, undo: true } : t?.undo ? undefined : t));
      return commit(next, opts.forceLayout ?? false, {
        ...(opts.routes ? { routes: opts.routes } : {}),
        ...(opts.fit ? { fit: true } : {}),
      }).catch((err: unknown) => {
        // Nothing changed on screen, so the step recorded for this edit goes too.
        if (historyRef.current === recorded) setHistory(before);
        setError(errorMessage(err));
      });
    },
    [busy, commit, setHistory],
  );

  // The item to select once the commit that added it has rendered.
  useEffect(() => {
    const pending = pendingSelect.current;
    if (!pending) return;
    const { kind, id } = pending;
    if (!(kind === 'edge' ? edges : nodes).some((x) => x.id === id)) return;
    pendingSelect.current = undefined;
    setEdges((es) => es.map((e) => ({ ...e, selected: kind === 'edge' && e.id === id })));
    setNodes((ns) => ns.map((n) => ({ ...n, selected: kind === 'node' && n.id === id })));
    setSelected({ kind, id });
  }, [nodes, edges]);

  // React Flow never deletes anything itself: the selected items go through edit(), then it is told no.
  const onBeforeDelete = useCallback(
    async ({ nodes: ns, edges: es }: { nodes: Node[]; edges: Edge[] }) => {
      const current = projectRef.current;
      if (busy || !current) return false;
      const ids = selectedIds(ns, es);
      const ops = deletionOps(current, ids);
      if (ops.length === 0) return false;
      const container = ops.some((o) => o.op === 'removeContainer');
      void edit(ops, container ? { toast: 'Container deleted' } : {});
      setSelected(undefined);
      return false;
    },
    [busy, edit],
  );

  const onConnect = useCallback(
    ({ source, target }: Connection) => {
      const current = projectRef.current;
      if (busy || !current) return;
      const problem = connectionError(current, source, target);
      if (problem) {
        setToast({ text: problem });
        return;
      }
      const edge = newEdge(source, target);
      pendingSelect.current = { kind: 'edge', id: edge.id };
      void edit([{ op: 'addEdge', edge }]);
    },
    [busy, edit],
  );

  const onReconnect = useCallback(
    (old: Edge, { source, target }: Connection) => {
      const current = projectRef.current;
      if (busy || !current) return;
      if (old.source === source && old.target === target) return;
      const without = { ...current, edges: current.edges.filter((e) => e.id !== old.id) };
      const problem = connectionError(without, source, target);
      if (problem) {
        setToast({ text: problem });
        return;
      }
      const routes = new Map(routesRef.current);
      routes.delete(old.id);
      void edit([{ op: 'updateEdge', id: old.id, changes: { source, target } }], { routes });
    },
    [busy, edit],
  );

  /**
   * Adds a catalog item. `drop` is an absolute flow point (the pointer); without it the item goes
   * inside the selected container, or at the centre of the canvas.
   */
  const addItem = (item: AddItem, drop?: { x: number; y: number }) => {
    const current = projectRef.current;
    const flow = flowRef.current;
    if (busy || !current || !flow) return;
    if (item.type !== 'container' && atNodeLimit(current)) {
      setToast({ text: 'This design has the maximum of 150 components.' });
      return;
    }
    const isContainer = item.type === 'container';
    const size = isContainer ? NEW_CONTAINER_SIZE : NODE_SIZE;
    let parent: Container | undefined;
    let at: { x: number; y: number };
    // Containers grown to make room, when the selected one is full.
    let grow: PatchOp[] = [];
    if (drop) {
      parent = containerAt(current, drop);
      const origin = absolutePosition(current, parent?.id);
      at = { x: drop.x - origin.x, y: drop.y - origin.y };
      if (!isContainer) {
        at = { x: at.x - size.width / 2, y: at.y - size.height / 2 };
      }
      // Keep it below the container's header, like the Add button does.
      if (parent) at = { x: Math.max(8, at.x), y: Math.max(32, at.y) };
    } else {
      const sel = selected?.kind === 'node' ? selected.id : undefined;
      parent = current.containers.find((c) => c.id === sel);
      if (parent?.size && isContainer) {
        at = { x: 16, y: 32 };
      } else if (parent?.size) {
        // The free spot nearest the selected container's centre, directly inside it.
        const origin = absolutePosition(current, parent.id);
        const centre = {
          x: origin.x + parent.size.width / 2,
          y: origin.y + parent.size.height / 2,
        };
        const placed = placeNew(current, centre, size, parent.id);
        at = placed.at;
        grow = (placed.grow ?? []).map((g): PatchOp => ({
          op: 'updateContainer',
          id: g.id,
          changes: { size: g.size },
        }));
      } else {
        // The middle of what the open tool windows leave visible, so the new item isn't under them.
        const rect = visibleCanvas();
        const centre = flow.screenToFlowPosition({
          x: (rect.left + rect.right) / 2,
          y: (rect.top + rect.bottom) / 2,
        });
        if (isContainer) {
          parent = undefined;
          at = { x: centre.x - size.width / 2, y: centre.y - size.height / 2 };
        } else {
          // The free spot nearest the view's centre, stored in the container it lands in.
          const placed = placeNew(current, centre, size);
          parent = current.containers.find((c) => c.id === placed.parentId);
          at = placed.at;
        }
      }
    }
    at = { x: Math.round(at.x), y: Math.round(at.y) };
    if (item.type === 'container') {
      if (!canNest(item.kind, parent?.kind)) {
        setToast({ text: nestRefusal(item.kind) });
        return;
      }
      const container = newContainer(item.kind, at, parent?.id);
      pendingSelect.current = { kind: 'node', id: container.id };
      void edit([{ op: 'addContainer', container }]);
      return;
    }
    const node =
      item.type === 'service'
        ? newServiceNode(item.serviceId, at, parent?.id)
        : newExternalNode(item.kind, at, parent?.id);
    pendingSelect.current = { kind: 'node', id: node.id };
    void edit([...grow, { op: 'addNode', node }]);
  };

  const onCanvasDragOver = (e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onCanvasDrop = (e: React.DragEvent) => {
    const raw = e.dataTransfer.getData(DRAG_MIME);
    if (!raw) return;
    e.preventDefault();
    let item: AddItem;
    try {
      item = JSON.parse(raw) as AddItem;
    } catch {
      return;
    }
    const flow = flowRef.current;
    if (!flow) return;
    addItem(item, flow.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  };

  const stepHistory = (move: typeof undo) => {
    const current = projectRef.current;
    if (busy || !current) return;
    const before = historyRef.current;
    const moved = move(before, current, routesRef.current);
    if (!moved) return;
    setHistory(moved.history);
    // A toast's Undo targets the edit it announced; once history moves, it would undo something else.
    setToast((t) => (t?.undo ? undefined : t));
    // The step's own routes redraw it as it was; without them (none recorded) recover them.
    void commit(
      moved.project,
      false,
      moved.routes ? { routes: moved.routes } : { recover: true },
    ).catch((err: unknown) => {
      if (historyRef.current === moved.history) setHistory(before);
      setError(errorMessage(err));
    });
  };
  const undoEdit = () => stepHistory(undo);
  const redoEdit = () => stepHistory(redo);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = shouldHandleShortcut(e, busy);
      if (!action) return;
      e.preventDefault();
      if (action === 'undo') undoEdit();
      else redoEdit();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  /**
   * One second-opinion call with Cancel, sending the current checks with the project. Resolves
   * undefined when it was cancelled or failed (the error is already shown).
   */
  const callReview = async (
    body: Omit<ReviewRequestInput, 'project' | 'model'>,
  ): Promise<ReviewResponse | undefined> => {
    const p = projectRef.current;
    if (!p) return undefined;
    reviewAbortRef.current?.abort();
    const ac = new AbortController();
    reviewAbortRef.current = ac;
    setError(undefined);
    setToast(undefined);
    setStartedAt(Date.now());
    setReviewing(true);
    try {
      return await api.review(
        {
          ...body,
          project: { ...p, findings: validateProject(p, awsCatalog) },
          model: modelState.choice,
        },
        ac.signal,
      );
    } catch (err) {
      if (ac.signal.aborted) return undefined; // cancelReview() already reported it
      if (err instanceof ApiError && err.code === 'client_closed')
        setToast({ text: REVIEW_CANCELLED });
      else showError(err, 'review');
      return undefined;
    } finally {
      if (reviewAbortRef.current === ac) {
        reviewAbortRef.current = undefined;
        setReviewing(false);
      }
    }
  };

  /**
   * Stores the advice as a new record and opens the Second opinion window. Not an undo step:
   * paid advice can never be undone away (spec §5).
   */
  const keepOpinion = async (res: Extract<ReviewResponse, { status: 'advice' }>) => {
    const current = projectRef.current;
    if (!current) return;
    try {
      await commit(applyOpinion(current, res, new Date()));
    } catch (err) {
      setError(errorMessage(err));
      return;
    }
    showWindow('opinion');
  };

  /** Get a second opinion: the model may ask up to three questions first (spec §2). */
  const askSecondOpinion = async () => {
    if (busy || !projectRef.current) return;
    setReviewQuestions(undefined);
    const res = await callReview({ mode: 'ask-allowed', skipped: [] });
    if (!res) return;
    if (res.status === 'questions') setReviewQuestions(res.questions);
    else await keepOpinion(res);
  };

  /**
   * The questions are answered: answers become requirements (an undoable edit), then the advice is
   * asked for with no more questions. An answer left at "Skip" is sent as a skipped topic.
   */
  const answerReview = async (
    questions: ReviewQuestion[],
    answers: Partial<Record<ReviewTopic, string>>,
  ) => {
    setReviewQuestions(undefined);
    const given = (t: ReviewTopic) => {
      const a = answers[t]?.trim();
      return a && a !== YOU_DECIDE ? a : undefined;
    };
    const skipped = questions.map((q) => q.topic).filter((t) => !given(t));
    const answered = Object.fromEntries(
      questions.flatMap((q) => {
        const a = given(q.topic);
        return a ? [[q.topic, a]] : [];
      }),
    ) as Partial<Record<ReviewTopic, string>>;
    if (Object.keys(answered).length > 0) await edit((p) => applyAnswers(p, answered, questions));
    const res = await callReview({ mode: 'advice-only', skipped, questionsAsked: questions });
    if (!res) return;
    // Questions are closed in this mode; another round of them is a failed call.
    if (res.status === 'questions') showError(new ApiError(502, 'generation_failed'));
    else await keepOpinion(res);
  };

  const cancelReview = () => {
    reviewAbortRef.current?.abort();
    reviewAbortRef.current = undefined;
    setReviewing(false);
    setReviewQuestions(undefined);
    setToast({ text: REVIEW_CANCELLED });
  };

  /** Done, dismiss and reopen: not undo steps (reopening reverses them). */
  const setStatus = (adviceId: string, status: AdviceStatus, note?: string) => {
    const current = projectRef.current;
    if (busy || !current) return;
    void commit(setAdviceStatus(current, adviceId, status, note, new Date())).catch(
      (err: unknown) => setError(errorMessage(err)),
    );
  };

  /** Why "Get a second opinion" cannot run now, if it cannot. */
  const opinionUnavailable = DEMO
    ? DEMO_OPINION_UNAVAILABLE
    : !project?.nodes.length
      ? 'Draw or generate a diagram first.'
      : modelState.offline
        ? 'AI service unavailable.'
        : setupPending
          ? 'Finish setup first.'
          : undefined;

  const example = DEMO ? DEMO_EXAMPLE : undefined;
  /** The demo says its second opinion is a recorded example while the sample still has it. */
  const demoNote =
    example && project?.secondOpinions.some((o) => o.id === example.id)
      ? demoExampleNote(example)
      : undefined;

  const findings: Finding[] = useMemo(
    () => (project ? validateProject(project, awsCatalog) : []),
    [project],
  );
  const marks = useMemo(() => findingMarks(findings, project?.edges ?? []), [findings, project]);
  const advised = useMemo(() => (project ? adviceMarks(project) : new Map()), [project]);
  /** Open (and outdated) advice, the count on the Second opinion toggle. */
  const openAdvice = useMemo(
    () =>
      (project?.secondOpinions ?? []).flatMap((o) => o.advice).filter((a) => a.status === 'open')
        .length,
    [project],
  );
  /** The components each finding is about, as its marker shows it. */
  const findingTargets = (f: Finding) => [
    ...f.nodeIds,
    ...f.containerIds,
    ...(project?.edges ?? []).filter((e) => f.edgeIds.includes(e.id)).map((e) => e.target),
  ];
  // A marker click opens Checks on that component's checks.
  useEffect(() => {
    if (!focusedFindings) return;
    canvasRef.current
      ?.querySelector('.findings li.is-focus')
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [focusedFindings, openWindows]);

  const onNodesChange = useCallback(
    (changes: NodeChangeset) => setNodes((ns) => changes.applyTo(ns)),
    [],
  );

  // Stable, and unchanged selections keep their object: xyflow 13 reports the selection again
  // whenever this handler changes, which with a new handler per render looped forever.
  const onSelectionChange = useCallback(
    ({ nodes: ns, edges: es }: { nodes: Node[]; edges: Edge[] }) =>
      setSelected((prev) => selectionFrom(prev, ns, es)),
    [],
  );

  // Edges take select changes only: removing or adding one is an edit of the Project.
  const onEdgesChange = useCallback(
    (changes: EdgeChangeset) =>
      setEdges((es) =>
        new EdgeChangeset(changes.toArray().filter((c) => c.type === 'select')).applyTo(es),
      ),
    [],
  );

  /**
   * A drag commits the new position of every node React Flow moved, so nothing moves on screen
   * without being in the Project. Only a single service node re-parents: the container under its
   * dragged centre becomes the parent.
   */
  const onNodeDragStop = useCallback(
    (_: unknown, dragged: Node, draggedNodes: Node[]) => {
      const p = projectRef.current;
      if (!p) return;
      const all = draggedNodes.length > 0 ? draggedNodes : [dragged];
      const moved = new Map<string, { x: number; y: number }>();
      for (const d of all) {
        const box = p.nodes.find((n) => n.id === d.id) ?? p.containers.find((c) => c.id === d.id);
        if (!box) continue;
        const old = box.position ?? { x: 0, y: 0 };
        if (old.x !== d.position.x || old.y !== d.position.y) moved.set(d.id, d.position);
      }
      const reparents = dragReparents(p, all);
      if (reparents.length === 0 && moved.size === 0) return;
      void edit(
        (q) => {
          const placed = {
            ...q,
            nodes: q.nodes.map((n) => {
              const position = moved.get(n.id);
              return position ? { ...n, position } : n;
            }),
            containers: q.containers.map((c) => {
              const position = moved.get(c.id);
              return position ? { ...c, position } : c;
            }),
          };
          return reparents.reduce((acc, r) => reparentNode(acc, r.id, r.target), placed);
        },
        {
          routes: dropRoutes(routesRef.current, p, [
            ...new Set([...moved.keys(), ...reparents.map((r) => r.id)]),
          ]),
        },
      );
    },
    [edit],
  );

  /**
   * A resize is a hand edit like a drag. Left and top handles move the box too; React Flow then shifts
   * a container's children back by the same amount so they stay put on screen, and so does this.
   */
  const onResized = useCallback(
    (id: string, { x, y, width, height }: ResizeRect) => {
      const p = projectRef.current;
      if (!p) return;
      const box = p.nodes.find((n) => n.id === id) ?? p.containers.find((c) => c.id === id);
      if (!box) return;
      const old = box.position ?? { x: 0, y: 0 };
      if (old.x === x && old.y === y && box.size?.width === width && box.size?.height === height)
        return;
      const position = { x, y };
      const size = { width, height };
      const shift = (pos: { x: number; y: number }) => ({
        x: pos.x - (x - old.x),
        y: pos.y - (y - old.y),
      });
      void edit(
        (q) => ({
          ...q,
          nodes: q.nodes.map((n) =>
            n.id === id
              ? { ...n, position, size }
              : n.containerId === id
                ? { ...n, position: shift(n.position) }
                : n,
          ),
          containers: q.containers.map((c) =>
            c.id === id
              ? { ...c, position, size }
              : c.parentId === id && c.position
                ? { ...c, position: shift(c.position) }
                : c,
          ),
        }),
        { routes: dropRoutes(routesRef.current, p, [id]) },
      );
    },
    [edit],
  );

  /** Loads the official icons, polling every 3 s only while a download is plausibly running (see `nextIconStep`). */
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stop = false;
    const run = async (attempts: number) => {
      try {
        const { state, urls } = await loadIcons(DEMO ? demoIconSource : () => api.icons());
        if (stop) return;
        const step = nextIconStep(state, attempts);
        if (state === 'ready') setIconUrls(urls);
        // 'missing' shows no notice; giving up leaves generic tiles without one either.
        setIconState(step === 'give-up' || state === 'missing' ? undefined : state);
        if (step === 'retry' && !DEMO) await api.retryIcons().catch(() => undefined);
        if (step === 'retry' || step === 'poll')
          timer = setTimeout(() => void run(attempts + 1), 3000);
      } catch {
        if (!stop) setIconState(undefined); // gateway unreachable: generic tiles, no notice
      }
    };
    void run(0);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [iconTick]);

  const retryIcons = () => {
    setIconState('fetching');
    api.retryIcons().then(
      () => setIconTick((t) => t + 1),
      () => setIconState('failed'),
    );
  };

  /** Opens a tool window unless it is open; reads the latest open set, so async flows may call it. */
  const openWindowsRef = useRef(openWindows);
  openWindowsRef.current = openWindows;
  const showWindow = useCallback((id: ToolWindowId) => {
    if (openWindowsRef.current.includes(id)) return;
    const next = toggleWindow(openWindowsRef.current, id);
    openWindowsRef.current = next;
    setOpenWindows(next);
    writePref(TOOL_WINDOWS_KEY, JSON.stringify(next));
  }, []);

  /** A marker click: select the component and show its findings in the Checks window. */
  const showFindingsFor = useCallback(
    (id: string) => {
      showWindow('findings');
      setFocusedFindings(id);
      setSelected({ kind: 'node', id });
      setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
    },
    [showWindow],
  );

  /** An advice marker click: select the component and open the Second opinion window. */
  const showAdviceFor = useCallback(
    (id: string) => {
      showWindow('opinion');
      setSelected({ kind: 'node', id });
      setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
    },
    [showWindow],
  );

  /** Nodes as drawn: resize handles only while nothing else is running; containers know their minimum. */
  const shownNodes = useMemo(
    () =>
      nodes.map((n): Node => {
        const editable: EditableData = {
          resizable: !busy,
          onResized,
          ...(n.type === 'container' && project
            ? {
                minSize: containerMinSize(project, n.id),
                fits: (rect: ResizeRect) => fitsChildren(project, n.id, rect),
              }
            : {}),
        };
        const data = n.data as Partial<ServiceNodeData & ContainerNodeData>;
        const iconUrl = data.node
          ? serviceIcon(data.node, iconUrls)
          : data.container
            ? containerIcon(data.container, iconUrls)
            : undefined;
        const mark = marks.get(n.id);
        const advice = advised.get(n.id);
        return {
          ...n,
          data: {
            ...n.data,
            ...editable,
            ...(iconUrl ? { iconUrl } : {}),
            ...(mark ? { mark, onMark: showFindingsFor } : {}),
            ...(advice ? { advice, onAdvice: showAdviceFor } : {}),
          },
        };
      }),
    [nodes, busy, onResized, project, iconUrls, marks, showFindingsFor, advised, showAdviceFor],
  );

  /** The canvas on screen, less the strip the open tool windows cover. */
  const visibleCanvas = (): Box => {
    const canvas = canvasRef.current;
    const empty = { left: 0, top: 0, right: 0, bottom: 0 };
    if (!canvas) return empty;
    return freeArea(
      canvas.getBoundingClientRect(),
      canvas.querySelector('.tool-windows')?.getBoundingClientRect(),
    );
  };

  /** Selects and highlights what a finding is about; edge findings point at the consuming node. */
  const locate = (f: Finding) =>
    reveal(
      f.nodeIds[0] ??
        f.containerIds[0] ??
        project?.edges.find((e) => e.id === f.edgeIds[0])?.target,
    );

  /** Selects a component and pans to it if it is off screen or under a tool window. */
  const reveal = (id: string | undefined) => {
    if (!id) return;
    setSelected({ kind: 'node', id });
    setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === id })));
    // Pan if it is off screen or under a tool window (the Checks window itself, often).
    const el = canvasRef.current?.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
    const flow = flowRef.current;
    const delta = el && revealDelta(el.getBoundingClientRect(), visibleCanvas());
    if (flow && delta) {
      const vp = flow.getViewport();
      void flow.setViewport({ ...vp, x: vp.x + delta.dx, y: vp.y + delta.dy }, { duration: 300 });
    }
  };

  const exportMenu = useRef<HTMLDetailsElement>(null);
  // The Export menu is a <details>; close it on a click outside it and on Escape, like a menu.
  useEffect(() => {
    const menu = exportMenu.current;
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menu.open && !menu.contains(e.target as globalThis.Node)) menu.open = false;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !menu.open) return;
      menu.open = false;
      menu.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const exportAs = async (format: ImageFormat) => {
    if (exportMenu.current) exportMenu.current.open = false;
    const viewport = document.querySelector<HTMLElement>('.canvas .react-flow__viewport');
    const flow = flowRef.current;
    if (!project || !viewport || !flow) return;
    // Selection highlighting is editing state, not part of the diagram: drop it for the render and
    // put it back afterwards (the demo opens with a node selected).
    const selectedNodes = new Set(
      flow
        .getNodes()
        .filter((n) => n.selected)
        .map((n) => n.id),
    );
    const selectedEdges = new Set(
      flow
        .getEdges()
        .filter((e) => e.selected)
        .map((e) => e.id),
    );
    const detailsFor = selected;
    const hadSelection = selectedNodes.size > 0 || selectedEdges.size > 0;
    if (hadSelection) {
      setNodes((ns) => ns.map((n) => (n.selected ? { ...n, selected: false } : n)));
      setEdges((es) => es.map((e) => (e.selected ? { ...e, selected: false } : e)));
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    }
    try {
      await exportImage(format, viewport, flow.getNodes(), {
        background: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
        fileName: project.name,
      });
    } catch (err) {
      setError(`Could not export the image: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (hadSelection) {
        setNodes((ns) => ns.map((n) => (selectedNodes.has(n.id) ? { ...n, selected: true } : n)));
        setEdges((es) => es.map((e) => (selectedEdges.has(e.id) ? { ...e, selected: true } : e)));
        setSelected(detailsFor);
      }
    }
  };

  return (
    <div className="app">
      <header className="bar">
        <strong>CloudArchitect Lite</strong>
        <span className="muted project-name" title={project?.name}>
          {project?.name}
        </span>
        <ToolToggles
          open={openWindows}
          findings={findings.length}
          advice={openAdvice}
          versions={versions.length}
          onToggle={toggleToolWindow}
        />
        <button
          disabled={
            busy ||
            clarify !== undefined ||
            reviewQuestions !== undefined ||
            Boolean(opinionUnavailable)
          }
          title={opinionUnavailable ?? 'AI advice specific to this app, based on its requirements'}
          aria-busy={reviewing || undefined}
          onClick={() => void askSecondOpinion()}
        >
          {reviewing && <span className="spinner" aria-hidden="true" />}
          Get a second opinion
        </button>
        <span className="spacer" />
        <div className="bar-actions" ref={barActions}>
          <button
            className="icon-btn"
            aria-label="Dark mode"
            title="Dark mode"
            aria-pressed={theme === 'dark'}
            onClick={toggleTheme}
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M13.5 9.5A5.5 5.5 0 0 1 6.5 2.5a5.5 5.5 0 1 0 7 7z" />
            </svg>
          </button>
          <button
            className="icon-btn"
            aria-label="Auto layout"
            title="Auto layout"
            disabled={busy}
            onClick={() => {
              setLayingOut(true);
              void edit((p) => p, { forceLayout: true, fit: true }).finally(() =>
                setLayingOut(false),
              );
            }}
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="1.75" y="2" width="4.5" height="3.5" rx="0.75" />
              <rect x="1.75" y="10.5" width="4.5" height="3.5" rx="0.75" />
              <rect x="9.75" y="6.25" width="4.5" height="3.5" rx="0.75" />
              <path d="M6.25 3.75h1.5v8.5h-1.5M7.75 8h2" />
            </svg>
          </button>
          <div className="seg">
            <button
              className="icon-btn"
              aria-label="Undo"
              title="Undo (⌘Z / Ctrl+Z)"
              aria-keyshortcuts="Meta+Z Control+Z"
              disabled={busy || !canUndo}
              onClick={undoEdit}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M6 3.5 2.5 7 6 10.5" />
                <path d="M2.5 7H10a3.5 3.5 0 0 1 0 7H8" />
              </svg>
            </button>
            <button
              className="icon-btn"
              aria-label="Redo"
              title="Redo (⇧⌘Z / Ctrl+Shift+Z)"
              aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z Control+Y"
              disabled={busy || !canRedo}
              onClick={redoEdit}
            >
              <svg
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10 3.5 13.5 7 10 10.5" />
                <path d="M13.5 7H6a3.5 3.5 0 0 0 0 7h2" />
              </svg>
            </button>
          </div>
          <details className="menu" ref={exportMenu}>
            <summary>Export</summary>
            <div className="menu-items">
              <button
                disabled={!project || !canExport(project)}
                onClick={() => void exportAs('png')}
              >
                PNG image
              </button>
              <button
                disabled={!project || !canExport(project)}
                onClick={() => void exportAs('svg')}
              >
                SVG image
              </button>
              <button
                disabled={!project}
                onClick={() => {
                  if (project)
                    void (
                      exportHistory
                        ? versionStore()
                            .list(project.projectId)
                            .catch(() => [])
                        : Promise.resolve(undefined)
                    ).then((history) => downloadJson(project, history));
                  if (exportMenu.current) exportMenu.current.open = false;
                }}
              >
                JSON project
              </button>
              <label className="menu-check">
                <input
                  type="checkbox"
                  checked={exportHistory}
                  onChange={(e) => {
                    setExportHistory(e.target.checked);
                    writePref(EXPORT_HISTORY_KEY, e.target.checked ? 'on' : 'off');
                  }}
                />
                Include version history
              </label>
              <button
                disabled={!project}
                onClick={() => {
                  if (project)
                    downloadBlob(
                      new Blob([toMermaid(project, awsCatalog)], { type: 'text/plain' }),
                      `${fileBaseName(project.name)}.mmd`,
                    );
                  if (exportMenu.current) exportMenu.current.open = false;
                }}
              >
                Mermaid (.mmd)
              </button>
            </div>
          </details>
          <button
            className="icon-btn"
            aria-label="Import JSON"
            title="Import JSON"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M8 2v8M4.5 6.5 8 10l3.5-3.5" />
              <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" />
            </svg>
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="application/json"
            hidden
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file)
                readJsonFile(file).then(
                  ({ project: p, versions: incoming }) =>
                    exclusive(async () => {
                      const current = projectRef.current;
                      if (!(await confirmReplace(current, replaceUi))) return;
                      const kept = await keepCurrent(versionStore(), current, replaceUi);
                      if (!kept) return;
                      if (kept.saved && current) await refreshVersions(current.projectId);
                      clearHistory();
                      await commit(
                        {
                          ...p,
                          projectId: current?.projectId ?? p.projectId,
                          revision: (current?.revision ?? 0) + 1,
                        },
                        false,
                        { recover: true, fit: true },
                      );
                      const id = current?.projectId ?? p.projectId;
                      if (incoming.length > 0) {
                        await storeImportedVersions(versionStore(), incoming, id).catch(() =>
                          setError(
                            'The project was imported, but its version history could not be saved.',
                          ),
                        );
                        await refreshVersions(id);
                      }
                    }).catch(showError),
                  (err: Error) => setError(err.message),
                );
            }}
          />
          <HelpLink />
          <PanelToggle open={sidePanel} onToggle={toggleSidePanel} />
        </div>
      </header>
      {DEMO && (
        <div className="notice">
          {DEMO_BANNER}{' '}
          <a href={REPO_URL} target="_blank" rel="noreferrer">
            View on GitHub
          </a>
        </div>
      )}
      {setupPending && (
        <div className="notice">
          AI features are not set up yet. Open the setup link printed in the server log (
          <code>docker compose logs gateway</code>) to finish setup; manual editing works meanwhile.
        </div>
      )}
      {iconState === 'fetching' && (
        <div role="status" className="notice">
          Downloading the official AWS icons (first start only)…
        </div>
      )}
      {iconState === 'failed' && !DEMO && (
        <div role="alert" className="notice">
          The official AWS icons could not be downloaded, so diagrams show generic tiles.{' '}
          <button type="button" className="link" onClick={retryIcons}>
            Retry
          </button>
        </div>
      )}
      {storageDown && (
        <div role="alert" className="notice">
          Browser storage is unavailable — close other CloudArchitect tabs and reload. Changes are
          not being saved.
        </div>
      )}
      {error && (
        <div role="alert" className="alert" onClick={() => setError(undefined)}>
          {error}
        </div>
      )}
      <main
        className={sidePanel ? 'main' : 'main no-side'}
        style={{ '--panel-w': `${Math.round(sideWidth)}px` } as React.CSSProperties}
      >
        <section
          ref={canvasRef}
          className={step || reviewing ? 'canvas is-busy' : 'canvas'}
          aria-label="Architecture canvas"
          onDragOver={onCanvasDragOver}
          onDrop={onCanvasDrop}
        >
          {clarify && (
            // Hidden, not removed, while the design is drawn: if a retryable error stops it, the
            // card comes back with the user's answers and edits.
            <div className="overlay" hidden={step !== undefined}>
              <ClarifyCard
                key={clarify.operationId}
                questions={clarify.questions}
                requirements={clarify.requirements}
                assumptions={clarify.assumptions}
                onContinue={(answers, reqs) => continueWith(clarify, answers, reqs)}
                onCancel={cancel}
                disabled={busy}
              />
            </div>
          )}
          {reviewQuestions && !reviewing && (
            <div className="overlay">
              <ClarifyCard
                questions={reviewQuestions}
                requirements={[]}
                assumptions={[]}
                label="Second opinion questions"
                heading="A few questions before the second opinion"
                undecided="Skip"
                editRequirements={false}
                onContinue={(answers) => void answerReview(reviewQuestions, answers)}
                onCancel={() => setReviewQuestions(undefined)}
                disabled={busy}
              />
            </div>
          )}
          {reviewing && startedAt !== undefined && (
            <BusyBanner
              step="reviewing"
              startedAt={startedAt}
              model={bannerModel}
              onCancel={cancelReview}
            />
          )}
          {step && startedAt !== undefined && (
            <BusyBanner
              step={step}
              startedAt={startedAt}
              typicalSeconds={step === 'checking' ? undefined : typicalSeconds}
              model={bannerModel}
              onCancel={cancellable ? cancel : undefined}
            />
          )}
          <ReactFlow
            nodes={shownNodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDragStop={onNodeDragStop}
            deleteKeyCode={DELETE_KEYS}
            onBeforeDelete={onBeforeDelete}
            onConnect={onConnect}
            onReconnect={onReconnect}
            nodesConnectable={!busy}
            edgesReconnectable={!busy}
            onInit={(flow) => (flowRef.current = flow)}
            nodesDraggable={!busy}
            onSelectionChange={onSelectionChange}
            fitView
            fitViewOptions={FIT}
            minZoom={0.2}
            forceColorMode={theme}
          >
            <Background />
            <MiniMap pannable zoomable />
            <Controls />
            <MarkScale />
          </ReactFlow>
          {openWindows.length > 0 && (
            <div className="tool-windows">
              {openWindows.map((id) => {
                const body =
                  id === 'add' ? (
                    project ? (
                      <AddPanel
                        disabled={busy}
                        atLimit={atNodeLimit(project)}
                        iconUrls={iconUrls}
                        onAdd={(item) => addItem(item)}
                      />
                    ) : (
                      <p className="muted">Generate or import a design first.</p>
                    )
                  ) : id === 'findings' ? (
                    <>
                      <p className="muted small">{CHECKS_INTRO}</p>
                      {findings.length === 0 && <p className="muted">All checks pass.</p>}
                      <ul className="findings">
                        {findings.map((f) => (
                          <li
                            key={f.id}
                            className={`sev-${f.severity}${
                              focusedFindings && findingTargets(f).includes(focusedFindings)
                                ? ' is-focus'
                                : ''
                            }`}
                          >
                            <button className="link" onClick={() => locate(f)}>
                              <span className="badge">{f.severity}</span> {f.ruleId}
                            </button>
                            <div>{f.explanation}</div>
                            {f.remediation && <div className="muted">{f.remediation}</div>}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : id === 'opinion' ? (
                    project ? (
                      <SecondOpinionPanel
                        project={project}
                        checks={findings.length}
                        busy={busy || reviewQuestions !== undefined}
                        running={reviewing}
                        unavailable={opinionUnavailable}
                        note={demoNote}
                        onAsk={() => void askSecondOpinion()}
                        onStatus={setStatus}
                        onSelect={(ids) => reveal(ids[0])}
                      />
                    ) : (
                      <p className="muted">Generate or import a design first.</p>
                    )
                  ) : id === 'versions' ? (
                    <VersionsPanel versions={versions} onRestore={restore} disabled={busy} />
                  ) : (
                    <AiModelPanel state={modelState} />
                  );
                return (
                  <ToolWindow
                    key={id}
                    title={WINDOW_TITLES[id]}
                    onClose={() => toggleToolWindow(id)}
                    width={windowWidth(windowWidths, id, winWidth)}
                    maxWidth={maxWindowWidth(winWidth)}
                    onWidth={(w) => chooseWindowWidth(id, w)}
                    onWidthDone={saveWindowWidths}
                    onWidthReset={() => resetWindowWidth(id)}
                  >
                    {body}
                  </ToolWindow>
                );
              })}
            </div>
          )}
        </section>
        {sidePanel && (
          <aside className="side">
            <div
              className="resize-handle"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize panel"
              aria-valuenow={Math.round(sideWidth)}
              aria-valuemin={PANEL_MIN}
              aria-valuemax={maxPanelWidth(winWidth)}
              tabIndex={0}
              onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  chooseWidth(clampPanelWidth(window.innerWidth - e.clientX, window.innerWidth));
              }}
              onPointerUp={persistWidth}
              onPointerCancel={persistWidth}
              onKeyDown={(e) => {
                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                e.preventDefault();
                const delta = e.key === 'ArrowLeft' ? PANEL_STEP : -PANEL_STEP;
                chooseWidth(clampPanelWidth(sideWidth + delta, window.innerWidth));
              }}
              onKeyUp={persistWidth}
            />
            <div className="side-scroll">
              <GeneratePanel
                hasDiagram={Boolean(project?.nodes.length)}
                busy={busy}
                generating={step !== undefined}
                onGenerate={generate}
              />
              {project && selected && (
                <Details
                  project={project}
                  selection={selected}
                  disabled={busy}
                  findings={findings}
                  showAdvice
                  onEdit={(ops) => {
                    const removing = ops.some((o) => o.op === 'removeContainer');
                    void edit(ops, removing ? { toast: 'Container deleted' } : {});
                    if (ops.some((o) => o.op.startsWith('remove'))) setSelected(undefined);
                  }}
                />
              )}
              <p className="muted small">
                Generated designs require professional review before production use.{' '}
                {iconState === 'ready'
                  ? 'Official AWS icons are shown unmodified; generic tiles mark anything without one.'
                  : 'Icons shown are generic placeholders until the official icons are downloaded.'}
              </p>
            </div>
          </aside>
        )}
      </main>
      {toast && (
        <div className="toast" role="status">
          <span>{toast.text}</span>
          {toast.undo && (
            <>
              {' · '}
              <button className="link" disabled={busy} onClick={undoEdit}>
                Undo
              </button>
            </>
          )}
          {toast.restore && (
            <>
              {' · '}
              <button
                className="link"
                disabled={busy}
                onClick={() => toast.restore && restore(toast.restore)}
              >
                Restore previous
              </button>
            </>
          )}
          <button className="link muted" aria-label="Dismiss" onClick={() => setToast(undefined)}>
            ×
          </button>
        </div>
      )}
      <dialog
        ref={dialogRef}
        className="confirm"
        onCancel={(e) => {
          e.preventDefault();
          dialog?.resolve('cancel');
        }}
      >
        {dialog && (
          <>
            <p>{dialog.message}</p>
            <div className="row">
              <span className="spacer" />
              {dialog.actions.map((a) => (
                <button
                  key={a.value}
                  className={a.primary ? 'primary' : undefined}
                  onClick={() => dialog.resolve(a.value)}
                >
                  {a.label}
                </button>
              ))}
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
