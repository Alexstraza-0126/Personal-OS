/* oxlint-disable jsx-a11y/label-has-associated-control, jsx-a11y/no-autofocus -- Form labels wrap custom input components; modal autofocus is intentional. */
'use client';

import { backupImpact } from './backup-impact';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type SubmitEvent } from 'react';
import { compareMaterialNames, matchesMaterialName, sortMaterials, visibleMaterials, type MaterialSort } from '@/modules/knowledge';
import { holidayPeriods, holidaySource } from '@/lib/china-holidays';
import { flushSync } from 'react-dom';
import { FocusWheel } from './focus-wheel';
import { resolveSearchShortcutAction } from './shortcut-guard';
import { registeredPlanningFacts } from '@/application/module-registry';
import { sendAssistantTurn, type TurnPorts } from '@/modules/assistant';
import { ButlerPanel, useButler, handleComposerKey, ChatLog, KnowledgeControls, KnowledgeQuestion, AnswerSources, type KnowledgeSession } from '@/modules/assistant/renderer';
import { createAgentModel } from '@/shared/ai-provider/agent-model';
import { AiEmptyState } from '@/components/ai/AiEmptyState';
import { ChatMessageTime } from '@/components/ai/ChatMessageTime';
import { scopeButlerMessage, timestampChatMessage, type ChatMessage } from '@/lib/chat-message';
import { DevRestartControl } from '@/components/dev/DevRestartControl';
import { useDeveloperRestart } from '@/desktop/dev-restart/use-developer-restart';
import type { DevRestartApi } from '@/desktop/dev-restart/types';
import type { DevDiagnosticsApi } from '@/desktop/dev-diagnostics/types';
import { MemorySettings } from '@/modules/preferences/renderer';
import { ThemeSettings } from '@/components/settings/ThemeSettings';
import { ManagedLibrary } from '@/modules/knowledge/renderer';
import type { CourseMaterial, MaterialCollection } from '@/modules/knowledge';
import { KnowledgeSettings, standaloneEntries } from '@/application/composition/renderer';
import type { KnowledgeDesktopApi } from '@/modules/knowledge';
import { HomeworkDeadlinesCard, TASK_FILTER_KEY, readTaskBoardFilter, type TaskBoardFilter } from '@/modules/tasks/renderer';
import { CalendarWeek, TaskBoard } from '@/application/composition/renderer';
import type { AssignmentTaskApi, AssignmentTaskActions, AssignmentTaskRequest } from '@/modules/knowledge';
import type { StudyTask, TaskDraft } from '@/desktop/task-domain.mjs';
import { normalizeTaskDraft } from '@/desktop/task-domain.mjs';
import type { MemoryDesktopApi } from '@/lib/memory/memory-client';
import { SuggestionCenter } from '@/modules/suggestions/renderer';
import { SuggestionPreview } from '@/modules/suggestions/renderer';
import { weekIcs, CalendarAgenda, CalendarList, CourseMetadataEditor, CourseScheduleImport, EventEditor } from '@/modules/calendar/renderer';
import type { CourseImportApi, ImportPreview, ImportRequest } from '@/lib/course-import/types';
import { courseWeekOnDate, SEMESTER_START } from '@/desktop/calendar-domain.mjs';
import type { CourseMetadataPreview, CourseMetadataRules, CourseMetadataResult } from '@/desktop/course-metadata.mjs';
import type { ProactiveDesktopApi, ProactivePlanningDraft } from '@/lib/agent/proactive/experience/experience-types';
import { useCharacter } from '@/application/composition/use-character';
import { AgendaOutcomeUnknown, commitAgenda, type AgendaOperation, type AgendaPort } from '@/application/composition/agenda';
import { CharacterPane } from '@/application/composition/renderer';
import { CharacterAvatar, CharacterDisplayOptions, useCharacterDisplay } from '@/modules/character/display';
import { PlanProposalCards } from '@/modules/assistant/renderer';
import { proposalFeedback } from './proposal-presentation';
import { cleanAssistantText } from '@/lib/ai-conversation';
import { readResponseDetail } from '@/lib/conversation-policy';
import { conversationAutosavePatch } from '@/lib/conversation-persistence';
import { taskDuplicates, deadlineLabel, readTaskDeadlineRevision, type TaskCapture } from '@/lib/agent/service/task-capture';
import { TaskCaptureCard } from '@/components/tasks/TaskCaptureCard';
import { TaskActionChoice, type PendingTaskAction } from '@/components/tasks/TaskActionChoice';
import { invalidatePlanningDraft, reflectPlanningDraft } from '@/lib/agent/service/planning-dialogue';
import type { PlanningServiceResult } from '@/lib/agent/service/types';
import { runPlanningAgent, createDesktopContextReader, type AgentProposalBasis, type AgentMemoryContextReader, type PlanningDialogue } from '@/lib/agent';
import { queryCalendar } from '@/modules/calendar';
import { assertCoursesUnchanged, interval, eventOnDate, dailySegments, holidayForCourse, planChanges } from '@/modules/calendar/domain.mjs';
import { prepareTraining } from '@/modules/fitness';
import { DailyHealthCard } from '@/modules/fitness/renderer';
import { HealthPanel, NutritionDialog } from '@/application/composition/renderer';
import { useNutritionDialog } from '@/modules/nutrition/renderer';
import { defaultNutritionGoals, type NutritionGoals, type MealRecord } from '@/modules/nutrition';
import { ImportantDatesSlot, MilestoneManager, PickerManager, importantDatesNavigation, pickerNavigation } from '@/application/composition/renderer';
import { readLegacyImportantDates } from '@/application/composition/legacy-important-dates';
import { changeTaskCompletion, homeworkDeadlines, isHomeworkTask, saveTask, unlinkRemovedSchedule } from '@/modules/tasks';
import { courseReviewDraft, replaceCourseReview, customStart, customTime, courseMaterialKey, timeMinutes, formatMinutes, dayNames, getCourseCatalog, prepareEvent, selectCoursesForWeek, type CalendarEvent as CustomEvent, type CalendarTone as Tone, type Course, type EventDraft, type CourseReview as PostClassReview } from '@/modules/calendar';
import {
  createLocalToolsPort, makeToolRequest, normalizePicker, requireToolResult, usePickerSession, useToolsModel,
  type CountdownItem, type ImportantDate as Milestone, type PickerList, type ToolsPort, type ToolsRequest, type ToolsResult, type ToolsSnapshot,
} from '@/modules/personal-tools';
import { browserToolsPort } from '@/application/composition/personal-tools-session';
import { saveWorkoutRecord, deleteWorkoutRecord, nutritionTrainingContext } from '@/modules/fitness';
import { DailyReviewPanel, useFocusTimer, FocusTimerDialog } from '@/modules/focus-review/renderer';
import type { HolidayAnnotation, PlanAction, PlanProposalRecord, ProposalOverlapPreview, ProposalOverlapConfirmation, DailyReviewRecord, DailyReviewFacts, TaskRecord, CalendarBlockRecord, ActivitySessionRecord } from '@/lib/personal-os-model';
import { validateBackupEntities } from '@/lib/backup-validation';
import { persistSnapshot } from '@/lib/persistence';
import aiDefaults from '@/desktop/ai-defaults.json';
import { requestAiJson } from '@/lib/ai-json';
import { dailyHealth, defaultHealth, migrateLegacyWorkoutEvents, normalizeHealth, reconcileWorkouts, type HealthData, type BodyProfile, type WorkoutSession } from '@/modules/fitness';
import { type AiJsonRequest } from '@/modules/fitness';
import { dateForWeekDay, positionForDate, semester, shanghaiClock, expandCourses } from '@/lib/ai-schedule';
import { slotRange, endMinutes, remainingSeconds } from '@/modules/calendar';
import { parseQuickEvent, mergeQuickEvent } from '@/modules/calendar';
import {
  Archive,
  CalendarDays,
  CalendarClock,
  Calculator,
  Check,
  ClipboardCheck,
  ChevronLeft,
  ChevronRight,
  CircleUserRound,
  Clock3,
  Dices,
  Download,
  Dumbbell,
  Flame,
  ExternalLink,
  FileText,
  FolderOpen,
  FolderPlus,
  Layers3,
  ListTodo,
  LoaderCircle,
  MapPin,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Settings,
  Sparkles,
  Target,
  TimerReset,
  Upload,
  Utensils,
  Trash2,
  WandSparkles,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';

type ViewMode = `module/${string}` | 'week' | 'day' | 'agenda' | 'list' | 'materials' | 'ai' | 'health' | 'review';
type ModalKind = 'add' | 'ai' | 'picker' | 'config' | 'context' | 'course' | 'course-metadata' | 'course-import' | 'custom' | 'search' | 'tasks' | 'todos' | 'quick-course' | 'new-subfolder' | 'data' | 'milestones' | 'meals' | 'batch-schedule' | 'post-class' | 'pomodoro' | 'fitness' | 'holidays' | 'suggestions' | null;
type WorkoutPlan = WorkoutSession;

type ChatMessageSetter = (update: (messages: ChatMessage[]) => ChatMessage[]) => void;

function appendChatMessage(setMessages: ChatMessageSetter, message: ChatMessage) {
  const stamped = timestampChatMessage(message);
  setMessages((messages) => [...messages, stamped]);
}

type AiConfig = { endpoint: string; apiKey: string; model: string; hasApiKey?: boolean };
type AiScheduleAction = PlanAction;
type QishiBackup = { schema: 'qishi.schedule'; version: 1; exportedAt: string; events: CustomEvent[]; courses: Course[]; milestones: Milestone[]; picker: PickerList[]; meals: MealRecord[]; nutritionGoals: NutritionGoals; materialCollections: MaterialCollection[]; reviews: PostClassReview[]; tasks: StudyTask[]; workouts: WorkoutPlan[]; health?: HealthData; bodyProfile?: BodyProfile };

declare global {
  interface Window {
    qishiDesktop?: {
      courseImport?: CourseImportApi;
      devRestart?: DevRestartApi;
      devDiagnostics?: DevDiagnosticsApi;
      knowledge?: KnowledgeDesktopApi;
      assignmentTasks?: AssignmentTaskApi;
      agenda?: AgendaPort;
      memory?: MemoryDesktopApi;
      proactive?: ProactiveDesktopApi;
      getPlanningMemoryContext?: AgentMemoryContextReader;
      importDroppedMaterials: (courseId: string, files: File[], folder?: string) => Promise<{ ok: boolean; materials: CourseMaterial[]; errors: string[] }>;
      createMaterialSubfolder: (id: string, parent: string, name: string) => Promise<{ ok: boolean }>;
      moveMaterial: (storedPath: string, folder: string) => Promise<{ ok: boolean }>;
      focusInput: () => Promise<void>;
      getMaterialsRoot: () => Promise<string>;
      chooseMaterialsRoot: () => Promise<{ canceled?: boolean; path?: string; materials?: CourseMaterial[] }>;
      personalTools?: ToolsPort & { importBackup: (request: ToolsRequest, patch: Record<string, unknown>) => Promise<{ result: ToolsResult; wellness?: Record<string,string>; calendarRevision: number }> };
      saveWeekCalendar?: (startDate: string, content: string) => Promise<boolean>;
      getPlanningCalendar?: () => Promise<{ calendarRevision?: number; courses?: Course[]; events?: CustomEvent[]; annotations?: HolidayAnnotation[] }>;
      assistantVersion?: number;
      wellnessVersion?: number;
      loadState: () => Promise<{ baseChat?: string; baseWellness?: Record<string, string>; profileGeneration?: string; calendarRevision?: number; annotations?: HolidayAnnotation[]; events?: CustomEvent[]; picker?: PickerList[] | string[]; courses?: Course[]; materials?: CourseMaterial[]; materialCollections?: MaterialCollection[]; milestones?: Milestone[]; meals?: MealRecord[]; nutritionGoals?: NutritionGoals; reviews?: PostClassReview[]; tasks?: StudyTask[]; workouts?: WorkoutPlan[]; health?: HealthData; bodyProfile?: BodyProfile; aiConfig?: AiConfig; chatHistory?: ChatMessage[] }>;
      saveState: (patch: { profileGeneration?: string; expectedCalendarRevision?: number; events?: CustomEvent[]; picker?: PickerList[]; courses?: Course[]; materials?: CourseMaterial[]; materialCollections?: MaterialCollection[]; milestones?: Milestone[]; meals?: MealRecord[]; nutritionGoals?: NutritionGoals; reviews?: PostClassReview[]; tasks?: StudyTask[]; workouts?: WorkoutPlan[]; health?: HealthData; bodyProfile?: BodyProfile; chatHistory?: ChatMessage[] }) => Promise<{ ok: boolean; calendarRevision: number }>;
      getPersonalModels: () => Promise<{ revision: number; annotations: HolidayAnnotation[]; tasks: TaskRecord[]; calendarBlocks: CalendarBlockRecord[]; activitySessions: ActivitySessionRecord[] }>;
      previewCourseMetadata: (rules: CourseMetadataRules) => Promise<CourseMetadataResult<CourseMetadataPreview>>;
      updateCourseMetadata: (request: CourseMetadataPreview) => Promise<CourseMetadataResult<{ courses: Course[]; calendarRevision: number }>>;
      createPlanProposal: (actions: AiScheduleAction[], taskId?: string | null, expectedRevision?: number, basis?: AgentProposalBasis, newTask?:TaskDraft|null) => Promise<PlanProposalRecord>;
      listPlanProposals: () => Promise<Array<PlanProposalRecord & { memoryReplanRequired?: boolean }>>;
      updatePlanProposal: (id: string, actions: AiScheduleAction[]) => Promise<PlanProposalRecord>;
      rejectPlanProposal: (id: string) => Promise<{ ok: boolean }>;
      previewPlanProposal: (id: string, indices?: number[]) => Promise<ProposalOverlapPreview>;
      applyPlanProposal: (id: string, indices?: number[], basis?: AgentProposalBasis, overlapConfirmation?: ProposalOverlapConfirmation) => Promise<{ workouts?: WorkoutPlan[]; workoutVersion?: string; changes: CustomEvent[]; events: CustomEvent[]; tasks:StudyTask[]; annotations: HolidayAnnotation[]; remainingActions: PlanAction[]; revision: number }>;
      recordActivity: (command: { type: 'start' | 'pause' | 'resume' | 'finish' | 'cancel'; id?: string; sessionId?: string; taskId?: string; blockId?: string; source?: string }) => Promise<{ id: string; status: string; activeSeconds?: number }>;
      previewDailyReview: (date: string) => Promise<DailyReviewFacts & { hasFocusRecord?: boolean }>;
      captureDailyPlan: (date: string) => Promise<{ date: string; capturedAt: string }>;
      generateDailyReview: (date: string, narrative?: string, expectedFacts?: DailyReviewFacts) => Promise<DailyReviewRecord>;
      listDailyReviews: () => Promise<DailyReviewRecord[]>;
      backupPersonalOs: () => Promise<{ ok: boolean; canceled?: boolean; path?: string }>;
      saveAiConfig: (config: AiConfig) => Promise<AiConfig>;
      clearAiConfig: () => Promise<{ ok: boolean }>;
      cancelAiChat?: (id: string) => Promise<void>;
      aiChat: import('@/shared/ai-provider/agent-model').AiChat;
      testAi: (config: AiConfig) => Promise<{ ok: boolean; model?: string; message?: string; error?: string }>;
      getStartup: () => Promise<{ enabled: boolean; error?: string }>;
      setStartup: (enabled: boolean) => Promise<{ enabled: boolean; error?: string }>;
      exportData: (data: QishiBackup) => Promise<{ ok: boolean; path?: string; canceled?: boolean }>;
      importData: () => Promise<{ ok: boolean; data?: unknown; canceled?: boolean }>;
      backupData: (data: QishiBackup) => Promise<{ ok: boolean; path?: string; canceled?: boolean }>;
      addCourseMaterials: (courseId: string, folder?: string) => Promise<{ ok: boolean; materials?: CourseMaterial[]; canceled?: boolean }>;
      openCourseMaterial: (storedPath: string) => Promise<{ ok: boolean; error?: string }>;
      removeCourseMaterial: (storedPath: string) => Promise<{ ok: boolean }>;
      managedMaterialsVersion?: number;
      syncMaterials: (collections: MaterialCollection[], expectedCollections?: MaterialCollection[]) => Promise<{ materials: CourseMaterial[]; collections: MaterialCollection[]; folders?: { courseId: string; path: string }[] }>;
      openMaterialFolder: (id: string) => Promise<{ ok: boolean }>;
      removeMaterialFolder: (id: string) => Promise<{ ok: boolean }>;
      notify: (title: string, body: string) => Promise<{ ok: boolean }>;
    };
  }
}



const weeksBetween = (start: number, end: number, excluded: number[] = []) =>
  Array.from({ length: end - start + 1 }, (_, index) => start + index).filter((week) => !excluded.includes(week));

const createRecordId = (prefix: string) => `${prefix}-${globalThis.crypto?.randomUUID?.() || Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, '0')).join('')}`;

const defaultCourses: Course[] = [];

const deepSeekDefault: AiConfig = { endpoint: aiDefaults.endpoint, apiKey: '', model: aiDefaults.model };
const initialChatWelcome = '你好。告诉我你想怎么安排，我会整理成可编辑的草案；缺少的信息会简短问你。';
const localAiDefault: AiConfig = { endpoint: '', apiKey: '', model: aiDefaults.model };

const savedStudyContext: { title: string; detail: string; tag: string }[] = [];


function parseBackup(raw: unknown, fields: Set<string>): QishiBackup {
  const value = typeof raw === 'string'
    ? JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''))
    : raw;
  if (!value || typeof value !== 'object' || (value as { schema?: unknown }).schema !== 'qishi.schedule') throw new Error('不是有效的 persona 日程数据');
  validateBackupEntities(value);
  for (const name of Object.keys(value)) fields.add(name);
  const data = value as Partial<QishiBackup>;
  if (!Array.isArray(data.events) || !Array.isArray(data.courses) || !Array.isArray(data.milestones) || !Array.isArray(data.picker)) throw new Error('数据缺少必要字段');
  if (JSON.stringify(value).length > 2_000_000) throw new Error('数据文件过大');
  const picker = normalizePicker(data.picker);
  return { schema: 'qishi.schedule', version: 1, exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : new Date().toISOString(), events: data.events.slice(0, 2000), courses: data.courses.slice(0, 500), milestones: data.milestones.slice(0, 500), picker: picker.slice(0, 200), meals: Array.isArray(data.meals) ? data.meals.slice(0, 2000) : [], nutritionGoals: data.nutritionGoals && typeof data.nutritionGoals === 'object' ? data.nutritionGoals : defaultNutritionGoals, materialCollections: Array.isArray(data.materialCollections) ? data.materialCollections.slice(0, 500) : [], reviews: Array.isArray(data.reviews) ? data.reviews.slice(0, 2000) : [], tasks: Array.isArray(data.tasks) ? data.tasks.slice(0, 2000) : [], workouts: Array.isArray(data.workouts) ? data.workouts.slice(0, 1000) : [], health: data.health ? normalizeHealth(data.health) : undefined, bodyProfile: data.bodyProfile };
}

const initialSemesterPosition = positionForDate(shanghaiClock().date);

function migrateMaterialCollections(materials: CourseMaterial[], courses: Course[]): MaterialCollection[] {
  return [...new Set(materials.map((material) => material.courseId))].map((id) => {
    const course = courses.find((item) => courseMaterialKey(item) === id);
    return { id, name: course?.name || '已迁移资料', note: course ? `${course.teacher} · 原课程资料` : '从旧版资料库迁移', tone: course?.tone || 'cyan' };
  });
}

function isRestEvent(item: CustomEvent) { return item.isRest ?? /^(休息|小憩|午休|放松)$/.test(item.title.trim()); }

export default function Home() {
  const [hydrated, setHydrated] = useState(false);
  const [view, setView] = useState<ViewMode>('day');
  const standalonePage = standaloneEntries.flatMap(entry => entry.pages).find(page => page.route === view);
  const [characterCollapsed, setCharacterCollapsed] = useState(false);
  const conversationPane = useRef<HTMLDivElement>(null);
  const readingAnchor = useRef<{ node: Element; offset: number } | null>(null);
  function toggleCharacterPane() {
    const log = conversationPane.current?.querySelector('.chat-log');
    if (log && log.scrollHeight - log.scrollTop - log.clientHeight > 48) {
      const top = log.getBoundingClientRect().top;
      const node = Array.from(log.children).find(item => item.getBoundingClientRect().bottom > top);
      if (node) readingAnchor.current = { node, offset: node.getBoundingClientRect().top - top };
    }
    setCharacterCollapsed(value => !value);
  }
  useLayoutEffect(() => {
    const anchor = readingAnchor.current;
    readingAnchor.current = null;
    const log = conversationPane.current?.querySelector('.chat-log');
    if (log && anchor && log.contains(anchor.node)) {
      log.scrollTop += anchor.node.getBoundingClientRect().top - log.getBoundingClientRect().top - anchor.offset;
    }
  }, [characterCollapsed]);
  const { source: characterSource, reaction: characterReaction } = useCharacter(hydrated, view === 'ai');
  const characterDisplay = useCharacterDisplay();
  const materialImportLock = useRef(false);
  const [batchActions, setBatchActions] = useState<AiScheduleAction[]>([]);
  const [annotations, setAnnotations] = useState<HolidayAnnotation[]>([]);
  const [proposalError, setProposalError] = useState('');
  const [proposalOverlaps, setProposalOverlaps] = useState<ProposalOverlapPreview | null>(null);
  const dataEpoch = useRef(0);
  const [courseDate, setCourseDate] = useState('');
  const [pendingProposalId, setPendingProposalId] = useState<string | null>(null);
  const [proposalTaskDraft,setProposalTaskDraft]=useState<TaskDraft|null>(null);
  const pendingProposalBasis = useRef<AgentProposalBasis | undefined>(undefined);
  const draftQueue = useRef<Promise<unknown>>(Promise.resolve());
  const proposalLock = useRef(false);
  const [proposalBusy, setProposalBusy] = useState(false);
  const [eventLibrary, setEventLibrary] = useState(() => localStorage.getItem('qishi-last-library') || '');
  const [taskDraftDirty,setTaskDraftDirty]=useState(false);
  const [taskBoardFilter,setTaskBoardFilter]=useState<TaskBoardFilter>('unfinished');
  const calendarPage = useRef<NonNullable<TurnPorts['calendarPage']>['current']>(undefined);
  const planningDialogue = useRef<PlanningDialogue | null>(null);
  const capturedTaskId = useRef<string | null>(null);
  const taskReferenceUnclear = useRef(false);
  const [taskCapture, setTaskCapture] = useState<TaskCapture | null>(null);
  const [taskCaptureError, setTaskCaptureError] = useState('');
  const taskCaptureLock = useRef(false);
  const [pendingTaskAction, setPendingTaskAction] = useState<PendingTaskAction | null>(null);
  const [taskActionError, setTaskActionError] = useState('');
  const planningContextStart = useRef(0);
  const [planningCanContinue, setPlanningCanContinue] = useState(false);
  const changeTaskBoardFilter = (filter: TaskBoardFilter) => {
    setTaskBoardFilter(filter);
    try { localStorage.setItem(TASK_FILTER_KEY, filter); } catch { /* A display preference must not block task operations. */ }
  };
  const [weekNumber, setWeekNumber] = useState(initialSemesterPosition.week);
  const [selectedDay, setSelectedDay] = useState(initialSemesterPosition.day);
  const [modal, setModal] = useState<ModalKind>(null);
  const [closingModal, setClosingModal] = useState<ModalKind>(null);
  const shownModal = modal || closingModal;
  useEffect(() => {
    if (modal) { const timer = setTimeout(() => setClosingModal(modal), 0); return () => clearTimeout(timer); }
    const timer = setTimeout(() => setClosingModal(null), 300);
    return () => clearTimeout(timer);
  }, [modal]);
  const [materialsPath, setMaterialsPath] = useState('');
  const [movingMaterials, setMovingMaterials] = useState(false);
  useEffect(() => { if (window.qishiDesktop) void window.qishiDesktop.getMaterialsRoot().then(setMaterialsPath).catch(() => {}); }, []);
  const changeMaterialsPath = async () => {
    if (!window.qishiDesktop) { showNotice('请在本地桌面应用中选择存储目录'); return; }
    if (materialImportLock.current) { showNotice('资料库正在处理，请稍候再试'); return; }
    materialImportLock.current = true;
    setMovingMaterials(true);
    try {
      const result = await window.qishiDesktop.chooseMaterialsRoot();
      if (result.path) { setMaterialsPath(result.path); if (result.materials) setCourseMaterials(result.materials); showNotice('存储目录已更新，原目录资料仍保留'); }
    } catch (error) { showNotice(error instanceof Error ? error.message : '更换目录失败，原资料未删除'); }
    finally { materialImportLock.current = false; setMovingMaterials(false); }
  };
  const [bodyProfile, setBodyProfile] = useState(() => {
    const fallback = { age: '', height: '', weight: '', sex: 'male', activity: '1.2', goal: 'maintain', eligible: false };
    try { return { ...fallback, ...JSON.parse(localStorage.getItem('qishi-body-profile') || '{}') } as typeof fallback; } catch { return fallback; }
  });
  const [selectedCourse, setSelectedCourse] = useState<Course | null>(null);
  const [selectedCustom, setSelectedCustom] = useState<CustomEvent | null>(null);
  const [customEvents, setCustomEvents] = useState<CustomEvent[]>([]);
  const [courseEntries, setCourseEntries] = useState<Course[]>([]);
  const [courseImportBusy, setCourseImportBusy] = useState(false);
  const courseImportLock = useRef(false);
  const [courseMetadataInitialName, setCourseMetadataInitialName] = useState('');
  const [courseMetadataBusy, setCourseMetadataBusy] = useState(false);
  const courseMetadataLock = useRef(false);
  const [courseMaterials, setCourseMaterials] = useState<CourseMaterial[]>([]);
  const [materialCollections, setMaterialCollections] = useState<MaterialCollection[]>([]);
  const materialBasis = useRef<MaterialCollection[]>([]);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [toolsPort, setToolsPort] = useState<ToolsPort | null>(null);
  const tools = useToolsModel(toolsPort);
  const { milestones, picker: pickerLists } = tools.values;
  const pickerSession = usePickerSession(tools);
  const drawFromOptions = pickerSession.drawFromOptions;
  const [toolsDirty, setToolsDirty] = useState(false);
  const [milestoneSelection, setMilestoneSelection] = useState<string>();
  const savedChat = useRef<{ basis?: string; content?: string }>({});
  const healthBasis = useRef<Record<string, string>>({});
  const profileGeneration = useRef<string | undefined>(undefined);
  const unresolvedAgenda = useRef<AgendaOutcomeUnknown | null>(null);
  const backupToolsBasis = useRef<ToolsSnapshot | null>(null);
  const [meals, setMeals] = useState<MealRecord[]>([]);
  const [reviews, setReviews] = useState<PostClassReview[]>([]);
  const [studyTasks, setStudyTasks] = useState<StudyTask[]>([]);
  const [focusedTaskId,setFocusedTaskId]=useState<string|null>(null);
  const [workouts, setWorkouts] = useState<WorkoutPlan[]>([]);
  const [healthData, setHealthData] = useState<HealthData>(() => structuredClone(defaultHealth));
  const [healthWorkoutId, setHealthWorkoutId] = useState<string | undefined>();
  const [pendingReviewCourse, setPendingReviewCourse] = useState<Course | null>(null);
  const [reviewForm, setReviewForm] = useState({ date: '', summary: '', tasks: '' });
  const [aiSchedulingTaskId, setAiSchedulingTaskId] = useState<string | null>(null);
  const [nutritionGoals, setNutritionGoals] = useState<NutritionGoals>(defaultNutritionGoals);
  const [importText, setImportText] = useState('');
  const [backupFields, setBackupFields] = useState(new Set<string>());
  const [pendingImport, setPendingImport] = useState<QishiBackup | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const backupImportLock = useRef(false);
  const [choosingBackup, setChoosingBackup] = useState(false);
  const canLeaveDialog = () => {
    if (modal === 'data' && (choosingBackup || importBusy)) return false;
    if (modal === 'course-metadata' && courseMetadataLock.current) return false;
    if (modal === 'course-import' && courseImportLock.current) return false;
    if (modal !== 'todos' || !taskDraftDirty) return true;
    if (!window.confirm('任务尚未保存。确定放弃修改并离开？取消可继续编辑。')) return false;
    setTaskDraftDirty(false);
    return true;
  };
  const openTodayAgenda = () => {
    if (canLeaveDialog()) setModal('tasks');
  };
  const [openAtLogin, setOpenAtLogin] = useState(false);
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [isDesktop, setIsDesktop] = useState(false);
  const [eventForm, setEventForm] = useState<EventDraft>({ title: '', note: '', date: dateForWeekDay(initialSemesterPosition.week, initialSemesterPosition.day), startTime: '09:00', endTime: '10:00' });
  const [quickText, setQuickText] = useState('');
  const [quickHint, setQuickHint] = useState('');
  const [chatInput, setChatInput] = useState(() => localStorage.getItem('qishi-chat-draft') || '');
  const providerRequest = useRef<AbortController | null>(null);
  const [canCancelProvider, setCanCancelProvider] = useState(false);
  useEffect(() => () => providerRequest.current?.abort(), []);
  const [chatBusy, setChatBusy] = useState(false);
  const [knowledgeSession, setKnowledgeSession] = useState<KnowledgeSession | null>(null);
  const [knowledgeProgress, setKnowledgeProgress] = useState('');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    { role: 'assistant', text: initialChatWelcome },
  ]);
  const latestChatMessages = useRef(chatMessages);
  useLayoutEffect(() => { latestChatMessages.current = chatMessages; }, [chatMessages]);
  // A saved copy of the default welcome is still a placeholder, not a conversation.
  const isInitialChat = chatMessages.length === 0 || (
    chatMessages.length === 1 && chatMessages[0].role === 'assistant' && chatMessages[0].text === initialChatWelcome
  );
  const [aiConfig, setAiConfig] = useState<AiConfig>(deepSeekDefault);
  const [configForm, setConfigForm] = useState<AiConfig>(deepSeekDefault);
  const [settingsSection, setSettingsSection] = useState<'connection' | 'memory' | 'proactive' | 'knowledge' | 'appearance'>('connection');
  const [libraryMode, setLibraryMode] = useState<'local' | 'indexed'>('indexed');
  const [searchQuery, setSearchQuery] = useState('');
  const [materialSearch, setMaterialSearch] = useState('');
  const [materialFolder, setMaterialFolder] = useState('');
  const [materialFolders, setMaterialFolders] = useState<{ courseId: string; path: string }[]>([]);
  const [subfolderName, setSubfolderName] = useState('');
  const [materialDragOver, setMaterialDragOver] = useState(false);
  const [materialImportBusy, setMaterialImportBusy] = useState(false);
  const [materialImportResult, setMaterialImportResult] = useState('');
  const lastMaterialSync = useRef(0);
  useEffect(() => {
    const preventFileNavigation = (event: DragEvent) => { if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); };
    window.addEventListener('dragover', preventFileNavigation);
    window.addEventListener('drop', preventFileNavigation);
    return () => { window.removeEventListener('dragover', preventFileNavigation); window.removeEventListener('drop', preventFileNavigation); };
  }, []);
  const [materialSort, setMaterialSort] = useState<MaterialSort>(() => {
    const saved = localStorage.getItem('qishi-material-sort');
    return saved === 'newest' || saved === 'oldest' || saved === 'size' ? saved : 'name';
  });
  const [materialGrouped, setMaterialGrouped] = useState(() => localStorage.getItem('qishi-material-grouped') !== 'false');
  useEffect(() => { localStorage.setItem('qishi-material-sort', materialSort); localStorage.setItem('qishi-material-grouped', String(materialGrouped)); }, [materialSort, materialGrouped]);
  const [activeMaterialCourseKey, setActiveMaterialCourseKey] = useState('');
  const [startupBusy, setStartupBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [saveError, setSaveError] = useState('');
  const saveGeneration = useRef(0);
  const calendarRevision = useRef(1);
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const savedBusinessSnapshot = useRef<string | null>(null);
  const completionSaveLock = useRef(false);
  const [saveRetry, setSaveRetry] = useState(0);
  const [connectionStatus, setConnectionStatus] = useState<{ state: 'idle' | 'testing' | 'ok' | 'error'; message: string }>({ state: 'idle', message: '' });
  const [now, setNow] = useState(() => new Date());
  const [browsedFocus, setBrowsedFocus] = useState<{ date: string; id: string } | null>(null);
  const livePosition = positionForDate(shanghaiClock(now).date);
  const lastDay = useRef(shanghaiClock(now).date);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const remindedCourseKeys = useRef(new Set<string>());

  const visibleCourses = useMemo(() => selectCoursesForWeek(courseEntries, weekNumber), [courseEntries, weekNumber]);
  const taskCourses = useMemo(() => getCourseCatalog(courseEntries), [courseEntries]);
  const courseSemesters = [...new Map(courseEntries.map(course => [course.semesterStart || SEMESTER_START, { start: course.semesterStart || SEMESTER_START, name: course.semesterName || `${course.semesterStart || SEMESTER_START} 起始学期` }])).values()].sort((a, b) => a.start.localeCompare(b.start));
  const viewedSemester = courseSemesters.find(item => {
    const week = courseWeekOnDate({ semesterStart: item.start }, dateForWeekDay(weekNumber, 1));
    return week >= 1 && week <= 30;
  });
  const viewedWeek = courseWeekOnDate({ semesterStart: viewedSemester?.start }, dateForWeekDay(weekNumber, 1));
  const filteredMaterialCourses = useMemo(() => materialCollections.filter((collection) => {
    return matchesMaterialName(collection.name, materialSearch) || courseMaterials.some((material) => material.courseId === collection.id && matchesMaterialName(material.name, materialSearch));
  }), [materialCollections, courseMaterials, materialSearch]);
  const sortedMaterialCollections = [...filteredMaterialCourses].sort((a, b) => compareMaterialNames(a.name, b.name));
  const activeMaterialCourse = sortedMaterialCollections.find((collection) => collection.id === activeMaterialCourseKey) ?? sortedMaterialCollections[0];
  const folderKey = `${activeMaterialCourse?.id || ''}:`;
  const currentFolder = materialFolder.startsWith(folderKey) ? materialFolder.slice(folderKey.length) : '';
  const activeCourseMaterials = sortMaterials(activeMaterialCourse ? visibleMaterials(courseMaterials, activeMaterialCourse, currentFolder, materialSearch) : [], materialSort, materialGrouped);
  const visibleCustom = useMemo(() => dailySegments(customEvents, dateForWeekDay(weekNumber, 1), 7), [customEvents, weekNumber]);
  const weekDates = useMemo(() => dayNames.map((label, index) => {
    const date = new Date(`${dateForWeekDay(weekNumber, index + 1)}T00:00:00Z`);
    return { label, date: String(date.getUTCDate()).padStart(2, '0'), month: date.getUTCMonth() + 1, active: weekNumber === livePosition.week && index + 1 === livePosition.day };
  }), [weekNumber, livePosition.week, livePosition.day]);
  const monthLabel = `${weekDates[4].month}月`;
  const dayItems = [...visibleCourses.filter((item) => item.day === selectedDay), ...visibleCustom.filter((item) => item.day === selectedDay && !item.completed)].sort((a, b) => {
    const aTime = 'location' in a ? a.time : customStart(a);
    const bTime = 'location' in b ? b.time : customStart(b);
    return timeMinutes(aTime) - timeMinutes(bTime);
  });
  const searchResults = visibleCourses.filter((course) => `${course.name}${course.location}${course.teacher}${course.code}`.toLowerCase().includes(searchQuery.toLowerCase()));
  const aiNeedsKey = aiConfig.endpoint.includes('api.deepseek.com') && !aiConfig.apiKey && !aiConfig.hasApiKey;
  const aiReady = Boolean(aiConfig.endpoint) && !aiNeedsKey;
  const importProvider = (() => { try { return `${aiConfig.model} · ${new URL(aiConfig.endpoint).host}`; } catch { return '当前配置的 AI Provider'; } })();
  const todayIso = shanghaiClock(now).date;
  const countdownSource = useMemo(() => readLegacyImportantDates(studyTasks, customEvents, milestones), [studyTasks, customEvents, milestones]);
  const homeworkSummary = homeworkDeadlines(studyTasks, now, taskCourses);
  const nowMinutes = timeMinutes(shanghaiClock(now).time);
  const todayFocusItems = useMemo(() => {
    const courseItems = courseEntries.filter((course) => course.day === livePosition.day && course.activeWeeks.includes(courseWeekOnDate(course, todayIso)) && !holidayForCourse(annotations, todayIso, course.id)).map((course) => ({ id: course.id, title: course.name, note: course.location, start: timeMinutes(course.time), end: timeMinutes(course.time.match(/–(\d{1,2}:\d{2})/)?.[1]) || timeMinutes(course.time) + 95, course }));
const personalItems = dailySegments(customEvents.filter((item) => !item.completed), todayIso, 1).map((item) => ({ id: item.id, title: item.title, note: item.note || '个人日程', start: timeMinutes(customStart(item)), end: endMinutes(timeMinutes(customStart(item)), item.endTime), custom: item }));
    return [...courseItems, ...personalItems].sort((a, b) => a.start - b.start);
  }, [courseEntries, customEvents, annotations, todayIso, livePosition.week, livePosition.day]);
  const currentFocus = todayFocusItems.find((item) => item.start <= nowMinutes && nowMinutes < item.end);
  const nextFocus = todayFocusItems.find((item) => item.start > nowMinutes);
  const automaticFocus = currentFocus ?? nextFocus;
  const focusItem = (browsedFocus?.date === todayIso ? todayFocusItems.find((item) => item.id === browsedFocus.id) : undefined) ?? automaticFocus;
  const focusIndex = focusItem ? todayFocusItems.findIndex((item) => item.id === focusItem.id) : -1;
  const canBrowsePrevious = focusIndex > 0 || (focusIndex < 0 && todayFocusItems.length > 0);
  const canBrowseNext = focusIndex >= 0 && focusIndex < todayFocusItems.length - 1;
  const isBrowsingFocus = browsedFocus?.date === todayIso && focusItem?.id === browsedFocus.id;
  const browseFocus = (direction: number) => {
    if (focusIndex < 0 && direction > 0) return;
    const index = focusIndex < 0 ? todayFocusItems.length - 1 : focusIndex + direction;
    const item = todayFocusItems[index];
    if (item) setBrowsedFocus({ date: todayIso, id: item.id });
  };
  const healthEvents = useMemo(() => customEvents.map((item) => ({ id: item.id, title: item.title, date: item.date || dateForWeekDay(item.week, item.day), startTime: customStart(item), endTime: item.endTime || slotRange(item.row).slice(-5), endDate: item.endDate, completed: item.completed, fixed: item.fixed })), [customEvents]);
  const linkedWorkouts = useMemo(() => reconcileWorkouts(workouts, healthEvents), [workouts, healthEvents]);
  const healthBlocks = useMemo(() => [...expandCourses(courseEntries.map((course) => ({ ...course, fallbackEnd: slotRange(course.row, course.span).slice(-5) })), annotations), ...dailySegments(healthEvents, todayIso, 90)], [courseEntries, healthEvents, annotations, todayIso]);
  const healthSummary = dailyHealth(todayIso, nutritionGoals, meals, linkedWorkouts, healthData, bodyProfile, now);
  const showNotice = (message: string) => {
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(''), 2400);
  };

  useEffect(() => {
    const refresh = () => {
      const date = new Date();
      setNow((previous) => Math.floor(previous.getTime() / 60000) === Math.floor(date.getTime() / 60000) ? previous : date);
      if (lastDay.current !== shanghaiClock(date).date) {
        lastDay.current = shanghaiClock(date).date;
        const position = positionForDate(shanghaiClock(date).date);
        setWeekNumber(position.week);
        setSelectedDay(position.day);
      }
    };
    const timer = window.setInterval(refresh, 1000);
    window.addEventListener('focus', refresh);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, []);

  const timer = useFocusTimer(typeof window === 'undefined' ? undefined : window.qishiDesktop, focusItem && 'custom' in focusItem ? focusItem.custom : undefined, showNotice);
  const { pomodoroSeconds, pomodoroRunning, togglePomodoro } = timer;

  const wasCourseReminded = (key: string) => {
    try { return localStorage.getItem('qishi-review-reminded-' + key) === '1'; } catch { return false; }
  };

  useEffect(() => {
    if (!hydrated || modal) return;
    const currentDay = livePosition.day;
    const candidates = courseEntries.filter((course) => course.day === currentDay && course.activeWeeks.includes(courseWeekOnDate(course, todayIso)) && !holidayForCourse(annotations, todayIso, course.id));
    const ended = candidates.find((course) => {
      const start = timeMinutes(course.time);
      const end = timeMinutes(course.time.match(/–(\d{1,2}:\d{2})/)?.[1]) || start + 95;
      const key = `${todayIso}:${course.id}`;
      return nowMinutes >= end && !remindedCourseKeys.current.has(key) && !wasCourseReminded(key) && !reviews.some((review) => review.courseId === course.id && review.date === todayIso);
    });
    if (!ended) return;
    const key = `${todayIso}:${ended.id}`;
    const reminder = window.setTimeout(() => {
      remindedCourseKeys.current.add(key);
      try { localStorage.setItem('qishi-review-reminded-' + key, '1'); } catch { showNotice('课后提醒状态保存失败，重启后可能再次提醒'); }
      setPendingReviewCourse(ended);
      setReviewForm(courseReviewDraft(reviews, ended.id, todayIso));
      setModal('post-class');
      if (window.qishiDesktop) void window.qishiDesktop.notify('该做课后总结了', `${ended.name} 已结束，记录要点和课后任务吧。`).catch(() => showNotice('系统通知发送失败，请在应用内查看课后总结'));
    }, 0);
    return () => window.clearTimeout(reminder);
  }, [courseEntries, annotations, hydrated, modal, nowMinutes, reviews, todayIso, livePosition.week, livePosition.day]);

  useEffect(() => {
    let active = true;
    const hydrate = async () => {
      let loaded = false;
      try {
        if (window.qishiDesktop) {
          setIsDesktop(true);
          const state = await window.qishiDesktop.loadState();
          if (!active) return;
          try { setTaskBoardFilter(readTaskBoardFilter(localStorage.getItem(TASK_FILTER_KEY))); } catch { /* Keep the default unfinished view. */ }
          calendarRevision.current = state.calendarRevision ?? 1;
          profileGeneration.current = state.profileGeneration;
          savedChat.current = { basis: state.baseChat, content: JSON.stringify(state.chatHistory) };
          healthBasis.current = state.baseWellness ?? {};
          setAnnotations(state.annotations || []);
          await window.qishiDesktop.captureDailyPlan(shanghaiClock(new Date()).date);
          if (Array.isArray(state.events)) setCustomEvents(migrateLegacyWorkoutEvents(state.events, state.workouts || []));
          const loadedCourses = Array.isArray(state.courses) ? state.courses : defaultCourses;
          const loadedMaterials = Array.isArray(state.materials) ? state.materials : [];
          const loadedCollections = Array.isArray(state.materialCollections) ? state.materialCollections : migrateMaterialCollections(loadedMaterials, loadedCourses);
          materialBasis.current = state.materialCollections ?? [];
          setCourseEntries(loadedCourses);
          setCourseMaterials(loadedMaterials);
          setMaterialCollections(loadedCollections);
          setActiveMaterialCourseKey(loadedCollections[0]?.id ?? '');
          const desktop = window.qishiDesktop;
          const nativeTools = desktop.personalTools;
          if (nativeTools) {
            const ownership = await nativeTools.read();
            if (!(ownership.ownedKeys.includes('milestones') && ownership.ownedKeys.includes('picker')) || ownership.generation !== state.profileGeneration) throw new Error('工具写入方不一致');
            calendarPage.current = undefined;
            profileGeneration.current = ownership.generation;
          }
          if (!active) return;
          setToolsPort(nativeTools ?? createLocalToolsPort(state, patch => {
            const last = saveQueue.current.catch(() => {}).then(async () => {
              const result = await desktop.saveState({ ...patch, expectedCalendarRevision: calendarRevision.current });
              if (!result.ok) throw new Error('桌面端未确认工具保存');
              calendarRevision.current = result.calendarRevision;
            });
            saveQueue.current = last.catch(() => {});
            return last;
          }));
          if (Array.isArray(state.meals)) setMeals(state.meals);
          if (Array.isArray(state.chatHistory)) setChatMessages(state.chatHistory.map(scopeButlerMessage));
          if (Array.isArray(state.reviews)) setReviews(state.reviews);
          if (Array.isArray(state.tasks)) setStudyTasks(state.tasks);
          if (Array.isArray(state.workouts)) setWorkouts(state.workouts);
          if (state.health) setHealthData(normalizeHealth(state.health));
          if (state.bodyProfile) setBodyProfile(state.bodyProfile);
          if (state.nutritionGoals) setNutritionGoals(state.nutritionGoals);
          if (state.aiConfig) {
            setAiConfig(state.aiConfig);
            setConfigForm(state.aiConfig);
          }
          const pendingPlans = await window.qishiDesktop.listPlanProposals();
          if (active && pendingPlans[0]?.actions.length) {
            setBatchActions(pendingPlans[0].actions);
            if (pendingPlans[0].memoryReplanRequired) setProposalError('偏好草案依据已变化或无法核验，请放弃该草案后重新规划。');
            setPendingProposalId(pendingPlans[0].id);
            setAiSchedulingTaskId(pendingPlans[0].taskId);
            setProposalTaskDraft(pendingPlans[0].newTask??null);
            // Independent Task revision is session-local; never invent it on recovery.
            pendingProposalBasis.current = { expectedRevision: pendingPlans[0].baseRevision,
              taskId: pendingPlans[0].taskId, taskRevision: null };
          }
          const startup = await window.qishiDesktop.getStartup();
          if (active) setOpenAtLogin(startup.enabled);
        } else {
          const committed = JSON.parse(localStorage.getItem('qishi-calendar-commit') || 'null') as { events: CustomEvent[]; annotations: HolidayAnnotation[]; remaining: PlanAction[] } | null;
          if (committed) { localStorage.setItem('qishi-events', JSON.stringify(committed.events)); localStorage.setItem('qishi-annotations', JSON.stringify(committed.annotations)); localStorage.setItem('qishi-plan-draft', JSON.stringify(committed.remaining)); localStorage.removeItem('qishi-calendar-commit'); }
          const events = localStorage.getItem('qishi-events');
          setAnnotations(JSON.parse(localStorage.getItem('qishi-annotations') || '[]'));
          setBatchActions(JSON.parse(localStorage.getItem('qishi-plan-draft') || '[]'));
          const config = localStorage.getItem('qishi-ai-config');
          const savedCourses = localStorage.getItem('qishi-courses');
          const savedMaterials = localStorage.getItem('qishi-materials');
          const savedMaterialCollections = localStorage.getItem('qishi-material-collections');
          const savedMeals = localStorage.getItem('qishi-meals');
          const savedNutritionGoals = localStorage.getItem('qishi-nutrition-goals');
          const history = localStorage.getItem('qishi-chat-history');
          if (history) {
            const saved: ChatMessage[] = JSON.parse(history);
            if (Array.isArray(saved)) setChatMessages(saved.map(scopeButlerMessage));
          }
          const savedReviews = localStorage.getItem('qishi-reviews');
          const savedTasks = localStorage.getItem('qishi-study-tasks');
          const savedWorkouts = localStorage.getItem('qishi-workouts');
          if (events) setCustomEvents(migrateLegacyWorkoutEvents(JSON.parse(events), savedWorkouts ? JSON.parse(savedWorkouts) : []));
          if (config) {
            const parsed = JSON.parse(config);
            setAiConfig(parsed);
            setConfigForm(parsed);
          }
          const loadedCourses = savedCourses ? JSON.parse(savedCourses) as Course[] : defaultCourses;
          const loadedMaterials = savedMaterials ? JSON.parse(savedMaterials) as CourseMaterial[] : [];
          const loadedCollections = savedMaterialCollections ? JSON.parse(savedMaterialCollections) as MaterialCollection[] : migrateMaterialCollections(loadedMaterials, loadedCourses);
          setCourseEntries(loadedCourses);
          setCourseMaterials(loadedMaterials);
          setMaterialCollections(loadedCollections);
          setActiveMaterialCourseKey(loadedCollections[0]?.id ?? '');
          setToolsPort(browserToolsPort());
          if (savedMeals) setMeals(JSON.parse(savedMeals));
          if (savedNutritionGoals) setNutritionGoals(JSON.parse(savedNutritionGoals));
          if (savedReviews) setReviews(JSON.parse(savedReviews));
          if (savedTasks) setStudyTasks(JSON.parse(savedTasks));
          if (savedWorkouts) setWorkouts(JSON.parse(savedWorkouts));
          setHealthData(normalizeHealth(JSON.parse(localStorage.getItem('qishi-health') || 'null')));
        }
        loaded = true;
      } catch {
        showNotice('读取本地数据失败，已暂停自动保存以保护原文件。请检查备份后重新打开。');
      } finally {
        if (active && loaded) setHydrated(true);
      }
    };
    void hydrate();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (hydrated && window.qishiDesktop) void window.qishiDesktop.captureDailyPlan(todayIso).catch(() => showNotice('今日计划快照保存失败'));
  }, [hydrated, todayIso]);

  useEffect(() => {
    if (!hydrated || importBusy || backupImportLock.current) return;
    const generation = ++saveGeneration.current;
    const epoch = dataEpoch.current;
    const legacyCore = window.qishiDesktop?.agenda ? {} : { courses: courseEntries, events: customEvents, reviews, tasks: studyTasks };
    const legacyMaterials = window.qishiDesktop?.managedMaterialsVersion ? {} : { materials: courseMaterials, materialCollections };
    const legacyHealth = !window.qishiDesktop || window.qishiDesktop.wellnessVersion ? {} : { meals, nutritionGoals, workouts: linkedWorkouts, health: healthData, bodyProfile };
    const snapshot = { ...legacyCore, ...legacyMaterials, ...legacyHealth };
    const signature = JSON.stringify(snapshot);
    const generationAtEnqueue = profileGeneration.current;
    const save = async () => {
      if (epoch !== dataEpoch.current) return;
      if (window.qishiDesktop) {
        const native = window.qishiDesktop;
        if (native.assistantVersion && native.agenda) {
          // All native business keys have their own writer. Only a changed transcript enters this queue.
          const history = chatMessages.slice(-1000);
          const content = JSON.stringify(history);
          if (content === savedChat.current.content) return;
          if (!generationAtEnqueue || !savedChat.current.basis) throw Error('对话档案尚未就绪');
          const result = await native.agenda.commit({ scope: 'assistant', patch: { chatHistory: history },
            id: crypto.randomUUID(), issuedAt: Date.now(), generation: generationAtEnqueue,
            baseChat: savedChat.current.basis, expectedCalendarRevision: calendarRevision.current,
          }).catch(async () => {
            const facts = await native.loadState();
            if (facts.profileGeneration !== generationAtEnqueue || content !== JSON.stringify(facts.chatHistory))
              throw Error('对话保存结果待核对，请保留草稿并重新读取记录');
            return { ok: true as const, baseChat: facts.baseChat };
          });
          if (!result.ok) throw Error(result.message);
          if (!result.baseChat) throw Error('对话保存版本待核对');
          savedChat.current = { basis: result.baseChat, content };
          return;
        }
        const patch = conversationAutosavePatch(snapshot, chatMessages, savedBusinessSnapshot.current, calendarRevision.current);
        const desktop = window.qishiDesktop;
        const chatOnly = signature === savedBusinessSnapshot.current;
        const result = await desktop.saveState({ ...patch, profileGeneration: generationAtEnqueue }).catch(async (error: unknown) => {
          if (!chatOnly || !(error instanceof Error) || !/日程已在其他操作中变化/.test(error.message)) throw error;
          const current = await desktop.loadState();
          if (!Number.isSafeInteger(current.calendarRevision)) throw error;
          // Recheck the current revision, retrying only chat data, never stale business fields.
          return desktop.saveState({ chatHistory: chatMessages, expectedCalendarRevision: current.calendarRevision, profileGeneration: generationAtEnqueue });
        });
        if (!chatOnly) {
          calendarRevision.current = result.calendarRevision;
          savedBusinessSnapshot.current = signature;
        }
      } else { await persistSnapshot({ ...snapshot, annotations, chatHistory: chatMessages }); const committed = localStorage.getItem('qishi-calendar-commit'); if (committed) { localStorage.setItem('qishi-plan-draft', JSON.stringify(JSON.parse(committed).remaining)); localStorage.removeItem('qishi-calendar-commit'); } }
    };
    const pending = saveQueue.current.catch(() => {}).then(save);
    saveQueue.current = pending;
    void pending.then(() => {
      if (generation === saveGeneration.current) setSaveError('');
    }).catch((error: unknown) => {
      if (generation === saveGeneration.current) setSaveError('自动保存失败，当前修改尚未保存。请导出备份并检查磁盘空间：' + (error instanceof Error ? error.message : '存储不可用'));
    });
  }, [hydrated, importBusy, courseEntries, courseMaterials, materialCollections, meals, nutritionGoals, customEvents, reviews, studyTasks, linkedWorkouts, healthData, bodyProfile, chatMessages, annotations, saveRetry]);

  const acceptWindowFacts = useEffectEvent((state: Awaited<ReturnType<NonNullable<Window['qishiDesktop']>['loadState']>>) => {
    const revision = state.calendarRevision;
    if (!state.profileGeneration || state.profileGeneration !== profileGeneration.current ||
        revision === undefined || !Number.isSafeInteger(revision) || revision < calendarRevision.current ||
        unresolvedAgenda.current || backupImportLock.current || importBusy || saveError) return;

    const changed = revision !== calendarRevision.current;
    const updatedReviews = JSON.stringify(state.reviews ?? []) !== JSON.stringify(reviews);
    // Pure task commits use a task snapshot as their basis and do not advance the calendar.
    const incomingTasks = state.tasks;
    const updatedTasks = Array.isArray(incomingTasks) && JSON.stringify(incomingTasks) !== JSON.stringify(studyTasks);
    const changedHealth = state.baseWellness && Object.entries(state.baseWellness)
      .some(([key, value]) => healthBasis.current[key] !== value);
    const holdAgenda = view === 'health' || modal === 'add' || modal === 'custom' || modal === 'post-class' ||
      modal === 'data' || taskCapture || pendingTaskAction;
    if (holdAgenda && (changed || updatedReviews || updatedTasks)) {
      showNotice('其他窗口已更新日程或任务，当前草稿已保留，请关闭编辑后核对。');
    } else if (changed || updatedReviews) {
      if (!Array.isArray(state.events) || !Array.isArray(state.tasks)) return;
      calendarRevision.current = revision;
      dataEpoch.current += 1;
      setCustomEvents(migrateLegacyWorkoutEvents(state.events, state.workouts ?? []));
      setStudyTasks(state.tasks);
      setAnnotations(state.annotations ?? []);
      setCourseEntries(state.courses ?? defaultCourses);
      setReviews(state.reviews ?? []);
    } else if (updatedTasks) {
      dataEpoch.current += 1;
      setStudyTasks(incomingTasks);
    }
    if (!holdAgenda && modal !== 'meals' && changedHealth && state.baseWellness) {
      healthBasis.current = state.baseWellness;
      setWorkouts(state.workouts ?? []);
      setMeals(state.meals ?? []);
      if (state.health) setHealthData(normalizeHealth(state.health));
      if (state.bodyProfile) setBodyProfile(state.bodyProfile);
      if (state.nutritionGoals) setNutritionGoals(state.nutritionGoals);
    }
    if (!chatBusy && state.baseChat && state.baseChat !== savedChat.current.basis && state.chatHistory &&
        JSON.stringify(chatMessages.slice(-1000)) === savedChat.current.content) {
      savedChat.current = { basis: state.baseChat, content: JSON.stringify(state.chatHistory) };
      setChatMessages(state.chatHistory);
    }
  });

  useEffect(() => {
    const desktop = window.qishiDesktop;
    if (!hydrated || !desktop?.agenda?.subscribe || importBusy || proposalBusy || chatBusy) return;
    let serial = 0, disposed = false;
    let retry: number | undefined;
    const refresh = () => {
      if (disposed || document.hidden) return;
      const request = ++serial;
      const queue = saveQueue.current;
      void queue.catch(() => {}).then(async () => {
        if (disposed || request !== serial) return;
        const state = await desktop.loadState();
        if (disposed || request !== serial) return;
        if (queue !== saveQueue.current || completionSaveLock.current || courseMetadataLock.current || courseImportLock.current) {
          window.clearTimeout(retry);
          retry = window.setTimeout(refresh, 150);
          return;
        }
        acceptWindowFacts(state);
      }).catch(() => {
        if (!disposed && request === serial) showNotice('其他窗口的数据暂时无法读取，保留当前内容，重新激活后重试。');
      });
    };
    const unsubscribe = desktop.agenda.subscribe(refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    refresh();
    return () => {
      disposed = true;
      window.clearTimeout(retry);
      unsubscribe();
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [hydrated, modal, view, importBusy, proposalBusy, chatBusy, Boolean(taskCapture), Boolean(pendingTaskAction)]);

  const persistCore = async (operation: AgendaOperation) => {
    const basis = { reconcileWorkouts: setWorkouts, baseWellness: { ...healthBasis.current }, acknowledgeWellness: (changes: Record<string,string>) => Object.assign(healthBasis.current, changes), generation: profileGeneration.current, revision: calendarRevision.current, tasks: studyTasks, reviews };
    const pending = saveQueue.current.catch(() => {}).then(async () => {
      const desktop = window.qishiDesktop;
      if (desktop?.agenda) {
        if (unresolvedAgenda.current) throw unresolvedAgenda.current;
        try { calendarRevision.current = await commitAgenda(desktop.agenda, operation, basis); }
        catch (error) {
          if (error instanceof AgendaOutcomeUnknown) {
            unresolvedAgenda.current = error;
            const facts = await desktop.loadState().catch(() => null);
            if (facts && facts.profileGeneration === basis.generation && facts.baseWellness &&
                ['fitness', 'nutrition', 'training'].includes(operation.scope) &&
                Object.entries(operation.patch).every(([key, value]) => JSON.stringify(facts[key as keyof typeof facts]) === JSON.stringify(value))) {
              for (const key of Object.keys(operation.patch)) if (facts.baseWellness[key]) healthBasis.current[key] = facts.baseWellness[key];
              calendarRevision.current = facts.calendarRevision ?? basis.revision;
              unresolvedAgenda.current = null;
              return;
            }
          }
          throw error;
        }
      } else if (desktop) {
        const result = await desktop.saveState({ ...operation.patch, expectedCalendarRevision: basis.revision });
        if (!result.ok) throw new Error('桌面端未确认保存');
        calendarRevision.current = result.calendarRevision;
      } else {
        if (operation.scope === 'calendar' && workouts.some(item => item.scheduleEventId)) {
          const blocks = operation.patch.events.map(event => ({
            ...event, date: event.date || dateForWeekDay(event.week, event.day),
            startTime: customStart(event), endTime: event.endTime || slotRange(event.row).slice(-5),
          }));
          const next = reconcileWorkouts(workouts, blocks);
          await persistSnapshot({ ...operation.patch, workouts: next });
          setWorkouts(next);
        } else await persistSnapshot(operation.patch);
      }
    });
    saveQueue.current = pending.catch(() => {});
    await pending;
  };

  const persistCompletionPatch = async (patch: { workouts: WorkoutSession[]; health?: HealthData }) => {
    if (window.qishiDesktop?.wellnessVersion) return persistCore({ scope: 'fitness', patch });
    const pending = saveQueue.current.catch(() => {}).then(async () => {
      if (window.qishiDesktop) {
        const result = await window.qishiDesktop.saveState({ ...patch, expectedCalendarRevision: calendarRevision.current });
        if (!result.ok) throw new Error('桌面端未确认保存');
        calendarRevision.current = result.calendarRevision;
      } else {
        await persistSnapshot(patch);
      }
    });
    saveQueue.current = pending.catch(() => {});
    await pending;
  };

  useEffect(() => {
    const context = (document as unknown as {
      modelContext?: {
        registerTool: (tool: Record<string, unknown>, options?: { signal?: AbortSignal }) => void | Promise<void>;
      };
    }).modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    const register = (tool: Record<string, unknown>) => {
      try {
        void Promise.resolve(context.registerTool(tool, { signal: lifecycle.signal })).catch(() => undefined);
      } catch {
        // Unsupported preview implementations may throw during registration.
      }
    };

    register({
      name: 'get_week_schedule',
      title: '读取本周日程',
      description: '读取 persona 当前周的课程和个人日程，用于分析空闲与负荷。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      execute: (value: unknown) => {
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 0) throw new Error('此工具不接受参数');
        return { week: weekNumber, courses: visibleCourses.map(({ id, name, day, time, location }) => ({ id, name, day, time, location, date: dateForWeekDay(weekNumber, day), attendance: holidayForCourse(annotations, dateForWeekDay(weekNumber, day), id) ? 'holiday_absent' : 'attend' })), annotations: annotations.filter((item) => item.date <= dateForWeekDay(weekNumber, 7) && item.endDate >= dateForWeekDay(weekNumber, 1)), customEvents: visibleCustom };
      },
    });

    register({
      name: 'stage_schedule_event',
      title: '准备新建日程',
      description: '用给定内容预填 persona 的新建日程窗口，等待用户确认后再真正保存。',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 60 },
          day: { type: 'integer', minimum: 1, maximum: 7 },
          slot: { type: 'integer', minimum: 1, maximum: 6 },
          note: { type: 'string', maxLength: 200 },
        },
        required: ['title', 'day', 'slot'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, untrustedContentHint: false },
      execute: (value: unknown) => {
        const input = value as { title?: unknown; day?: unknown; slot?: unknown; note?: unknown };
        const title = typeof input.title === 'string' ? input.title.trim() : '';
        if (!title || title.length > 60 || !Number.isInteger(input.day) || !Number.isInteger(input.slot)) throw new Error('title、day 和 slot 无效');
        if ((input.day as number) < 1 || (input.day as number) > 7 || (input.slot as number) < 1 || (input.slot as number) > 6) throw new Error('day 或 slot 超出范围');
        if (input.note !== undefined && (typeof input.note !== 'string' || input.note.length > 200)) throw new Error('note 无效');
        flushSync(() => {
          setEditingEventId(null);
          setEventForm({ title, note: typeof input.note === 'string' ? input.note.trim() : '', date: dateForWeekDay(weekNumber, Number(input.day)), startTime: slotRange(Number(input.slot)).slice(0, 5), endTime: slotRange(Number(input.slot)).slice(-5) });
          setModal('add');
        });
        return { status: 'staged', week: weekNumber, requires_user_confirmation: true };
      },
    });

    register({
      name: 'draw_random_choice',
      title: '随机抽取',
      description: '从给定选项中公平随机抽取一个结果，并显示在 persona 中。',
      inputSchema: {
        type: 'object',
        properties: { options: { type: 'array', items: { type: 'string', minLength: 1 }, minItems: 2, maxItems: 50 } },
        required: ['options'],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, untrustedContentHint: false },
      execute: async (value: unknown) => {
        const result = await drawFromOptions((value as { options?: unknown })?.options);
        flushSync(() => setModal('picker'));
        return { result };
      },
    });

    return () => lifecycle.abort();
  }, [annotations, drawFromOptions, visibleCourses, visibleCustom, weekNumber]);

  const openCourse = (course: Course, date = dateForWeekDay(weekNumber, course.day)) => {
    setCourseDate(date);
    setSelectedCourse(course);
    setModal('course');
  };

  const openCustom = (event: CustomEvent) => {
    setEventLibrary(event.materialCollectionId || '');
    setSelectedCustom(customEvents.find((item) => item.id === event.id) || event);
    setModal('custom');
  };

  // 一句话智能解析：只预填表单，创建仍走 createEvent 原路径，识别不到的字段保留表单原值。
  const applyQuickParse = () => {
    const raw = quickText.trim();
    if (!raw) { showNotice('请先输入一句话，例如：明天下午三点开会'); return; }
    const result = parseQuickEvent(raw, todayIso);
    if (!result) { showNotice('没有识别到日期、时间或事项，可在下方表单手动填写'); return; }
    if (result.error) { setQuickHint(result.error); showNotice(result.error); return; }
    setEventForm((form) => mergeQuickEvent(form, result));
    const parts: string[] = [];
    if (result.matched.date && result.date) parts.push(`日期 ${result.date}`);
    if (result.matched.time && result.startTime) parts.push(`时间 ${result.startTime}–${result.endTime ?? result.startTime}`);
    if (result.matched.duration) parts.push('时长已应用到结束时间');
    if (result.title) parts.push(`事项「${result.title}」`);
    setQuickHint(parts.length ? `已识别：${parts.join(' · ')}，请核对后保存。` : '');
    showNotice(parts.length ? '已把识别结果填入表单' : '没有识别到日期、时间或事项，可在下方表单手动填写');
  };

  const commitEventChanges = async (events: CustomEvent[], tasks?: StudyTask[]) => {
    if (!hydrated || completionSaveLock.current || saveError) throw new Error('当前修改尚未可靠保存，请稍后重试');
    completionSaveLock.current = true;
    try {
      await persistCore({ scope: 'calendar', patch: { events, ...(tasks && { tasks }) } });
      setCustomEvents(events);
      if (tasks) setStudyTasks(tasks);
    } finally { completionSaveLock.current = false; }
  };

  const updateEventDetails = async (item: CustomEvent) => {
    try {
      await commitEventChanges(customEvents.map(current => current.id === item.id ? item : current));
      setSelectedCustom(item);
      return true;
    } catch (error) {
      showNotice(error instanceof Error ? error.message : '日程尚未保存');
      return false;
    }
  };

  const createEvent = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!eventForm.title.trim() || !eventForm.date || !eventForm.startTime || !eventForm.endTime) return;
    let proposed: ReturnType<typeof prepareEvent>;
    try {
      proposed = prepareEvent({ revision: calendarRevision.current, courses: courseEntries, events: customEvents, annotations }, eventForm,
        { id: editingEventId ?? createRecordId('event'), editing: Boolean(editingEventId), materialCollectionId: eventLibrary });
    } catch (error) { showNotice(error instanceof Error ? error.message : '安排时间冲突'); return; }
    const { event: item, events: nextEvents } = proposed;
    const matchedTask = studyTasks.find((task) => task.id === item.taskId || task.scheduledEventId === item.id || (!editingEventId && task.status === 'inbox' && task.id === aiSchedulingTaskId));
    if (matchedTask) item.taskId = matchedTask.id;
    const nextTasks = matchedTask && studyTasks.map(task => task.id === matchedTask.id ? { ...task, scheduledEventId: item.id } : task);
    try { await commitEventChanges(nextEvents, nextTasks); }
    catch (error) { showNotice(error instanceof Error ? error.message : '日程尚未保存'); return; }
    if (matchedTask) setAiSchedulingTaskId(null);
    localStorage.setItem('qishi-last-library', eventLibrary);
    const wasEditing = Boolean(editingEventId);
    setEditingEventId(null);
    setEventForm({ title: '', note: '', date: dateForWeekDay(weekNumber, selectedDay), startTime: '09:00', endTime: '10:00' });
    setModal(null);
    showNotice(wasEditing ? '日程已更新' : '日程已加入本周');
  };

  const editCustomEvent = () => {
    if (!selectedCustom) return;
    setEventLibrary(selectedCustom.materialCollectionId || '');
    setEditingEventId(selectedCustom.id);
    setEventForm({ title: selectedCustom.title, note: selectedCustom.note, date: selectedCustom.date ?? dateForWeekDay(selectedCustom.week, selectedCustom.day), endDate: selectedCustom.endDate, startTime: selectedCustom.startTime ?? slotRange(selectedCustom.row).slice(0, 5), endTime: selectedCustom.endTime ?? slotRange(selectedCustom.row).slice(-5) });
    setModal('add');
  };

  const deleteCustomEvent = async () => {
    if (!selectedCustom) return;
    const events = customEvents.filter(item => item.id !== selectedCustom.id);
    const tasks = unlinkRemovedSchedule(studyTasks, selectedCustom);
    try { await commitEventChanges(events, tasks); }
    catch (error) { showNotice(error instanceof Error ? error.message : '日程删除未确认'); return; }
    setModal(null);
    showNotice('日程已删除');
  };

  const refreshMaterials = async (collections = materialCollections) => {
    if (!window.qishiDesktop || materialImportLock.current) return;
    materialImportLock.current = true;
    try {
      const result = await window.qishiDesktop.syncMaterials(collections, materialBasis.current);
      materialBasis.current = result.collections;
      setCourseMaterials(result.materials);
      setMaterialCollections(result.collections);
      setMaterialFolders(result.folders || []);
      lastMaterialSync.current = Date.now();
      return true;
    } catch (error) { showNotice(error instanceof Error ? error.message : '资料同步失败，请稍后刷新'); }
    finally { materialImportLock.current = false; }
    return false;
  };

  const syncOnFocus = useEffectEvent(() => { if (Date.now() - lastMaterialSync.current > 30000) void refreshMaterials(); });
  useEffect(() => {
    if (!hydrated || view !== 'materials' || libraryMode !== 'local') return;
    const refresh = () => syncOnFocus();
    const timer = window.setTimeout(refresh, 100);
    window.addEventListener('focus', refresh);
    return () => { window.clearTimeout(timer); window.removeEventListener('focus', refresh); };
  }, [hydrated, view, libraryMode]);

  const openCourseLibrary = async (key: string, name: string) => {
    if (materialImportLock.current) { showNotice('资料库正在处理，请稍候再试'); return; }
    const existing = materialCollections.find((item) => item.courseKey === key || item.id === key);
    const id = existing?.id || createRecordId('library');
    if (!existing) {
      const next: MaterialCollection[] = [...materialCollections, { id, name, note: '课程资料', courseKey: key, tone: 'blue' }];
      if (window.qishiDesktop?.managedMaterialsVersion) {
        if (!await refreshMaterials(next)) return;
      } else setMaterialCollections(next);
    }
    setActiveMaterialCourseKey(id);
    setLibraryMode('local');
    setView('materials');
    setModal(null);
  };

  const commitQuestTasks = async (nextTasks:StudyTask[]) => {
    if (completionSaveLock.current || saveError) throw new Error('当前修改正在保存或尚未可靠保存，请稍后重试');
    completionSaveLock.current=true;dataEpoch.current+=1;
    try { await persistCore({ scope: 'tasks', patch: { tasks: nextTasks } });dataEpoch.current+=1;setStudyTasks(nextTasks); }
    finally { completionSaveLock.current=false; }
  };
  const saveQuestTask = async (task: StudyTask) => {
    const tasks = await readCaptureTasks();
    const existing = tasks.some(item => item.id === task.id);
    if (!existing && isHomeworkTask(task) && tasks.some(item => taskDuplicates(task, [item]).existing))
      throw new Error('已存在相同作业、课程和截止日期，请使用任务板中的已有任务。');
    await commitQuestTasks(saveTask(tasks, task));
    capturedTaskId.current = task.id;
    taskReferenceUnclear.current = false;
  };
  const readCaptureTasks = async () => {
    await saveQueue.current;
    if (!hydrated || saveError) throw new Error('当前数据尚未可靠保存，请稍后再试');
    if (!window.qishiDesktop) return studyTasks;
    const state = await window.qishiDesktop.loadState();
    if (state.calendarRevision !== calendarRevision.current) throw new Error('任务数据已变化，请重新发送登记请求');
    return state.tasks || [];
  };
  const acknowledgeCapturedTask = (task: StudyTask, saved = false) => {
    capturedTaskId.current = task.id;
    taskReferenceUnclear.current = false;
    setPendingTaskAction(null); setTaskActionError('');
    setTaskCapture(null); setTaskCaptureError('');
    appendChatMessage(setChatMessages, { role: 'assistant', text: `${saved ? '已保存待办' : '使用已有任务'}“${task.title}”，${deadlineLabel(task.dueAt)}。${saved ? '可以在任务板中找到。' : '没有重复创建。'}` });
  };
  const confirmTaskCapture = async (separate: boolean) => {
    if (!taskCapture || taskCaptureLock.current || chatBusy) return;
    taskCaptureLock.current = true; setChatBusy(true); setTaskCaptureError('');
    try {
      const tasks = await readCaptureTasks();
      const draft = normalizeTaskDraft(taskCapture.draft);
      const current = taskCapture.editing && tasks.find(task => task.id === taskCapture.editing!.id);
      if (taskCapture.editing && (!current || JSON.stringify(current) !== JSON.stringify(taskCapture.editing))) throw new Error('原任务已经变化，请重新发起修改');
      if (!current) {
        const duplicates = taskDuplicates(draft, tasks);
        if (duplicates.existing && !separate) { acknowledgeCapturedTask(duplicates.existing); return; }
        if (duplicates.similar.length && (!separate || JSON.stringify(duplicates.similar) !== JSON.stringify(taskCapture.similar))) {
          setTaskCapture({ ...taskCapture, draft, similar: duplicates.similar });
          throw new Error('请核对当前相似任务后选择');
        }
      }
      const task: StudyTask = { ...current, ...draft, id: current?.id || createRecordId('task'), status: current?.status || 'inbox', createdAt: current?.createdAt || new Date().toISOString() };
      await commitQuestTasks(current ? tasks.map(item => item.id === task.id ? task : item) : [...tasks, task]);
      acknowledgeCapturedTask(task, true);
    } catch (error) {
      setTaskCaptureError(`任务未保存：${error instanceof Error ? error.message : '存储不可用'}。请核对后重试。`);
    } finally { taskCaptureLock.current = false; setChatBusy(false); }
  };
  const createAssignmentTask = async (request:AssignmentTaskRequest) => {
    const api=window.qishiDesktop?.assignmentTasks;
    if (!api || completionSaveLock.current || saveError) throw new Error('请先完成当前保存，再添加作业任务');
    completionSaveLock.current=true;dataEpoch.current+=1;
    try {
      const pending=saveQueue.current.then(()=>api.create(request));saveQueue.current=pending.catch(()=>{});
      const result=await pending;dataEpoch.current+=1;calendarRevision.current=result.calendarRevision;setStudyTasks(result.tasks);
      return result;
    } finally {dataEpoch.current+=1;completionSaveLock.current=false;}
  };
  const assignmentTaskActions:AssignmentTaskActions|undefined=window.qishiDesktop?.assignmentTasks?{
    api:window.qishiDesktop.assignmentTasks,onCreate:createAssignmentTask,onViewTask:id=>{setTaskBoardFilter('all');setFocusedTaskId(id);setModal('todos');},
  }:undefined;

  const addCourseMaterials = async (collection = activeMaterialCourse) => {
    if (!collection) { showNotice('请先输入分类名称并点击加号'); return; }
    if (!window.qishiDesktop) { showNotice('资料存储仅在本地桌面版可用'); return; }
    if (materialImportLock.current) { showNotice('资料库正在处理，请稍候再试'); return; }
    materialImportLock.current = true;
    try {
      const result = await window.qishiDesktop.addCourseMaterials(collection.id, currentFolder);
      if (result.ok && result.materials?.length) {
        setCourseMaterials((items) => [...items, ...result.materials!]);
        setActiveMaterialCourseKey(collection.id);
        showNotice(`已存入 ${result.materials.length} 份资料`);
      }
    } catch { showNotice('资料存储失败，请检查文件是否仍可访问'); }
    finally { materialImportLock.current = false; }
  };

  const dropMaterials = async (files: File[]) => {
    setMaterialDragOver(false);
    if (!activeMaterialCourse) { showNotice('请先选择或创建一个资料分类'); return; }
    if (!window.qishiDesktop) { showNotice('拖入文件需要使用本地桌面版'); return; }
    if (materialImportLock.current) { showNotice('正在导入，请稍候'); return; }
    if (!files.length || files.length > 50) { showNotice('每次可拖入 1–50 个文件'); return; }
    materialImportLock.current = true;
    setMaterialImportBusy(true);
    setMaterialImportResult('');
    try {
      const result = await window.qishiDesktop.importDroppedMaterials(activeMaterialCourse.id, files, currentFolder);
      if (result.materials.length) { setCourseMaterials((items) => [...items, ...result.materials]); setMaterialSearch(''); }
      setMaterialImportResult(`已导入 ${result.materials.length} 份资料${result.errors.length ? `；${result.errors.join('；')}` : '，原文件保持不变'}`);
    } catch (error) { setMaterialImportResult(error instanceof Error ? error.message : '导入失败，请重试'); }
    finally { materialImportLock.current = false; setMaterialImportBusy(false); }
  };
  const createSubfolder = async () => {
    if (!activeMaterialCourse || !window.qishiDesktop) return;
    try { await window.qishiDesktop.createMaterialSubfolder(activeMaterialCourse.id, currentFolder, subfolderName.trim()); setSubfolderName(''); setModal(null); await refreshMaterials(); }
    catch (error) { showNotice(error instanceof Error ? error.message : '创建失败'); }
  };
  const addMaterialCollection = async () => {
    if (materialImportLock.current) { showNotice('资料库正在处理，请稍候再试'); return; }
    const name = newCollectionName.trim();
    if (!name) { showNotice('请填写新分类名称'); return; }
    const tones: Tone[] = ['cyan', 'blue', 'green', 'violet', 'orange', 'pink'];
    const collection: MaterialCollection = { id: createRecordId('library'), name, note: '自定义资料分类', tone: tones[materialCollections.length % tones.length] };
    const next = [...materialCollections, collection];
    if (window.qishiDesktop?.managedMaterialsVersion) {
      if (!await refreshMaterials(next)) return;
    } else {
      setMaterialCollections(next);
      if (window.qishiDesktop) void window.qishiDesktop.syncMaterials(next);
    }
    setActiveMaterialCourseKey(collection.id);
    setNewCollectionName('');
    showNotice('资料分类已创建');
  };

  const deleteMaterialCollection = async (collection: MaterialCollection) => {
    if (materialImportLock.current) { showNotice('资料库正在处理，请稍候再试'); return; }
    const linked = courseMaterials.filter((material) => material.courseId === collection.id);
    if (!window.confirm(linked.length ? `删除“${collection.name}”并将其中 ${linked.length} 份资料移到回收站？` : `删除空分类“${collection.name}”？`)) return;
    materialImportLock.current = true;
    try {
      if (window.qishiDesktop) await window.qishiDesktop.removeMaterialFolder(collection.id);
      materialBasis.current = materialBasis.current.filter(item => item.id !== collection.id);
      setCourseMaterials((items) => items.filter((material) => material.courseId !== collection.id));
      setMaterialCollections((items) => items.filter((item) => item.id !== collection.id));
      setActiveMaterialCourseKey('');
      showNotice('资料分类已删除');
    } catch { showNotice('分类中的部分文件未能移到回收站，暂未删除分类'); }
    finally { materialImportLock.current = false; }
  };

  const openCourseMaterial = async (material: CourseMaterial) => {
    if (!window.qishiDesktop) return;
    const result = await window.qishiDesktop.openCourseMaterial(material.storedPath);
    if (!result.ok) showNotice(result.error || '无法打开这份资料');
  };

  const removeCourseMaterial = async (material: CourseMaterial) => {
    if (materialImportLock.current) { showNotice('资料库正在处理，请稍候再试'); return; }
    if (!window.qishiDesktop || !window.confirm(`将“${material.name}”移到回收站？`)) return;
    materialImportLock.current = true;
    try {
      const result = await window.qishiDesktop.removeCourseMaterial(material.storedPath);
      if (result.ok) {
        setCourseMaterials((items) => items.filter((item) => item.id !== material.id));
        showNotice('资料已移到回收站');
      }
    } catch { showNotice('未能移除这份资料'); }
    finally { materialImportLock.current = false; }
  };


  function associateMaterialCourse(id: string, courseKey: string) {
    if (materialImportLock.current) { showNotice('资料库正在处理，请稍候再试'); return; }
    const next = materialCollections.map(item => item.id === id ? { ...item, courseKey: courseKey || undefined } : item);
    if (window.qishiDesktop?.managedMaterialsVersion) void refreshMaterials(next);
    else setMaterialCollections(next);
  }

  async function moveMaterial(storedPath: string, folder: string) {
    if (materialImportLock.current) { showNotice('资料库正在处理，请稍候再试'); return; }
    materialImportLock.current = true;
    try {
      await window.qishiDesktop?.moveMaterial(storedPath, folder);
      materialImportLock.current = false;
      await refreshMaterials();
    } catch (error) { showNotice(error instanceof Error ? error.message : '移动失败'); }
    finally { materialImportLock.current = false; }
  }

  const nutrition = useNutritionDialog({
    todayIso, initialDate: dateForWeekDay(initialSemesterPosition.week, initialSemesterPosition.day), meals,
    nutritionGoals, bodyProfile, healthSummary,
    commit: async patch => {
      if (!hydrated || backupImportLock.current) throw new Error('档案暂时无法保存');
      if (window.qishiDesktop?.wellnessVersion) await persistCore({ scope: 'nutrition', patch });
      else if (!window.qishiDesktop) await persistSnapshot(patch);
      if (patch.meals) setMeals(patch.meals);
      if (patch.bodyProfile) setBodyProfile(patch.bodyProfile);
      if (patch.nutritionGoals) setNutritionGoals(patch.nutritionGoals);
    },
    shareTraining: healthData.preferences.shareHealth,
    trainingContext: nutritionTrainingContext(linkedWorkouts, now), model: aiConfig.model, showNotice, createRecordId,
    openAiWithPrompt: prompt => openAiWithPrompt(prompt),
    request: aiReady ? async (prompt) => {
          let data: { choices?: Array<{ message?: { content?: string } }> };
          if (window.qishiDesktop) data = await window.qishiDesktop.aiChat({ ...aiConfig, messages: [{ role: 'user', content: prompt }], responseFormat: 'json' });
          else {
            const response = await fetch(aiConfig.endpoint.replace(/\/+$/, '').replace(/(?:\/chat\/completions)?$/, '/chat/completions'), { method: 'POST', headers: { 'Content-Type': 'application/json', ...(aiConfig.apiKey ? { Authorization: `Bearer ${aiConfig.apiKey}` } : {}) }, body: JSON.stringify({ model: aiConfig.model, messages: [{ role: 'user', content: prompt }], response_format: { type: 'json_object' }, ...(new URL(aiConfig.endpoint).hostname === 'api.deepseek.com' ? { thinking: { type: 'disabled' } } : {}), max_tokens: 220 }) });
            if (!response.ok) throw new Error(`AI 返回 ${response.status}`);
            data = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
          }
      return data.choices?.[0]?.message?.content ?? '';
    } : undefined,
  });
  const { mealForm, setMealForm, nutritionBusy } = nutrition;

  const openPostClassReview = (course: Course, date: string) => {
    setPendingReviewCourse(course);
    setReviewForm(courseReviewDraft(reviews, course.id, date));
    setModal('post-class');
  };

  const savePostClassReview = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!pendingReviewCourse || !reviewForm.date) return;
    const taskLines = reviewForm.tasks.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const review: PostClassReview = { id: createRecordId('review'), courseId: pendingReviewCourse.id, courseName: pendingReviewCourse.name, date: reviewForm.date, summary: reviewForm.summary.trim(), createdAt: new Date().toISOString() };
    const nextReviews = replaceCourseReview(reviews, review);
    const tasks = taskLines.length ? [...studyTasks, ...taskLines.map(title => ({
      id: createRecordId('task'), title, note: reviewForm.summary.trim(), source: pendingReviewCourse.name,
      courseKey: courseMaterialKey(pendingReviewCourse), status: 'inbox' as const, createdAt: new Date().toISOString(),
    }))] : undefined;
    if (!hydrated || completionSaveLock.current || saveError) return;
    completionSaveLock.current = true;
    try { await persistCore({ scope: 'review', patch: { reviews: nextReviews, ...(tasks && { tasks }) } }); }
    catch (error) { showNotice(error instanceof Error ? error.message : '课后总结尚未保存'); return; }
    finally { completionSaveLock.current = false; }
    setReviews(nextReviews);
    if (tasks) setStudyTasks(tasks);
    setPendingReviewCourse(null);
    setReviewForm({ date: '', summary: '', tasks: '' });
    setModal(null);
    showNotice(taskLines.length ? `总结已保存，${taskLines.length} 项任务进入待办` : '课后总结已保存');
  };

  const scheduleStudyTask = (task: StudyTask) => {
    if (!window.qishiDesktop) {
      setAiSchedulingTaskId(null);
      showNotice('请在桌面应用中使用已保存待办进行规划');
      return;
    }
    setAiSchedulingTaskId(task.id);
    capturedTaskId.current = task.id;
    taskReferenceUnclear.current = false;
    planningDialogue.current = null; setPlanningCanContinue(false);
    openAiWithPrompt(`请结合我后续的课程和个人日程，为这项任务安排一个合适的完成时间，并生成一项待确认日程：${task.title}。来源：${task.source}。补充信息：${task.note?.slice(0,400) || '无'}。`);
  };

  const openBatchCourseEdit = (course?: Course) => {
    if (!window.qishiDesktop?.previewCourseMetadata || !window.qishiDesktop.updateCourseMetadata) { showNotice('课程批量编辑需要更新后的桌面运行环境，请先安全重启'); return; }
    setCourseMetadataInitialName(course?.name ?? '');
    setModal('course-metadata');
  };
  const previewCourseMetadata = async (rules: CourseMetadataRules) => {
    await saveQueue.current;
    if (saveError) throw new Error('当前修改尚未保存，请先处理保存提示');
    const result = await window.qishiDesktop!.previewCourseMetadata(rules);
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  const applyBatchCourseEdit = async (preview: CourseMetadataPreview) => {
    if (courseMetadataLock.current) throw new Error('课程修改正在保存，请稍候');
    if (saveError) throw new Error('当前修改尚未保存，请先处理保存提示');
    courseMetadataLock.current = true; setCourseMetadataBusy(true);
    const pending = saveQueue.current.then(async () => {
      const result = await window.qishiDesktop!.updateCourseMetadata(preview);
      if (!result.ok) throw new Error(result.error);
      // Supersede queued snapshots carrying the old course names; the next full snapshot keeps current edits.
      dataEpoch.current += 1;
      calendarRevision.current = result.value.calendarRevision;
      flushSync(() => {
        setCourseEntries(result.value.courses);
        setSelectedCourse(current => current ? result.value.courses.find(course => course.id === current.id) ?? current : null);
      });
    });
    saveQueue.current = pending.catch(() => {});
    try { await pending; setModal(null); showNotice(`已保存 ${preview.changes.length} 条课程名称或教师修改`); }
    finally { courseMetadataLock.current = false; setCourseMetadataBusy(false); }
  };

  const makeBackup = (): QishiBackup => ({ schema: 'qishi.schedule', version: 1, exportedAt: new Date().toISOString(), events: customEvents, courses: courseEntries, milestones, picker: pickerLists, meals, nutritionGoals, materialCollections, reviews, tasks: studyTasks, workouts: linkedWorkouts, health: healthData, bodyProfile });

  const previewCourseImport = async (request: ImportRequest) => {
    await saveQueue.current;
    if (saveError) throw new Error('当前修改尚未保存，请先处理保存提示');
    return window.qishiDesktop!.courseImport!.preview(request);
  };
  const applyCourseImport = async (preview: ImportPreview, acceptConflicts: boolean) => {
    if (courseImportLock.current) throw new Error('课程正在保存，请稍候');
    if (saveError) throw new Error('当前修改尚未保存，请先处理保存提示');
    courseImportLock.current = true; setCourseImportBusy(true);
    const pending = saveQueue.current.then(async () => {
      const result = await window.qishiDesktop!.courseImport!.apply(preview, acceptConflicts);
      dataEpoch.current += 1;
      calendarRevision.current = result.calendarRevision;
      flushSync(() => {
        setCourseEntries(result.courses);
        setSelectedCourse(current => current ? result.courses.find(course => course.id === current.id) ?? current : null);
      });
    });
    saveQueue.current = pending.catch(() => {});
    try {
      await pending;
      const first = preview.changes[0]?.after;
      if (first) setWeekNumber(positionForDate(first.semesterStart || SEMESTER_START).week + first.activeWeeks[0] - 1);
      setView('week'); setModal(null); showNotice(`已导入 ${preview.changes.length} 条教学安排`);
    } finally { courseImportLock.current = false; setCourseImportBusy(false); }
  };

  const downloadBackup = (data: QishiBackup, name: string) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const prepareBackup = (raw: unknown) => {
    if (materialImportLock.current) throw new Error('资料库正在处理，请完成后重新导入备份');
    const fields = new Set<string>();
    const data = parseBackup(raw, fields);
    assertCoursesUnchanged(courseEntries, data.courses);
    backupToolsBasis.current = tools.snapshot;
    setBackupFields(fields);
    setPendingImport(data);
    return data;
  };

  const applyBackup = async (data: QishiBackup) => {
    if (materialImportLock.current) throw new Error('资料库正在处理，请完成后重新导入备份');
    if (backupImportLock.current) return;
    backupImportLock.current = true;
    setImportBusy(true);
    try {
      await saveQueue.current;
      if (saveError || !backupToolsBasis.current) throw new Error('请等待原数据保存并重新预览备份');
      const currentTools = await tools.refresh();
      const current = { ...makeBackup(), ...currentTools.values };
      assertCoursesUnchanged(courseEntries, data.courses);
      const importTools = { type: 'importTools', values: { milestones: data.milestones, picker: data.picker } } as const;
      const desktopTools = window.qishiDesktop?.personalTools;
      const importPatch = {
        profileGeneration: profileGeneration.current, expectedCalendarRevision: calendarRevision.current,
        baseTasks: studyTasks, baseReviews: reviews,
        baseWellness: { ...healthBasis.current },
        baseMaterialCollections: materialBasis.current,
        events: migrateLegacyWorkoutEvents(data.events, data.workouts), meals: data.meals,
        nutritionGoals: data.nutritionGoals,
        materialCollections: [...data.materialCollections, ...materialCollections.filter(collection => !data.materialCollections.some(item => item.id === collection.id))],
        reviews: data.reviews, tasks: data.tasks, workouts: data.workouts,
        health: data.health ? normalizeHealth(data.health) : structuredClone(defaultHealth),
        bodyProfile: data.bodyProfile ?? { age: '', height: '', weight: '', sex: 'male' as const, activity: '1.2', goal: 'maintain' as const, eligible: false },
      };
      if (window.qishiDesktop) {
        const snapshot = await window.qishiDesktop.backupData(current);
        if (!snapshot.ok) throw new Error('导入前备份失败，未修改现有数据');
      } else {
        downloadBackup(current, `persona-导入前备份-${shanghaiClock().date}.json`);
      }
      if (desktopTools) {
        const request = makeToolRequest(importTools, backupToolsBasis.current);
        const pending = saveQueue.current.then(async () => {
          const verifyBeforeRetry = async () => {
            dataEpoch.current++;
            setHydrated(false);
            await tools.refresh().catch(() => {});
            throw new Error('未能确认导入结果。请重新读取并核对当前档案，再决定是否重试');
          };
          const response = await desktopTools.importBackup(request, importPatch).catch(verifyBeforeRetry);
          if (!response.result.ok && response.result.error.code === 'OUTCOME_UNKNOWN') await verifyBeforeRetry();
          requireToolResult(response.result);
          calendarRevision.current = response.calendarRevision;
          if (window.qishiDesktop?.wellnessVersion) healthBasis.current = response.wellness ?? {};
        });
        saveQueue.current = pending.catch(() => {});
        await pending;
        dataEpoch.current++;
        await tools.refresh().catch(() => { /* The import is committed; the module can refresh on focus. */ });
      } else {
        await tools.send(importTools, backupToolsBasis.current);
      }
      setCustomEvents(importPatch.events);
      setMeals(data.meals);
      setNutritionGoals(data.nutritionGoals);
      setMaterialCollections(importPatch.materialCollections);
      materialBasis.current = importPatch.materialCollections;
      setReviews(data.reviews);
      setStudyTasks(data.tasks);
      setWorkouts(data.workouts);
      setHealthData(importPatch.health);
      setBodyProfile(importPatch.bodyProfile);
      setImportText('');
      setPendingImport(null);
      showNotice(window.qishiDesktop ? '数据已导入，原数据已保存到“文档/persona 备份”' : '数据已导入，原数据备份已下载');
    } finally {
      backupImportLock.current = false;
      setImportBusy(false);
    }
  };

  const saveScheduleFile = async (mode: '导出兼容日程' | '兼容格式备份') => {
    try {
      const desktop = window.qishiDesktop;
      const data = { ...makeBackup(), ...(await tools.refresh()).values };
      if (!desktop) {
        downloadBackup(data, `persona-日程-${shanghaiClock().date}.json`);
        showNotice('已发起下载，请核对浏览器下载记录');
        return;
      }
      const result = mode === '导出兼容日程'
        ? await desktop.exportData(data)
        : await desktop.backupData(data);
      if (result.canceled) return;
      if (!result.ok) throw new Error('未能保存文件');
      showNotice(mode === '导出兼容日程' ? '导出成功' : '已备份到“文档/persona 备份”');
    } catch (error) {
      const reason = error instanceof Error ? error.message : '无法读写文件';
      showNotice(`${mode}失败：${reason}。请检查数据大小、目录权限和磁盘空间后再次点击“${mode}”。`);
    }
  };
  const exportSchedule = () => saveScheduleFile('导出兼容日程');

  const importScheduleFile = async () => {
    if (!window.qishiDesktop) { showNotice('请将 JSON 内容粘贴到下方导入框'); return; }
    if (choosingBackup || backupImportLock.current) return;
    setChoosingBackup(true);
    setPendingImport(null);
    backupToolsBasis.current = null;
    try {
      const result = await window.qishiDesktop.importData();
      if (result.ok) { prepareBackup(result.data); showNotice('文件校验通过，请核对预览后确认导入'); }
    } catch (error) { showNotice(error instanceof Error ? error.message : '导入失败：文件格式不正确'); }
    finally { setChoosingBackup(false); }
  };

  const backupSchedule = () => saveScheduleFile('兼容格式备份');

  const backupPersonalOs = async () => {
    if (!window.qishiDesktop) { showNotice('数据库备份仅在桌面版可用'); return; }
    try {
      await saveQueue.current.catch(() => {});
      const result = await window.qishiDesktop.backupPersonalOs();
      if (result.ok) showNotice(saveError ? '已备份上次成功保存的数据；当前未保存修改不在备份中' : 'persona 数据库已备份。请单独备份资料文件');
    } catch (error) { showNotice(error instanceof Error ? error.message : '数据库备份失败'); }
  };

  const toggleStartup = async (enabled: boolean) => {
    if (!window.qishiDesktop) { showNotice('安装桌面版后可设置开机启动'); return; }
    setStartupBusy(true);
    try {
      const result = await window.qishiDesktop.setStartup(enabled);
      setOpenAtLogin(result.enabled);
      if (result.error) showNotice(`开机启动设置失败：${result.error}`);
      else if (result.enabled === enabled) showNotice(result.enabled ? '已开启开机启动' : '已关闭开机启动');
      else showNotice('系统没有保存开机启动设置，请把 persona 放到固定位置后重试');
    } catch (error) {
      showNotice(error instanceof Error ? error.message : '开机启动设置失败');
    } finally {
      setStartupBusy(false);
    }
  };

  const testAiConnection = async () => {
    const config = { endpoint: configForm.endpoint.trim(), apiKey: configForm.apiKey.trim(), model: configForm.model.trim() || aiDefaults.model };
    setConnectionStatus({ state: 'testing', message: '正在连接 DeepSeek…' });
    try {
      if (!config.endpoint) throw new Error('请先填写接口地址');
      if (config.endpoint.includes('api.deepseek.com') && !config.apiKey && !(isDesktop && aiConfig.hasApiKey && config.endpoint.replace(/\/+$/, '') === aiConfig.endpoint.replace(/\/+$/, ''))) throw new Error('请先填写 DeepSeek API Key');
      let result: { ok: boolean; model?: string; message?: string; error?: string };
      if (window.qishiDesktop) result = await window.qishiDesktop.testAi(config);
      else {
        const response = await fetch(config.endpoint.replace(/\/+$/, '').replace(/(?:\/chat\/completions)?$/, '/chat/completions'), { method: 'POST', headers: { 'Content-Type': 'application/json', ...(config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}) }, body: JSON.stringify({ model: config.model, messages: [{ role: 'user', content: '请只回复：连接成功' }], max_tokens: 12 }) });
        const body = await response.json() as { error?: { message?: string }; model?: string };
        result = response.ok ? { ok: true, model: body.model } : { ok: false, error: `${response.status}：${body.error?.message || '请求失败'}` };
      }
      setConnectionStatus(result.ok ? { state: 'ok', message: `基础连接成功 · ${result.model || config.model}。完整排程可能需要更长时间。` } : { state: 'error', message: result.error || '连接失败' });
    } catch (error) {
      setConnectionStatus({ state: 'error', message: error instanceof Error ? error.message : '连接失败' });
    }
  };

  const saveAiConfig = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const next = { endpoint: configForm.endpoint.trim(), apiKey: configForm.apiKey.trim(), model: configForm.model.trim() || aiDefaults.model };
    try {
      const saved: AiConfig = window.qishiDesktop ? await window.qishiDesktop.saveAiConfig(next) : next;
      if (knowledgeSession) providerRequest.current?.abort();
      setKnowledgeSession(null);
      setAiConfig(saved);
      setConfigForm(saved);
      if (!window.qishiDesktop) localStorage.setItem('qishi-ai-config', JSON.stringify(saved));
      setModal(null);
      showNotice(saved.endpoint ? (saved.endpoint.includes('api.deepseek.com') && !saved.apiKey && !saved.hasApiKey ? 'DeepSeek 已预设，请填写 API Key 后启用' : 'AI 接入设置已保存') : '已切换到本地模式');
    } catch {
      showNotice('AI 设置保存失败，请检查接口地址');
    }
  };

  const switchToLocalAi = async () => {
    const local = localAiDefault;
    if (window.qishiDesktop) await window.qishiDesktop.clearAiConfig();
    else localStorage.removeItem('qishi-ai-config');
    setConfigForm(local);
    if (knowledgeSession) providerRequest.current?.abort();
    setKnowledgeSession(null);
    setAiConfig(local);
    setModal(null);
    showNotice('已切换到本地模式');
  };

  const performTaskAction = async (kind: PendingTaskAction['kind'], input: string, target: StudyTask) => {
    if (kind === 'complete') {
      await toggleStudyTaskCompletion(target.id, true);
      setTaskCapture(null); setTaskCaptureError('');
      appendChatMessage(setChatMessages, { role: 'assistant', text: `“${target.title}”已完成，完成记录保留在任务板中。` });
    } else {
      const deadline = readTaskDeadlineRevision(input, new Date().toISOString());
      if (deadline.error || !deadline.dueAt) throw new Error(deadline.error || '请提供新的截止日期');
      const { title, note, source, courseKey, project, priority, estimatedMinutes } = target;
      setTaskCapture({ draft: normalizeTaskDraft({ title, note, source, courseKey, project, priority, estimatedMinutes, dueAt: deadline.dueAt }), editing: target, similar: [] });
      setTaskCaptureError('');
      appendChatMessage(setChatMessages, { role: 'assistant', text: `请核对“${target.title}”的新截止日期，保存后主页提醒会同步更新。` });
    }
    capturedTaskId.current = target.id;
    taskReferenceUnclear.current = false;
    setPendingTaskAction(null); setTaskActionError('');
  };
  const chooseTaskAction = async (candidate: StudyTask) => {
    if (!pendingTaskAction || taskCaptureLock.current || chatBusy) return;
    taskCaptureLock.current = true; setChatBusy(true); setTaskActionError('');
    try {
      const tasks = await readCaptureTasks();
      const current = tasks.find(task => task.id === candidate.id);
      if (!current || JSON.stringify(current) !== JSON.stringify(candidate)) throw new Error('任务已经变化，请重新发送请求核对');
      await performTaskAction(pendingTaskAction.kind, pendingTaskAction.input, current);
    } catch (error) { setTaskActionError(error instanceof Error ? error.message : '操作未保存，请重试'); }
    finally { taskCaptureLock.current = false; setChatBusy(false); }
  };

  const butler = useButler({
    config: aiConfig, available: isDesktop && aiReady && hydrated && !importBusy,
    profile: () => profileGeneration.current, blocked: () => backupImportLock.current,
    message: message => appendChatMessage(setChatMessages, message),
    ports: () => {
      const desktop = window.qishiDesktop!;
      return {
        model: createAgentModel(aiConfig, 'native'),
        knowledge: desktop.knowledge,
        readContext: registeredPlanningFacts(createDesktopContextReader({
          loadState: desktop.getPlanningCalendar ?? desktop.loadState, getPersonalModels: desktop.getPersonalModels,
        }, () => new Date().toISOString())),
        selectedTaskIds: aiSchedulingTaskId ? [aiSchedulingTaskId] : [],
        readMemoryContext: desktop.getPlanningMemoryContext,
        readReview: desktop.previewDailyReview,
        health: () => ({ shareHealth: healthData.preferences.shareHealth, workouts: linkedWorkouts, meals }),
      };
    },
  });

  const sendChat = (preset?: string, edit?: { turnId: string; text: string }) => {
    const desktop = window.qishiDesktop;
    if (butler.enabled && !preset && !edit) {
      if (!chatBusy && !proposalBusy && chatInput.trim()) {
        if (chatInput.trim().length > 6000) showNotice('请将单条消息控制在 6000 字以内。');
        else if (butler.send(chatInput)) {
          // Butler bypasses sendAssistantTurn, which normally invalidates an earlier day query.
          calendarPage.current = undefined;
          setChatInput('');
        } else showNotice('请稍后再发送，输入已保留。');
      }
      return;
    }
    if (preset) butler.leave();
    const session = preset ? null : knowledgeSession;
    if (edit && !session) return;
    const profile = profileGeneration.current;
    if (session && (!desktop?.knowledge?.knowledgeTool || !aiReady || !hydrated || backupImportLock.current)) {
      showNotice('请检查资料库和 AI 连接，或退出资料问答。');
      return;
    }
    return sendAssistantTurn({
      calendarPage,
      knowledgeTurn: session && desktop?.knowledge ? {
        session: session.id, knowledge: desktop.knowledge, edit: edit && { ...edit, inline: true },
        readChatMessages: () => latestChatMessages.current,
        isCurrent: () => profileGeneration.current === profile && !backupImportLock.current,
        model: createAgentModel(aiConfig, session.mode), onProgress: setKnowledgeProgress,
      } : undefined,
      chatInput, chatBusy, proposalBusy, chatMessages, setChatMessages,
      setChatInput, setChatBusy, characterReaction, providerRequest, setCanCancelProvider,
      planningDialogue, aiReady, planningContextStart, appendChatMessage, studyTasks,
      saveQueue, calendarRevision, readCaptureTasks, getAiScheduleSnapshot, annotations,
      taskCourses, taskReferenceUnclear, capturedTaskId, aiSchedulingTaskId, taskCapture,
      pendingTaskAction, batchActions, setAiSchedulingTaskId, setPendingTaskAction, acknowledgeCapturedTask,
      setTaskCapture, setTaskCaptureError, setTaskActionError, rejectBatch, stageActions,
      performTaskAction, hydrated, saveError, saveGeneration,
      setPlanningCanContinue,
      proposalLock, draftQueue, pendingProposalId, setBatchActions, setPendingProposalId,
      setProposalTaskDraft, setProposalOverlaps, pendingProposalBasis, setProposalError, aiNeedsKey,
      showNotice,
      desktop: desktop && { getPlanningMemoryContext: desktop.getPlanningMemoryContext, rejectPlanProposal: desktop.rejectPlanProposal },
      readFocusPreference: async () => {
        const memory = await desktop?.memory?.getSnapshot().catch(() => null);
        if (!memory?.ok || !memory.snapshot.enabled) return null;
        const item = memory.snapshot.memories.find(record => record.enabled && record.key === 'preferred_focus_minutes');
        const { generation, revision } = memory.snapshot;
        return item?.category === 'task_preference' && generation
          ? { minutes: item.value, basis: { generation, revision, preferenceId: item.id } } : null;
      },
      readDetail: async () => {
        const memory = await desktop?.memory?.getSnapshot().catch(() => null);
        return readResponseDetail(memory?.ok ? memory.snapshot : null);
      },
      refreshAgenda: async (revision, generation) => {
        if (!desktop) throw Error('档案暂不可用');
            const state = await desktop.loadState();
            if (generation !== saveGeneration.current || state.calendarRevision !== revision)
              throw new Error('读取期间数据有变化，请继续补充条件或重新生成');
            dataEpoch.current += 1;
            calendarRevision.current = state.calendarRevision!;
            setCourseEntries(state.courses!); setCustomEvents(state.events!);
            setAnnotations(state.annotations || []); setStudyTasks(state.tasks || []);
      },
      getAgentContext: clock => desktop ? registeredPlanningFacts(createDesktopContextReader({
        loadState: desktop.getPlanningCalendar ?? desktop.loadState, getPersonalModels: desktop.getPersonalModels,
      }, clock)) : null,
      requestJson: (prompt, system, signal) => requestAiJson(aiConfig, prompt, system, signal),
    }, preset);
  };

  useEffect(() => {
    localStorage.setItem('qishi-chat-draft', chatInput);
  }, [chatInput]);

  useEffect(() => {
    if (modal !== 'add' || editingEventId) return;
    const timer = window.setTimeout(() => setEventLibrary(localStorage.getItem('qishi-last-library') || ''), 0);
    return () => window.clearTimeout(timer);
  }, [modal, editingEventId]);

  useEffect(() => {
    if (modal === 'add') return;
    const timer = window.setTimeout(() => setQuickHint(''), 0);
    return () => window.clearTimeout(timer);
  }, [modal]);

  const toggleEventCompletion = async (event: CustomEvent) => {
    const current = customEvents.find((item) => item.id === event.id);
    if (!current || completionSaveLock.current) return;
    if (saveError) { showNotice('当前修改尚未保存，请先处理保存提示'); return; }
    const updated = { ...current, completed: !current.completed };
    const nextEvents = customEvents.map((item) => item.id === updated.id ? updated : item);
    completionSaveLock.current = true;
    dataEpoch.current += 1;
    try {
      await persistCore({ scope: 'calendar', patch: { events: nextEvents } });
      dataEpoch.current += 1;
      setCustomEvents((items) => items.map((item) => item.id === updated.id ? { ...item, completed: updated.completed } : item));
      setSelectedCustom((item) => item?.id === updated.id ? { ...item, completed: updated.completed } : item);
      showNotice(updated.completed ? '完成一项！今天又前进了一步 ✨' : '已恢复为进行中');
      if (updated.completed) characterReaction.scheduleCompleted();
    } catch (error) {
      dataEpoch.current += 1;
      setSaveRetry((value) => value + 1);
      showNotice(`日程完成状态保存失败，未更新完成状态：${error instanceof Error ? error.message : '存储不可用'}`);
    } finally {
      completionSaveLock.current = false;
    }
  };
  const toggleStudyTaskCompletion = async (taskId: string, completeOnly = false) => {
    if (completionSaveLock.current || saveError) throw new Error('当前修改正在保存或尚未可靠保存，请稍后重试');
    completionSaveLock.current = true;
    dataEpoch.current += 1;
    try {
      const tasks = await readCaptureTasks();
      const transition = changeTaskCompletion(tasks, taskId, new Date(), completeOnly);
      if (!transition) return;
      const { completed, tasks: nextTasks } = transition;
      await persistCore({ scope: 'tasks', patch: { tasks: nextTasks } });
      dataEpoch.current += 1;
      setStudyTasks(nextTasks);
      if (completed) characterReaction.taskCommitted();
    } catch (error) {
      dataEpoch.current += 1;
      setSaveRetry((value) => value + 1);
      showNotice(`任务完成状态保存失败，未更新完成状态：${error instanceof Error ? error.message : '存储不可用'}`);
      throw error;
    } finally {
      completionSaveLock.current = false;
    }
  };
  const completeEvent = () => { if (selectedCustom) toggleEventCompletion(selectedCustom); };
  const todayTasks = customEvents.filter((item) => eventOnDate(item, todayIso)).sort((a, b) => customStart(a).localeCompare(customStart(b)));
  const taskStatus = (item: CustomEvent) => item.completed ? '已完成' : interval(item).end <= now.getTime() ? '未按时完成' : '待完成';
  const [rescheduleCandidate, setRescheduleCandidate] = useState<CustomEvent | null>(null);
  const quickReschedule = (item: CustomEvent) => {
    if (interval(item).endDate !== interval(item).date) {
      setEditingEventId(item.id); setEventForm({ title: item.title, note: item.note, date: interval(item).date, endDate: interval(item).endDate, startTime: customStart(item), endTime: item.endTime || '' });
      setEventLibrary(item.materialCollectionId || ''); setRescheduleCandidate(null); setModal('add'); showNotice('请核对跨日行程的完整起止日期'); return;
    }
    const duration = Math.max(5, Math.min(1439, timeMinutes(item.endTime || '') - timeMinutes(customStart(item)) || 30));
    let start = Math.ceil(nowMinutes / 5) * 5;
    const busy = todayFocusItems.filter((entry) => entry.id !== item.id).sort((a, b) => a.start - b.start);
    for (const entry of busy) { if (start < entry.end && start + duration > entry.start) start = entry.end; }
    if (start + duration > 1439) { showNotice('今天没有足够的空闲，请在编辑窗口选择其他日期'); setSelectedCustom(item); setEditingEventId(item.id); setEventForm({ title: item.title, note: item.note, date: item.date || todayIso, startTime: customStart(item), endTime: item.endTime || '23:59' }); }
    else { setEditingEventId(item.id); setEventForm({ title: item.title, note: item.note, date: todayIso, startTime: formatMinutes(start), endTime: formatMinutes(start + duration) }); }
    setEventLibrary(item.materialCollectionId || ''); setRescheduleCandidate(null); setModal('add');
  };
  const finishExpiredRest = useEffectEvent(() => {
    if (completionSaveLock.current || saveError) return;
    const expires = (item: CustomEvent) => !item.completed && isRestEvent(item) && item.endTime && interval(item).end <= now.getTime();
    if (customEvents.some(expires)) {
      void commitEventChanges(customEvents.map(item => expires(item) ? { ...item, completed: true } : item))
        .catch(() => showNotice('休息日程尚未完成同步，请核对保存状态'));
    }
  });
  useEffect(() => {
    if (hydrated) finishExpiredRest();
  }, [customEvents, nowMinutes, hydrated]);

  function getAiScheduleSnapshot() {
    return {
      courses: courseEntries.map((course) => ({ ...course, fallbackEnd: slotRange(course.row, course.span).slice(-5) })),
      events: customEvents.map((item) => ({ id: item.id, title: item.title, date: item.date || dateForWeekDay(item.week, item.day), startTime: customStart(item), endTime: item.endTime || slotRange(item.row).slice(-5), endDate: item.endDate, completed: item.completed, fixed: item.fixed })),
    };
  }

  const stageActions = async (actions: PlanAction[], expectedRevision?: number, taskId = aiSchedulingTaskId, basis?: AgentProposalBasis, newTask?:TaskDraft, previousRetired = false) => {
    await saveQueue.current;
    await draftQueue.current.catch(() => {});
    setProposalError('');
    setProposalOverlaps(null);
    let stagedId: string | undefined;
    if (window.qishiDesktop) {
      if (saveError) throw new Error('当前修改尚未保存，请先处理保存提示');
      const proposal = await window.qishiDesktop.createPlanProposal(actions, taskId, expectedRevision ?? calendarRevision.current, basis, newTask);
      if (pendingProposalId && !previousRetired) await window.qishiDesktop.rejectPlanProposal(pendingProposalId);
      setPendingProposalId(proposal.id);
      stagedId = proposal.id;
    }
    pendingProposalBasis.current = basis;
    setProposalTaskDraft(newTask??null);
    setBatchActions(actions);
    return stagedId;
  };

  useEffect(() => {
    if (!hydrated || proposalBusy) return;
    const timer = window.setTimeout(() => {
      if (proposalLock.current) return;
      if (!window.qishiDesktop) {
        try { localStorage.setItem('qishi-plan-draft', JSON.stringify(batchActions)); } catch { setProposalError('草案保存失败，请检查本地存储'); }
      } else if (pendingProposalId && batchActions.every((action) => action.title.trim())) {
        const desktop = window.qishiDesktop;
        draftQueue.current = draftQueue.current.catch(() => {}).then(() => desktop.updatePlanProposal(pendingProposalId, batchActions));
        void draftQueue.current.catch((error: unknown) => setProposalError(error instanceof Error ? error.message : '草案保存失败'));
      }
    }, 400);
    return () => window.clearTimeout(timer);
  }, [batchActions, pendingProposalId, hydrated, proposalBusy]);

  const rejectBatch = async () => {
    if (proposalLock.current) return false;
    proposalLock.current = true; setProposalBusy(true);
    try {
      await draftQueue.current.catch(() => {});
      if (window.qishiDesktop && pendingProposalId) await window.qishiDesktop.rejectPlanProposal(pendingProposalId);
      setBatchActions([]); setPendingProposalId(null); setAiSchedulingTaskId(null); setProposalError(''); setModal(null);
      setProposalTaskDraft(null);
      setProposalOverlaps(null);
      planningDialogue.current = null; planningContextStart.current = chatMessages.length; setPlanningCanContinue(false);
      pendingProposalBasis.current = undefined;
      if (!window.qishiDesktop) localStorage.removeItem('qishi-plan-draft');
      return true;
    } catch (error) { setProposalError(error instanceof Error ? error.message : '取消草案失败'); return false; }
    finally { proposalLock.current = false; setProposalBusy(false); }
  };

  const confirmBatch = async (indices: number[], overlapConfirmation?: ProposalOverlapConfirmation) => {
    if (proposalLock.current || !indices.length) return;
    const feedback = characterReaction.captureScheduleSave();
    proposalLock.current = true; setProposalBusy(true); setProposalError('');
    try {
      await draftQueue.current.catch(() => {});
      const desktop = window.qishiDesktop;
      if (planningDialogue.current?.draft?.status === 'invalid' || proposalFeedback(proposalError)?.invalid) throw new Error('草案已失效，原要求仍保留。请补充新的条件或回复“重新生成”，重新核对后再确认。');
      if (saveError) throw new Error('当前修改尚未保存，请先处理保存提示');
      const deadline = planningDialogue.current?.dueAt;
      if (deadline && indices.some(index => batchActions[index].type === 'upsert' && interval(batchActions[index]).end > Date.parse(deadline)))
        throw new Error('安排超出这次明确的截止时间，请调整草案时间或在对话中修改截止要求。');
      const apply = async () => {
        if (desktop) {
          const proposal = pendingProposalId ? await desktop.updatePlanProposal(pendingProposalId, batchActions) : await desktop.createPlanProposal(batchActions, aiSchedulingTaskId, calendarRevision.current, undefined, proposalTaskDraft);
          const preview = await desktop.previewPlanProposal(proposal.id, indices);
          if (preview.conflicts.length && !overlapConfirmation) {
            setPendingProposalId(proposal.id);
            return { remaining: batchActions, savedCount: 0, review: preview };
          }
          const applied = await desktop.applyPlanProposal(proposal.id, indices, pendingProposalBasis.current, overlapConfirmation);
          dataEpoch.current += 1;
          calendarRevision.current = applied.revision;
          if (applied.workouts && applied.workoutVersion) { setWorkouts(applied.workouts); healthBasis.current.workouts = applied.workoutVersion; }
          setCustomEvents(applied.events); setAnnotations(applied.annotations); setBatchActions(applied.remainingActions);
          if(applied.tasks) setStudyTasks(applied.tasks);
          setPendingProposalId(applied.remainingActions.length ? proposal.id : null);
          return { remaining: applied.remainingActions, savedCount: proposal.actions.length - applied.remainingActions.length };
        }
        const result = planChanges(indices.map((index) => batchActions[index]), { courses: courseEntries, events: customEvents, annotations });
        const remaining = batchActions.filter((_, index) => !indices.includes(index));
        // A single local commit keeps annotation and event changes together in the web fallback.
        localStorage.setItem('qishi-calendar-commit', JSON.stringify({ events: result.events, annotations: result.annotations, remaining }));
        dataEpoch.current += 1;
        setCustomEvents(result.events); setAnnotations(result.annotations); setBatchActions(remaining);
        return { remaining, savedCount: batchActions.length - remaining.length };
      };
      const pending = saveQueue.current.then(apply);
      saveQueue.current = pending.catch(() => {});
      const { remaining, savedCount, review } = await pending;
      if (review) { setProposalOverlaps(review); return; }
      setProposalOverlaps(null);
      if (savedCount > 0) feedback.committed();
      if (!remaining.length) { setModal(null); setAiSchedulingTaskId(null);setProposalTaskDraft(null); pendingProposalBasis.current = undefined; planningDialogue.current = null; setPlanningCanContinue(false); }
      showNotice(`已保存 ${indices.length} 项${remaining.length ? '，其余草案继续保留' : ''}`);
      appendChatMessage(setChatMessages, { role: 'assistant', text: `已保存 ${indices.length} 项安排${remaining.length ? '，其余草案等待补充或确认。' : '。'}` });
    } catch (error) {
      setProposalOverlaps(null);
      const message = error instanceof Error ? error.message : '保存失败，请重试';
      if (proposalFeedback(message)?.invalid) planningDialogue.current = invalidatePlanningDraft(planningDialogue.current);
      setProposalError(message);
      feedback.failed();
    }
    finally { proposalLock.current = false; setProposalBusy(false); }
  };

  const knowledgeApi = isDesktop && typeof window !== 'undefined' ? window.qishiDesktop?.knowledge : undefined;
  const questionContent = (message: ChatMessage) => {
    const turnId = message.knowledgeTurnId;
    return <>
      {turnId && knowledgeSession && message.knowledgeSession === knowledgeSession.id
        ? <KnowledgeQuestion text={message.text} busy={chatBusy || proposalBusy}
          onResend={text => void sendChat(undefined, { turnId, text })} />
        : <p>{message.text}</p>}
      {message.knowledgeStopped && <small className="knowledge-stopped">已停止生成</small>}
    </>;
  };
  const generationControl = canCancelProvider && (knowledgeSession
    ? <Button onClick={() => providerRequest.current?.abort('stop-generation')}>停止生成</Button>
    : <Button onClick={() => providerRequest.current?.abort()}>取消请求</Button>);
  const knowledgeControls = knowledgeApi?.knowledgeTool && (aiReady
    ? <KnowledgeControls provider={importProvider} endpoint={aiConfig.endpoint} model={aiConfig.model} busy={chatBusy || proposalBusy}
        value={knowledgeSession} onChange={setKnowledgeSession} />
    : <button type="button" className="knowledge-trigger" onClick={() => setModal('config')}>连接 AI 后问资料</button>);
  const openButlerProposal = async (runId: string) => {
    if (chatBusy || proposalBusy || proposalLock.current || batchActions.length || pendingProposalId || taskCapture || pendingTaskAction) {
      showNotice('请先处理当前对话或草案。');
      return;
    }
    proposalLock.current = true;
    setProposalBusy(true);
    try {
      const offered = await butler.offerProposal(runId, async ({ input, basis }) => {
        await stageActions(input.actions, input.expectedRevision, input.taskId, basis, input.newTask);
        setAiSchedulingTaskId(input.taskId);
      });
      if (!offered) showNotice('草案或授权已变化，请先在任务卡上清理失效草案，再重新安排。');
    } catch {
      showNotice('暂存失败，请核对日程后重新安排。');
    } finally {
      proposalLock.current = false;
      setProposalBusy(false);
    }
  };
  const assistantModes = <div className="assistant-modes">
    {isDesktop && aiReady && !knowledgeSession && <ButlerPanel {...butler.panel}
      disabled={!hydrated || importBusy || chatBusy || proposalBusy} knowledgeApi={knowledgeApi}
      onProposal={runId => void openButlerProposal(runId)} />}
    {!butler.enabled && knowledgeControls}
  </div>;
  const proposalCards = batchActions.length > 0 && <PlanProposalCards key={pendingProposalId || 'local'} actions={batchActions} newTask={proposalTaskDraft} courses={courseEntries} busy={proposalBusy || chatBusy} error={proposalError} canContinue={planningCanContinue} overlaps={proposalOverlaps} onDismissOverlaps={() => setProposalOverlaps(null)} onChange={(actions) => { setProposalOverlaps(null); if (!actions.length) { void rejectBatch(); return; } planningDialogue.current = reflectPlanningDraft(planningDialogue.current, actions); setBatchActions(actions); setProposalError(error => proposalFeedback(error)?.invalid ? error : ''); }} onConfirm={confirmBatch} onCancel={() => void rejectBatch()} />;
  const taskCaptureCard = <>
    {pendingTaskAction && <TaskActionChoice value={pendingTaskAction} busy={chatBusy || proposalBusy} error={taskActionError} onChoose={chooseTaskAction} onCancel={() => { setPendingTaskAction(null); setTaskActionError(''); appendChatMessage(setChatMessages, { role: 'assistant', text: '已取消本次任务操作。' }); }} />}
    {taskCapture && <TaskCaptureCard value={taskCapture} courses={taskCourses} busy={chatBusy || proposalBusy} error={taskCaptureError} onChange={value => { setTaskCapture(value); setTaskCaptureError(''); }} onSave={confirmTaskCapture} onChoose={task => acknowledgeCapturedTask(task)} onCancel={() => { setTaskCapture(null); setTaskCaptureError(''); appendChatMessage(setChatMessages, { role: 'assistant', text: '已取消本次任务登记，没有写入任务。' }); }} />}
  </>;
  const editHoliday = async (annotation?: HolidayAnnotation, revoke = false) => {
    try {
      await stageActions([...batchActions, { type: revoke ? 'remove_holiday' : 'holiday', ...(annotation ? { id: annotation.id } : {}), title: annotation?.title || '假期', date: annotation?.date || todayIso, endDate: annotation?.endDate || todayIso, startTime: '', endTime: '', courseIds: annotation?.courseIds || [], note: annotation?.note || '' }]);
      setModal('batch-schedule');
    } catch (error) { showNotice(error instanceof Error ? error.message : '准备草案失败'); }
  };

  const librarySelect = <label className="schedule-library-select">关联资料库<select aria-label="日程资料库" value={eventLibrary} onChange={(event) => setEventLibrary(event.target.value)}><option value="">不关联资料库</option>{materialCollections.map((collection) => <option key={collection.id} value={collection.id}>{collection.name}</option>)}</select></label>;

  const healthRequest: AiJsonRequest | undefined = aiReady ? (prompt) => requestAiJson(aiConfig, prompt) : undefined;
  const openTaskDetails = (taskId: string) => { capturedTaskId.current = taskId; taskReferenceUnclear.current = false; setTaskBoardFilter('all'); setFocusedTaskId(taskId); setModal('todos'); };
  const openCountdown = (item: CountdownItem) => {
    if (item.kind === 'task') openTaskDetails(item.id);
    if (item.kind === 'event') { const source = customEvents.find(event => event.id === item.id); if (source) openCustom(source); }
    if (item.kind === 'milestone') { setMilestoneSelection(item.id); setModal('milestones'); }
  };
  const countdownCard = <ImportantDatesSlot source={countdownSource} clock={{ now: () => now }} onOpen={openCountdown} onManage={() => { setMilestoneSelection(undefined); setModal('milestones'); }} />;
  const saveActualWorkout = async (record: WorkoutSession) => {
    const next = saveWorkoutRecord(linkedWorkouts, record);
    await persistCompletionPatch({ workouts: next });
    dataEpoch.current += 1;
    setWorkouts(next);
  };
  const deleteActualWorkout = async (id: string) => {
    const next = deleteWorkoutRecord(linkedWorkouts, id);
    await persistCompletionPatch({ workouts: next });
    dataEpoch.current += 1;
    setWorkouts(next);
  };
  const openMealsForDate = (date = todayIso) => {
    setMealForm(form => ({ ...form, date })); setModal('meals');
  };
  const updateHealthData = async (next: HealthData) => {
    const health = { ...next, advice: next.preferences !== healthData.preferences || next.recovery !== healthData.recovery ? next.advice.filter(item => item.date !== todayIso) : next.advice };
    if (!window.qishiDesktop || window.qishiDesktop.wellnessVersion) await persistCore({ scope: 'fitness', patch: { health } });
    setHealthData(health);
  };
  const saveHealthWorkout = async (raw: WorkoutSession, place: boolean) => {
    if (!hydrated || completionSaveLock.current || saveError) return false;
    completionSaveLock.current = true;
    try {
      const { workouts, events, health, terminal } = prepareTraining(raw, place, linkedWorkouts, customEvents, healthData, healthBlocks, positionForDate, () => createRecordId('event'));
      if (events) await persistCore({ scope: 'training', patch: { events, workouts, health } });
      else await persistCompletionPatch({ workouts, health });
      setWorkouts(workouts);
      setHealthData(health);
      if (events) setCustomEvents(events);
      showNotice(terminal ? '训练结果已保存，日程状态已同步' : place ? '训练和日程已同步保存' : '训练进度已保存');
    } catch (error) {
      showNotice(error instanceof Error ? error.message : '训练尚未保存');
      return false;
    } finally { completionSaveLock.current = false; }
    return true;
  };

  const openAiWithPrompt = (prompt = '') => {
    if (prompt) { setKnowledgeSession(null); butler.leave(); }
    if (prompt) setChatInput((draft) => draft ? `${draft}\n\n${prompt}` : prompt);
    setModal(null);
    setView('ai');
  };

  const beforePrepareSuggestion = async () => {
    await saveQueue.current;
    if (!hydrated || saveError) throw new Error('当前数据尚未可靠保存，请稍后再试。');
  };
  const onPrepareSuggestion = (draft: ProactivePlanningDraft) => {
    setAiSchedulingTaskId(draft.taskId);
    // Reuse the existing input handoff: preserve any text entered while IPC was pending.
    openAiWithPrompt(draft.prompt);
  };

  const exportWeek = async () => {
    const startDate = dateForWeekDay(weekNumber, 1);
    const endDate = dateForWeekDay(weekNumber, 7);
    try {
      const selected = queryCalendar({
        revision: calendarRevision.current, courses: courseEntries, events: customEvents, annotations,
      }, { startDate, endDate });
      const { count, content } = weekIcs(selected, courseEntries);
      if (!count) { showNotice(`${startDate} 至 ${endDate} 没有可导出的安排`); return; }
      if (!window.confirm(`导出 ${startDate} 至 ${endDate} 的 ${count} 项安排？包含标题和上课地点，排除请假课程和私人备注。`)) return;
      if (window.qishiDesktop?.saveWeekCalendar) {
        if (await window.qishiDesktop.saveWeekCalendar(startDate, content)) showNotice('已保存本周日历');
        return;
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }));
      link.download = `persona-周日历-${startDate}.ics`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch { showNotice('日历导出失败，请核对日程时间和保存目录后重试。'); }
  };

  const changeWeek = (delta: number) => {
    const starts = courseSemesters.map(item => positionForDate(item.start).week);
    setWeekNumber((week) => Math.max(Math.min(1, livePosition.week, ...starts), Math.min(Math.max(semester.weeks, livePosition.week, ...starts.map(start => start + 29)), week + delta)));
  };

  const devRestart = useDeveloperRestart(() => ({
    aiBusy: chatBusy || butler.active || nutritionBusy || connectionStatus.state === 'testing',
    proposalPending: batchActions.length > 0 || Boolean(pendingProposalId) || proposalBusy || proposalLock.current,
    editorOpen: Boolean(shownModal),
    // Closed dialogs can retain local drafts. R.2 conservatively protects those as well.
    unsavedInput: Boolean(taskCapture || pendingTaskAction || newCollectionName.trim() || taskDraftDirty || eventForm.title.trim() || eventForm.note.trim() ||
      quickText.trim() || subfolderName.trim() || importText.trim() ||
      toolsDirty || reviewForm.summary.trim() || reviewForm.tasks.trim() ||
      mealForm.foods.trim() || mealForm.protein.trim() || mealForm.carbs.trim() || mealForm.fat.trim() || mealForm.calories.trim() ||
      configForm.endpoint !== aiConfig.endpoint || configForm.model !== aiConfig.model || configForm.apiKey !== aiConfig.apiKey),
    operationBusy: importBusy || materialImportBusy || materialImportLock.current || startupBusy ||
      completionSaveLock.current || courseMetadataBusy || courseMetadataLock.current || courseImportBusy || courseImportLock.current || pomodoroRunning,
    loaded: hydrated,
    saveFailed: Boolean(saveError || proposalError),
    chatDraft: chatInput,
    queues: [saveQueue.current, draftQueue.current],
  }));

  const onSearchShortcutKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'k') {
      const action = resolveSearchShortcutAction({
        modal,
        locked: devRestart.locked || courseImportLock.current || courseMetadataLock.current || importBusy || backupImportLock.current,
      });
      if (action === 'ignore') return;
      event.preventDefault();
      if (!event.repeat) setModal(action === 'open' ? 'search' : null);
    }
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => onSearchShortcutKeyDown(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className={`desktop-frame ${devRestart.enabled ? 'with-dev-tools' : ''}`}>
    <main inert={devRestart.locked || undefined} className={`app-shell ${view === 'day' ? 'focus-home' : ''}`}>
      {saveError && <div className="save-error" role="alert"><span>{saveError}</span><button onClick={() => setSaveRetry((value) => value + 1)}>重试保存</button><button onClick={() => setModal('data')}>导出备份</button></div>}
      <aside className="sidebar">
        <div className="brand" role="img" aria-label="persona">
          <span className="brand-mark" aria-hidden="true" />
          <span className="brand-name">persona</span>
        </div>
        <nav className="primary-nav" aria-label="主导航">
          <div className="nav-group"><small>计划</small><div className="nav-grid">
            <button className={`nav-item ${view === 'day' ? 'active' : ''}`} aria-label="今日安排" onClick={() => setView('day')}><Clock3 size={21} /><span>今日</span></button>
            <button className={`nav-item ${view === 'week' ? 'active' : ''}`} aria-label="周课表" onClick={() => setView('week')}><CalendarDays size={21} /><span>课表</span></button>
            <button className={`nav-item ${view === 'agenda' ? 'active' : ''}`} aria-label="当日安排" onClick={() => setView('agenda')}><CalendarClock size={21} /><span>日程</span></button>
            <button className="nav-item" aria-label="任务" onClick={() => setModal('todos')}><ListTodo size={21} /><span>任务</span></button>
            <button className="nav-item" aria-label="待办" onClick={() => setModal('todos')}><ClipboardCheck size={21} /><span>待办</span></button>
            <button className="nav-item" aria-label={importantDatesNavigation.label} onClick={() => { setMilestoneSelection(undefined); setModal('milestones'); }}><CalendarClock size={21} /><span>{importantDatesNavigation.title}</span></button>
            <button className="nav-item" aria-label="番茄钟" onClick={() => setModal('pomodoro')}><TimerReset size={21} /><span>番茄钟</span></button>
          </div></div>
          <div className="nav-group"><small>生活</small><div className="nav-grid">
            <button className="nav-item" aria-label="饮食与营养" onClick={() => setModal('meals')}><Utensils size={21} /><span>饮食</span></button>
            <button className="nav-item" aria-label={pickerNavigation.label} onClick={() => setModal('picker')}><Dices size={21} /><span>{pickerNavigation.title}</span></button>
            <button className={`nav-item ${view === 'health' ? 'active' : ''}`} aria-label="健身计划" onClick={() => { setHealthWorkoutId(undefined); setView('health'); }}><Dumbbell size={21} /><span>健身</span></button>
          </div></div>
          <div className="nav-group"><small>智能</small><div className="nav-grid">
            <button className={`nav-item ${view === 'ai' ? 'active' : ''}`} aria-label="AI 助理" onClick={() => openAiWithPrompt()}><Sparkles size={21} /><span>AI</span></button>
            <button className="nav-item" aria-label="主动建议" onClick={() => setModal('suggestions')}><Layers3 size={21} /><span>建议</span></button>
            <button className={`nav-item ${view === 'review' ? 'active' : ''}`} aria-label="每日复盘" onClick={() => setView('review')}><FileText size={21} /><span>复盘</span></button>
            {batchActions.length > 0 && <button className="nav-item" aria-label="待确认 AI 日程草案" onClick={() => setModal('batch-schedule')}><Layers3 size={21} /><span>草案</span></button>}
            <button className={`nav-item ${view === 'materials' ? 'active' : ''}`} aria-label="资料库" onClick={() => setView('materials')}><Archive size={21} /><span>资料</span></button>
          </div></div>
          {standaloneEntries.map(entry => entry.navigation.map(link => <button key={link.id} className={`nav-item ${view === link.route ? 'active' : ''}`} aria-label={link.label} onClick={() => setView(link.route)}><Layers3 size={21} /><span>{link.title}</span></button>))}
        </nav>
        <div className="nav-bottom-group"><button className="nav-item" aria-label="数据与备份" title="数据与备份" onClick={() => setModal('data')}><Download size={21} /><span>数据</span></button><button className="nav-item settings-entry" aria-label="设置" title="设置 · 外观与偏好" onClick={() => setModal('config')}><Settings size={21} /><span>设置</span></button></div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div>
            <p className="eyebrow">{view === 'materials' ? '本地资料文件 · 自由分类' : viewedSemester?.name || '个人课程与日程'}</p>
            <div className="month-row">
              <h1>{standalonePage ? standalonePage.title : view === 'review' ? '每日复盘' : view === 'health' ? '健康与训练' : view === 'ai' ? 'persona AI' : view === 'materials' ? '资料库' : view === 'day' ? `${Number(todayIso.slice(5, 7))}月${Number(todayIso.slice(8, 10))}日` : view === 'agenda' ? `${weekDates[selectedDay - 1].month}月${weekDates[selectedDay - 1].date}日` : monthLabel}</h1>
              {!standalonePage && view !== 'day' && view !== 'materials' && view !== 'ai' && view !== 'health' && view !== 'review' && <><span className="week-pill">第 {viewedWeek} 周</span><button className="icon-btn" aria-label="上一周" onClick={() => changeWeek(-1)}><ChevronLeft size={18} /></button><button className="icon-btn" aria-label="下一周" onClick={() => changeWeek(1)}><ChevronRight size={18} /></button><button className="today-btn" onClick={() => { setWeekNumber(livePosition.week); setSelectedDay(livePosition.day); setView('day'); }}>回到今天</button></>}
            </div>
          </div>
        </header>

        <div className="content-grid">
          <section className="calendar-panel" aria-label="本周课表">
            {!standalonePage && <div className="calendar-toolbar">
              <div className="view-tabs" role="tablist" aria-label="日程视图">
                {([['day', '专注'], ['agenda', '当日安排'], ['week', '周课表'], ['list', '全部清单'], ['materials', '资料库'], ['ai', 'AI 对话'], ['review', '每日复盘']] as const).map(([value, label]) => (
                  <button key={value} className={view === value ? 'active' : ''} role="tab" aria-selected={view === value} onClick={() => setView(value)}>{label}</button>
                ))}
              </div>
              <div className="toolbar-actions">
                {view === 'week' && <button className="batch-course-btn" disabled={!hydrated} onClick={() => void exportWeek()}><Download size={17} />导出本周 ICS</button>}
                {['week', 'list', 'day'].includes(view) && <button className="batch-course-btn" disabled={!hydrated || courseImportBusy} onClick={() => { if (!window.qishiDesktop?.courseImport) { showNotice('请在更新后的桌面应用中导入课程表'); return; } setModal('course-import'); }}><Upload size={17} />导入课程表</button>}{['week', 'list'].includes(view) && courseSemesters.length > 0 && <select aria-label="跳转学期" value="" onChange={event => setWeekNumber(positionForDate(event.target.value).week)}><option value="" disabled>跳转学期</option>{courseSemesters.map(item => <option key={item.start} value={item.start}>{item.name}</option>)}</select>}{['week', 'list'].includes(view) && <button className="batch-course-btn course-metadata-entry" disabled={!hydrated || courseMetadataBusy} onClick={() => openBatchCourseEdit()}><Layers3 size={17} />批量修改课程</button>}{['week', 'day', 'agenda', 'list'].includes(view) && <button className="batch-course-btn" onClick={() => setModal('holidays')}>假期标注</button>}{view === 'materials' ? libraryMode === 'indexed' ? null : <button className="add-btn" onClick={() => void addCourseMaterials(activeMaterialCourse)} disabled={!activeMaterialCourse}><FolderOpen size={17} />添加到当前分类</button> : <button className="add-btn" onClick={() => { setEditingEventId(null); setEventForm({ title: '', note: '', date: dateForWeekDay(weekNumber, selectedDay), startTime: '09:00', endTime: '10:00' }); setModal('add'); }}><Plus size={17} />安排时间</button>}</div>
            </div>}
            {standalonePage && <standalonePage.Slot />}

            {view === 'health' && <HealthPanel key={healthWorkoutId || 'overview'} input={{ now, blocks: healthBlocks, workouts: linkedWorkouts, meals: meals.map(({ id, date, calories, protein, carbs, fat }) => ({ id, date, calories, protein, carbs, fat })), base: nutritionGoals, health: healthData, profile: { goal: bodyProfile.goal, eligible: bodyProfile.eligible, age: bodyProfile.age, activity: bodyProfile.activity } }} request={healthRequest} initialWorkoutId={healthWorkoutId} onSave={saveHealthWorkout} onRecordSave={saveActualWorkout} onRecordDelete={deleteActualWorkout} onHealth={updateHealthData} onMeal={openMealsForDate} />}
            {view === 'review' && <DailyReviewPanel today={todayIso} desktop={window.qishiDesktop} ai={aiReady ? aiConfig : undefined} />}
            {view === 'ai' && <section className="ai-page">
              <header><span>{butler.enabled ? '管家可并行处理多项任务，关闭应用后仅保留聊天记录' : knowledgeSession ? '资料问答保存在本机，点击回答下方的引用可查看原文' : '对话保存在本机，请求包含相关事项名称和时段'}</span>
                <button type="button" aria-expanded={!characterCollapsed} onClick={toggleCharacterPane}>
                  {characterCollapsed ? '展开角色栏' : '折叠角色栏'}
                </button>
                <CharacterDisplayOptions {...characterDisplay}><Button variant="outline" onClick={() => setModal('config')}><Settings />连接设置</Button></CharacterDisplayOptions></header>
              <div className={characterCollapsed ? "ai-body is-collapsed" : "ai-body"}>
                <CharacterPane source={characterSource} ambientEnabled={characterDisplay.ambientEnabled}
                  onEnter={characterReaction.hover} onLeave={characterReaction.leave} onInteract={characterReaction.interact} />
                <div ref={conversationPane} className="ai-conversation-pane">
                  {isInitialChat && !butler.enabled && !knowledgeSession && !chatBusy && !proposalBusy && batchActions.length === 0 ? <AiEmptyState onPromptSelect={setChatInput}
                    suggestionPreview={<SuggestionPreview api={typeof window !== 'undefined' ? window.qishiDesktop?.proactive : undefined}
                      refreshKey={shownModal} canStart={hydrated && !saveError && !chatBusy && !proposalBusy && !pendingProposalId && batchActions.length === 0 && !chatInput.trim() && !shownModal}
                      beforePrepare={beforePrepareSuggestion} onPrepare={onPrepareSuggestion} onOpenCenter={() => setModal('suggestions')} />} /> : <ChatLog count={chatMessages.length} busy={chatBusy} lastRole={chatMessages.at(-1)?.role}>
                    {knowledgeSession && isInitialChat ? <div className="chat-message assistant">
                      <span aria-hidden="true"><CharacterAvatar /></span>
                      <div className="ai-response"><p>可以直接问我“这次作业要交什么，什么时候截止？”我会从资料库里查找依据。</p></div>
                    </div> : chatMessages.map((message, index) => <div key={message.knowledgeTurnId ? `${message.knowledgeTurnId}-${message.role}` : index} className={`chat-message ${message.role}`}>
                      <span aria-hidden="true">{message.role === 'assistant' ? <CharacterAvatar /> : <CircleUserRound />}</span>
                      {message.role === 'assistant' ? <div className="ai-response"><span className="ai-response-label">persona</span><ChatMessageTime createdAt={message.createdAt} /><p>{message.knowledgeSession || message.butler ? message.text : cleanAssistantText(message.text)}</p>
                        {message.citations?.length && knowledgeApi ? <AnswerSources api={knowledgeApi} sources={message.citations} /> : null}</div> : <div className="chat-message-content"><ChatMessageTime createdAt={message.createdAt} />{questionContent(message)}</div>}
                    </div>)}
                    {chatBusy && <output>{knowledgeSession ? knowledgeProgress || '正在查阅资料…' : '正在思考…'}</output>}{taskCaptureCard}{proposalCards}
                  </ChatLog>}
                  {standaloneEntries.map(({ id, context }) => context && <Button key={id} variant="outline" disabled={chatBusy || proposalBusy} onClick={async () => {
                    try {
                      const summary = await context.readSummary();
                      setChatInput(draft => [draft, summary].filter(Boolean).join('\n'));
                    } catch { showNotice('模块摘要读取失败'); }
                  }}>{context.title}</Button>)}
                  {assistantModes}
                  <div className="chat-compose">{generationControl}<Textarea aria-label="AI 消息" value={chatInput} onFocus={characterReaction.inputStarted} onBlur={characterReaction.inputEnded} onChange={(event) => setChatInput(event.target.value)} onKeyDown={event => handleComposerKey(event, sendChat)} placeholder={butler.enabled ? "交代新任务，或补充已有任务…" : knowledgeSession ? "向资料库提问，退出后可继续排程…" : "和 persona 聊聊，或安排后续任务…"} /><Button disabled={chatBusy || proposalBusy || !chatInput.trim()} onClick={() => void sendChat()}><Send />发送</Button></div>
                </div>
              </div>
            </section>}
            {view === 'materials' && <>
              <fieldset className="knowledge-mode-switch" aria-label="资料库模式">
                <button type="button" aria-pressed={libraryMode === 'local'} onClick={() => setLibraryMode('local')}>Local Copy · 本地副本</button>
                <button type="button" aria-pressed={libraryMode === 'indexed'} onClick={() => setLibraryMode('indexed')}>Indexed Folder · 外部资料库</button>
                <button type="button" onClick={() => { setSettingsSection('knowledge'); setModal('config'); }}>资料库设置</button>
              </fieldset>
              {libraryMode === 'indexed' && !modal && <KnowledgeSettings api={typeof window !== 'undefined' ? window.qishiDesktop?.knowledge : undefined} taskActions={assignmentTaskActions} />}
            </>}
            {view === 'materials' && libraryMode === 'local' && <ManagedLibrary
              materialsPath={materialsPath}
              movingMaterials={movingMaterials}
              changeMaterialsPath={changeMaterialsPath}
              materialSearch={materialSearch}
              setMaterialSearch={setMaterialSearch}
              sortedMaterialCollections={sortedMaterialCollections}
              filteredMaterialCourses={filteredMaterialCourses}
              activeMaterialCourse={activeMaterialCourse}
              setActiveMaterialCourseKey={setActiveMaterialCourseKey}
              courseMaterials={courseMaterials}
              activeCourseMaterials={activeCourseMaterials}
              refreshMaterials={refreshMaterials}
              newCollectionName={newCollectionName}
              setNewCollectionName={setNewCollectionName}
              addMaterialCollection={addMaterialCollection}
              materialDragOver={materialDragOver}
              setMaterialDragOver={setMaterialDragOver}
              materialImportBusy={materialImportBusy}
              dropMaterials={dropMaterials}
              materialImportResult={materialImportResult}
              materialFolders={materialFolders}
              setMaterialFolder={setMaterialFolder}
              folderKey={folderKey}
              currentFolder={currentFolder}
              materialSort={materialSort}
              setMaterialSort={setMaterialSort}
              materialGrouped={materialGrouped}
              setMaterialGrouped={setMaterialGrouped}
              focusInput={() => void window.qishiDesktop?.focusInput()}
              onQuickCourse={() => setModal('quick-course')}
              onNewFolder={() => { setSubfolderName(''); setModal('new-subfolder'); }}
              openFolder={id => window.qishiDesktop?.openMaterialFolder(id)}
              courseCatalog={taskCourses}
              associateCourse={associateMaterialCourse}
              moveMaterial={moveMaterial}
              deleteMaterialCollection={deleteMaterialCollection}
              openCourseMaterial={openCourseMaterial}
              removeCourseMaterial={removeCourseMaterial}
              addCourseMaterials={addCourseMaterials} />}

            {['day', 'agenda', 'week', 'list'].includes(view) && <div className="holiday-bands">{annotations.filter((item) => view === 'day' ? item.date <= todayIso && item.endDate >= todayIso : item.date <= dateForWeekDay(weekNumber, 7) && item.endDate >= dateForWeekDay(weekNumber, 1)).map((item) => <button key={item.id} onClick={() => setModal('holidays')}><strong>{item.title}</strong><span>{item.date} 至 {item.endDate}</span><small>课程记录保留 · 假期不出席</small></button>)}</div>}
            {view === 'week' && <CalendarWeek weekNumber={weekNumber} weekDates={weekDates} livePosition={livePosition}
              visibleCourses={visibleCourses} visibleCustom={visibleCustom} annotations={annotations}
              onDay={day => { setSelectedDay(day); setView('agenda'); }} openCourse={openCourse} openCustom={openCustom}
              onCreate={(day, startTime, endTime) => { setSelectedDay(day); setEditingEventId(null); setEventForm({ title: '', note: '', date: dateForWeekDay(weekNumber, day), startTime, endTime }); setModal('add'); }} />}

            {(view === 'day' || view === 'agenda') && (
              <div className="day-view">
                {view === 'day' && <section className={`time-wheel ${focusItem && 'custom' in focusItem && isRestEvent(focusItem.custom) ? 'rest-focus' : ''}`} aria-label="当前时间安排">
                  <div className="wheel-now"><small>{Number(todayIso.slice(5, 7))}月{Number(todayIso.slice(8, 10))}日 · {shanghaiClock(now).weekday}</small><strong>{shanghaiClock(now).time.slice(0, 2)}<i>:</i>{shanghaiClock(now).time.slice(3, 5)}</strong></div>
                  <div className="wheel-window">
                    <FocusWheel items={[
                      ...todayFocusItems.map((item) => ({ id: item.id, title: item.title, note: item.note, subtitle: `${item.end <= nowMinutes ? '已结束 · 回看' : item.start <= nowMinutes ? '正在进行' : item.id === nextFocus?.id ? '接下来' : '稍后'}　${formatMinutes(item.start)}–${formatMinutes(item.end)}` })),
                      ...(!automaticFocus ? [{ id: 'free', title: '暂时没有安排', note: '留白、休息，或开始一段专注', subtitle: '自由时间' }] : []),
                    ]} index={focusIndex < 0 ? todayFocusItems.length : focusIndex}
                      onSelect={(index) => { const item = todayFocusItems[index]; setBrowsedFocus(item ? { date: todayIso, id: item.id } : null); }}
                      onOpen={(index) => { const item = todayFocusItems[index]; if (item) { if ('course' in item) openCourse(item.course, todayIso); else openCustom(item.custom); } }} />
                    {todayFocusItems.length > 0 && <nav className="focus-browse" aria-label="浏览今日事项">
                      <button disabled={!canBrowsePrevious} onClick={() => browseFocus(-1)} aria-label="上一事项"><ChevronLeft /></button>
                      <span>{focusIndex >= 0 ? `${focusIndex + 1} / ${todayFocusItems.length}` : '今日事项'} · 滚动查看</span>
                      <button disabled={!canBrowseNext} onClick={() => browseFocus(1)} aria-label="下一事项"><ChevronRight /></button>
                      {isBrowsingFocus && <button className="focus-return" onClick={() => setBrowsedFocus(null)}>回到当前</button>}
                    </nav>}
                  </div>
                  <div className={`pomodoro-dock ${pomodoroRunning ? 'running' : ''}`}><button onClick={() => setModal('pomodoro')}><TimerReset /><span><small>{pomodoroRunning ? '正在专注' : timer.pomodoroPaused ? '已暂停' : '番茄钟'}</small><b>{String(Math.floor(pomodoroSeconds / 60)).padStart(2, '0')}:{String(pomodoroSeconds % 60).padStart(2, '0')}</b></span></button><button aria-label={pomodoroRunning ? '暂停番茄钟' : timer.pomodoroPaused ? '继续番茄钟' : '开始番茄钟'} onClick={() => { void togglePomodoro(); }}>{pomodoroRunning ? <Pause /> : <Play />}</button></div>
                  {!focusItem && <button className="wheel-add" onClick={() => { const end = Math.min(nowMinutes + 60, 23 * 60 + 59); setEditingEventId(null); setEventForm({ title: '专注时间', note: '', date: todayIso, startTime: formatMinutes(nowMinutes), endTime: formatMinutes(end) }); setModal('add'); }}><Plus />安排此刻</button>}
                </section>}
                {view === 'day' && standaloneEntries.flatMap(entry => entry.cards.map(card => <card.Slot key={card.id} />))}
                {view === 'day' && countdownCard}
                {view === 'day' && <DailyHealthCard summary={healthSummary} frequency={healthData.preferences.weeklyFrequency} onTraining={() => { setHealthWorkoutId(healthSummary.next?.id); setView('health'); }} onMeal={() => setModal('meals')} />}
                {view === 'day' && <HomeworkDeadlinesCard summary={homeworkSummary} onOpen={task => openTaskDetails(task.id)} onComplete={task => toggleStudyTaskCompletion(task.id, true)} onSchedule={scheduleStudyTask} onManage={() => { setTaskBoardFilter('unfinished'); setFocusedTaskId(null); setModal('todos'); }} busy={chatBusy || proposalBusy || Boolean(saveError)} />}
                {view === 'agenda' && <CalendarAgenda weekDates={weekDates} weekNumber={weekNumber} selectedDay={selectedDay}
                  annotations={annotations} dayItems={dayItems} onSelectDay={setSelectedDay} openCourse={openCourse} openCustom={openCustom}
                  onCreate={() => { setEditingEventId(null); setEventForm({ title: '', note: '', date: dateForWeekDay(weekNumber, selectedDay), startTime: '09:00', endTime: '10:00' }); setModal('add'); }} />}
              </div>
            )}

            {view === 'list' && <CalendarList weekDates={weekDates} weekNumber={weekNumber} viewedWeek={viewedWeek}
              visibleCourses={visibleCourses} visibleCustom={visibleCustom} annotations={annotations} openCourse={openCourse} openCustom={openCustom} />}
          </section>

        </div>
      </section>

      <Dialog open={modal !== null} disablePointerDismissal={modal === 'todos'} onOpenChange={open => {
        if (open || !canLeaveDialog()) return;
        if (modal === 'data') setPendingImport(null);
        setModal(null);
        setEditingEventId(null);
        setAiSchedulingTaskId(null);
      }}>
        {shownModal === 'course-import' && window.qishiDesktop?.courseImport && <CourseScheduleImport api={window.qishiDesktop.courseImport} courses={courseEntries} busy={courseImportBusy} onPreview={previewCourseImport} onConfirm={applyCourseImport} onCancel={() => setModal(null)} requestAi={aiReady ? prompt => requestAiJson(aiConfig, prompt) : undefined} provider={importProvider} />}
        {shownModal === 'course-metadata' && <CourseMetadataEditor key={courseMetadataInitialName} courses={courseEntries} initialName={courseMetadataInitialName} busy={courseMetadataBusy} onPreview={previewCourseMetadata} onConfirm={applyBatchCourseEdit} onCancel={() => setModal(null)} />}
{shownModal === 'batch-schedule' && <DialogContent className="qishi-dialog batch-schedule-dialog"><DialogHeader><DialogTitle>核对安排</DialogTitle><DialogDescription>可修改卡片内容，先确认信息完整的事项。</DialogDescription></DialogHeader>{proposalCards}{!batchActions.length && <p>草案已处理。</p>}</DialogContent>}
        {shownModal === 'holidays' && <DialogContent className="qishi-dialog holiday-dialog"><DialogHeader><DialogTitle>假期与出席</DialogTitle><DialogDescription>添加你确定不去上课的日期范围。课程原记录保留，标注可随时编辑或撤销。</DialogDescription></DialogHeader><Button disabled={proposalBusy || chatBusy} onClick={() => void editHoliday()}><Plus />添加假期标注</Button>{annotations.length ? annotations.map((item) => <article className="holiday-record" key={item.id}><strong>{item.title}</strong><p>{item.date} 至 {item.endDate} · 首尾日期均包含</p><small>课程记录保留 · 假期不出席 · 由你确认</small><details><summary>关联课程记录（{item.courseRefs?.length || 0} 次）</summary>{item.courseRefs?.map((course) => <p key={course.occurrenceId}>{course.date} {course.startTime} · {course.title}</p>)}</details><div><Button disabled={proposalBusy || chatBusy} variant="outline" onClick={() => void editHoliday(item)}>编辑</Button><Button disabled={proposalBusy || chatBusy} variant="outline" onClick={() => void editHoliday(item, true)}>撤销标注</Button></div></article>) : <p>尚未添加个人假期标注。</p>}</DialogContent>}
        {shownModal === 'add' && <DialogContent className="qishi-dialog">
          <EventEditor eventForm={eventForm} setEventForm={setEventForm} editing={Boolean(editingEventId)} librarySelect={librarySelect}
            quickText={quickText} setQuickText={setQuickText} quickHint={quickHint} applyQuickParse={applyQuickParse}
            onSubmit={createEvent} onCancel={() => { setEditingEventId(null); setAiSchedulingTaskId(null); setModal(null); }} />
        </DialogContent>}

        {shownModal === 'course' && selectedCourse && <DialogContent className="qishi-dialog course-dialog">
          <DialogHeader><div className={`detail-icon ${selectedCourse.tone}`}><CalendarDays /></div><DialogTitle>{selectedCourse.name}</DialogTitle><DialogDescription>{selectedCourse.code}</DialogDescription></DialogHeader>
          <div className="detail-grid"><span><Clock3 />上课时间<b>{dayNames[selectedCourse.day - 1]} · {selectedCourse.time}</b></span><span><MapPin />上课地点<b>{selectedCourse.location}</b></span><span><CircleUserRound />授课教师<b>{selectedCourse.teacher}</b></span><span><RotateCcw />教学周次<b>{selectedCourse.weeks}</b></span></div>
          <Button variant="outline" onClick={() => openCourseLibrary(courseMaterialKey(selectedCourse), selectedCourse.name)}><Archive />打开课程资料库</Button><section className="post-class-entry"><ClipboardCheck /><span><strong>课后总结与任务</strong><small>记录本节要点，未完成任务会进入待办箱，再由 AI 帮你排期。</small></span><Button size="sm" variant="outline" onClick={() => openPostClassReview(selectedCourse, courseDate)}>记录总结</Button></section>
          <p className="course-attendance">{holidayForCourse(annotations, courseDate, selectedCourse.id) ? `${courseDate} · 课程记录保留 · 假期不出席` : `${courseDate} · 固定课程记录`}</p><p className="source-note">课程信息根据你提供的学生课表录入。特殊晚课结束时间请以任课教师通知为准。</p>
          <DialogFooter><Button variant="outline" onClick={() => setModal(null)}>关闭</Button><Button variant="outline" onClick={() => openBatchCourseEdit(selectedCourse)}><Layers3 />批量修正</Button><Button variant="outline" onClick={() => setModal('holidays')}>假期与出席</Button><Button onClick={() => openAiWithPrompt(`帮我分析${selectedCourse.name}前后的可用时间`)}><Sparkles />问问 AI</Button></DialogFooter>
        </DialogContent>}

        {shownModal === 'custom' && selectedCustom && <DialogContent className="qishi-dialog course-dialog">
          <DialogHeader><div className="detail-icon custom"><ListTodo /></div><DialogTitle>{selectedCustom.title}</DialogTitle><DialogDescription>第 {selectedCustom.week} 周自定义日程</DialogDescription></DialogHeader>
          <div className="detail-grid"><span><Clock3 />时间<b>{selectedCustom.date ?? dateForWeekDay(selectedCustom.week, selectedCustom.day)} · {customTime(selectedCustom)}</b></span>{selectedCustom.note && <span><ListTodo />备注<b>{selectedCustom.note}</b></span>}</div>
          {linkedWorkouts.some((item) => item.scheduleEventId === selectedCustom.id) && <Button variant="outline" onClick={() => { setHealthWorkoutId(linkedWorkouts.find((item) => item.scheduleEventId === selectedCustom.id)?.id); setModal(null); setView('health'); }}><Dumbbell />进入训练记录</Button>}<label className="rest-setting"><input type="checkbox" checked={Boolean(selectedCustom.important)} onChange={event => void updateEventDetails({ ...selectedCustom, important: event.target.checked })} />在主页重要日中展示</label><label className="rest-setting"><input type="checkbox" checked={Boolean(selectedCustom.fixed)} onChange={async event => { const fixed = event.target.checked; if (await updateEventDetails({ ...selectedCustom, fixed })) showNotice(fixed ? '已锁定：AI 不会修改此安排' : '已解锁：允许 AI 重排'); }} />固定安排（禁止 AI 修改；取消勾选可解锁）</label>{librarySelect}<div className="event-library-actions"><Button variant="outline" onClick={async () => { if (await updateEventDetails({ ...selectedCustom, materialCollectionId: eventLibrary || undefined })) { localStorage.setItem('qishi-last-library', eventLibrary); showNotice('资料库选择已保存'); } }}>保存资料库选择</Button><Button variant="outline" disabled={!eventLibrary || !materialCollections.some((item) => item.id === eventLibrary)} onClick={() => { setActiveMaterialCourseKey(eventLibrary); setLibraryMode('local'); setView('materials'); setModal(null); }}><Archive />打开资料库</Button></div><Button className={selectedCustom.completed ? 'event-complete done' : 'event-complete'} onClick={completeEvent}><Check />{selectedCustom.completed ? '已完成 · 点击撤销' : '完成这项日程'}</Button><label className="rest-setting"><input type="checkbox" checked={isRestEvent(selectedCustom)} onChange={event => void updateEventDetails({ ...selectedCustom, isRest: event.target.checked })} />休息事项（到时自动完成）</label><Button variant="outline" onClick={async () => { const updated = { ...selectedCustom, completed: false }; if (!await updateEventDetails(updated)) return; setRescheduleCandidate(updated); setModal('tasks'); }}>未完成 · 安排时段</Button><DialogFooter><Button variant="destructive" onClick={deleteCustomEvent}><Trash2 />删除</Button><Button variant="outline" onClick={editCustomEvent}><Pencil />编辑</Button><Button variant="outline" onClick={() => setModal(null)}>关闭</Button></DialogFooter>
        </DialogContent>}

        {shownModal === 'picker' && <PickerManager model={tools} session={pickerSession} onNotice={showNotice} onDirty={setToolsDirty} />}

        {shownModal === 'meals' && <NutritionDialog {...nutrition} />}

        {shownModal === 'post-class' && pendingReviewCourse && <DialogContent className="qishi-dialog post-class-dialog">
          <form onSubmit={savePostClassReview}>
            <DialogHeader><div className="detail-icon batch"><ClipboardCheck /></div><DialogTitle>{pendingReviewCourse.name} · {reviewForm.date} 课后小结</DialogTitle><DialogDescription>用一分钟收束本节课。任务每行填写一项，会自动进入待办箱。</DialogDescription></DialogHeader>
            <div className="form-stack"><label>这节课的核心内容<Textarea autoFocus value={reviewForm.summary} onChange={(event) => setReviewForm({ ...reviewForm, summary: event.target.value })} placeholder="例如：掌握了 PN 结的平衡状态，漂移与扩散关系仍需复习" /></label><label>课后任务<Textarea value={reviewForm.tasks} onChange={(event) => setReviewForm({ ...reviewForm, tasks: event.target.value })} placeholder={'每行一项，例如：\n整理课堂公式\n完成教材第 2 章习题'} /></label></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => { setPendingReviewCourse(null); setModal(null); }}>稍后再写</Button><Button type="submit"><Check />保存总结</Button></DialogFooter>
          </form>
        </DialogContent>}

        {shownModal === 'pomodoro' && <FocusTimerDialog {...timer} />}

        {shownModal === 'ai' && <DialogContent className="qishi-dialog ai-dialog">
          <DialogHeader><div className="ai-title-row"><div className="detail-icon ai"><Sparkles /></div><div><DialogTitle>persona AI</DialogTitle><DialogDescription>{aiReady ? `已接入 ${aiConfig.model}` : aiNeedsKey ? 'DeepSeek 已预设 · 填写 API Key 后启用' : '本地模式 · 可手动创建安排和假期标注'}</DialogDescription></div><button type="button" onClick={() => setModal('config')}><Settings />设置</button></div></DialogHeader>
          <ChatLog count={chatMessages.length} busy={chatBusy} lastRole={chatMessages.at(-1)?.role}>{chatMessages.map((message, index) => <div key={message.knowledgeTurnId ? `${message.knowledgeTurnId}-${message.role}` : index} className={`chat-message ${message.role}`}><span>{message.role === 'assistant' ? <Sparkles /> : <CircleUserRound />}</span><div className="chat-message-content"><ChatMessageTime createdAt={message.createdAt} />{message.role === 'user' ? questionContent(message) : <p>{message.knowledgeSession || message.butler ? message.text : cleanAssistantText(message.text)}</p>}{message.citations?.length && knowledgeApi ? <AnswerSources api={knowledgeApi} sources={message.citations} /> : null}</div></div>)}{chatBusy && <div className="chat-message assistant"><span><Sparkles /></span>{knowledgeSession ? <output>{knowledgeProgress}</output> : <p className="typing"><i /><i /><i /></p>}</div>}{taskCaptureCard}{proposalCards}</ChatLog>
          <div>{assistantModes}{!butler.enabled && !knowledgeSession && <div className="chat-presets"><button onClick={() => void sendChat('帮我找本周的空闲时间')}>找空闲</button><button onClick={() => void sendChat('请把待复习内容做成草案，但先不要写入日程')}>复习草案</button><button onClick={() => void sendChat('分析一下本周的课程负荷')}>负荷分析</button></div>}</div>
          <div className="chat-compose">{generationControl}<Textarea autoFocus value={chatInput} onChange={(e) => setChatInput(e.target.value)} onKeyDown={event => handleComposerKey(event, sendChat)} placeholder={butler.enabled ? "交代新任务，或补充已有任务…" : knowledgeSession ? "向资料库提问…" : "例如：帮我找两小时连续空闲…"} /><Button aria-label="发送" onClick={() => void sendChat()} disabled={!chatInput.trim() || chatBusy}><Send /></Button></div>
          <p className="ai-guardrail"><Check /> 建议不会自动修改日程，需要你确认</p>
        </DialogContent>}

        {shownModal === 'config' && <DialogContent className="qishi-dialog settings-dialog">
          <DialogHeader><DialogTitle>AI 与应用设置</DialogTitle><DialogDescription>管理 AI 连接、确认保存的偏好、主动辅助授权和资料库目录。</DialogDescription></DialogHeader>
          <fieldset className="settings-sections" aria-label="设置分类"><button type="button" aria-pressed={settingsSection === 'connection'} onClick={() => setSettingsSection('connection')}>AI 连接</button><button type="button" aria-pressed={settingsSection === 'memory'} onClick={() => setSettingsSection('memory')}>偏好记忆</button><button type="button" aria-pressed={settingsSection === 'proactive'} onClick={() => setSettingsSection('proactive')}>主动辅助</button><button type="button" aria-pressed={settingsSection === 'knowledge'} onClick={() => setSettingsSection('knowledge')}>资料库</button><button type="button" aria-pressed={settingsSection === 'appearance'} onClick={() => setSettingsSection('appearance')}>外观</button></fieldset>
          {settingsSection === 'appearance' && <ThemeSettings />}
          {settingsSection === 'connection' && <form onSubmit={saveAiConfig}>
            <div className="provider-presets"><button type="button" className={configForm.model === aiDefaults.model ? 'active' : ''} onClick={() => setConfigForm({ ...deepSeekDefault, apiKey: configForm.apiKey })}><Sparkles /><span><b>DeepSeek Flash</b><small>推荐 · 日常排程更快</small></span></button><button type="button" className={configForm.model === 'deepseek-v4-pro' ? 'active' : ''} onClick={() => setConfigForm({ endpoint: deepSeekDefault.endpoint, model: 'deepseek-v4-pro', apiKey: configForm.apiKey })}><WandSparkles /><span><b>DeepSeek Pro</b><small>复杂规划能力更强</small></span></button></div>
            <div className="form-stack"><label>接口地址<Input value={configForm.endpoint} onChange={(e) => { setConfigForm({ ...configForm, endpoint: e.target.value }); setConnectionStatus({ state: 'idle', message: '' }); }} placeholder="https://api.deepseek.com" /></label><label>DeepSeek API Key<Input type="password" value={configForm.apiKey} onChange={(e) => { setConfigForm({ ...configForm, apiKey: e.target.value }); setConnectionStatus({ state: 'idle', message: '' }); }} placeholder={isDesktop && aiConfig.hasApiKey ? "已保存密钥；留空保留，输入可替换" : "sk-…"} /></label><label>模型<Input value={configForm.model} onChange={(e) => { setConfigForm({ ...configForm, model: e.target.value }); setConnectionStatus({ state: 'idle', message: '' }); }} placeholder={aiDefaults.model} /></label><div className="connection-test"><Button type="button" variant="outline" onClick={() => void testAiConnection()} disabled={connectionStatus.state === 'testing'}>{connectionStatus.state === 'testing' ? <LoaderCircle className="spin" /> : <Sparkles />}{connectionStatus.state === 'testing' ? '测试中' : '测试连接'}</Button>{connectionStatus.message && <span className={connectionStatus.state}>{connectionStatus.message}</span>}</div><a className="api-key-link" href="https://platform.deepseek.com/api_keys" target="_blank" rel="noreferrer">前往 DeepSeek 开放平台创建 API Key <ExternalLink /></a><div className="setting-row"><span><b>开机自动启动</b><small>{startupBusy ? '正在向 Windows 写入设置…' : '登录 Windows 后自动打开 persona。请先将程序放在固定位置'}</small></span><Switch checked={openAtLogin} onCheckedChange={(checked) => void toggleStartup(checked)} disabled={!isDesktop || startupBusy} /></div><p className="privacy-note">{isDesktop ? '密钥由 Windows 系统加密后保存在本机。连接失败时，上方会显示具体状态码与原因。' : '设置仅保存在当前浏览器；请勿在公共设备上保存个人密钥。'}</p></div>
            <DialogFooter><Button type="button" variant="outline" onClick={() => void switchToLocalAi()}>使用本地模式</Button><Button type="submit">保存设置</Button></DialogFooter>
          </form>}
          {settingsSection === 'memory' && <MemorySettings api={typeof window !== 'undefined' ? window.qishiDesktop?.memory : undefined} />}
          {settingsSection === 'knowledge' && <KnowledgeSettings api={typeof window !== 'undefined' ? window.qishiDesktop?.knowledge : undefined} taskActions={assignmentTaskActions} />}
          {settingsSection === 'proactive' && <SuggestionCenter settingsOnly api={typeof window !== 'undefined' ? window.qishiDesktop?.proactive : undefined} onSuggestionFound={characterReaction.suggestionFound} />}
        </DialogContent>}
        {shownModal === 'suggestions' && <DialogContent className="qishi-dialog suggestion-dialog"><DialogHeader><DialogTitle>建议中心</DialogTitle><DialogDescription>建议独立于聊天。规划请求由你发送，方案由你确认。</DialogDescription></DialogHeader>
          <SuggestionCenter api={typeof window !== 'undefined' ? window.qishiDesktop?.proactive : undefined}
            onSuggestionFound={characterReaction.suggestionFound}
            canStart={hydrated && !saveError && !chatBusy && !proposalBusy && batchActions.length === 0 && !chatInput.trim()}
            beforePrepare={beforePrepareSuggestion} onPrepare={onPrepareSuggestion} />
        </DialogContent>}

        {shownModal === 'milestones' && <MilestoneManager key={milestoneSelection ?? 'new'} initialId={milestoneSelection}
          model={tools} today={todayIso} onClose={() => setModal(null)} onNotice={showNotice} onDirty={setToolsDirty}
          intro={<details className="holiday-info"><summary>中国节假日安排 · 2026</summary><p>包含官方放假及调休上班标记。学校调课以校方通知为准，本功能不改动课程；2027 年安排尚未内置，不推算调休。</p>{holidayPeriods.map((holiday) => <p key={holiday.name}><strong>{holiday.name}</strong> · {holiday.start} 至 {holiday.end}</p>)}<p>调休上班：1/4、2/14、2/28、5/9、9/20、10/10。</p><a href={holidaySource} target="_blank" rel="noreferrer">查看官方通知</a></details>} />}

        {shownModal === 'data' && <DialogContent className="qishi-dialog data-dialog">
          <DialogHeader><div className="detail-icon ai"><Download /></div><DialogTitle>导入、导出与备份</DialogTitle><DialogDescription>日程 JSON 可用于导入旧版数据。persona 数据库备份包含任务、日程、假期标注及修改记录、专注会话和复盘，资料文件需单独备份。</DialogDescription></DialogHeader>
          <div className="backup-scroll" role="region" aria-label="备份操作和导入预览" tabIndex={0}>
          <div className="data-actions"><button onClick={() => void exportSchedule()}><Download /><span><b>导出兼容日程</b><small>旧版 JSON，不含假期标注、专注会话和复盘</small></span></button><button disabled={choosingBackup || importBusy} onClick={() => void importScheduleFile()}><Upload /><span><b>从文件导入</b><small>重新选择会撤销上次预览，取消选择也需重新校验</small></span></button><button onClick={() => void backupSchedule()}><Archive /><span><b>兼容格式备份</b><small>保存到“文档/persona 备份”</small></span></button><button onClick={() => void backupPersonalOs()}><Download /><span><b>备份 persona 数据库</b><small>包含假期修改记录、执行记录与复盘</small></span></button></div>
          <label className="import-code">粘贴旧版日程备份 JSON<Textarea disabled={choosingBackup || importBusy} value={importText} onChange={(e) => { setImportText(e.target.value); setPendingImport(null); }} placeholder={'支持 schema 为 qishi.schedule 的备份。粘贴后先校验预览；原课程记录必须保持一致。'} /></label>
          {pendingImport && <section className="import-preview">
            <strong>导入预览 · 当前 → 导入后</strong>
            <ul>{backupImpact(makeBackup(), pendingImport, backupFields).map(row =>
              <li key={row.name}>{row.name} {row.current} → {row.after}（{row.action}）
                {row.clearing && <strong>⚠ 将清空</strong>}
              </li>)}</ul>
            <p>{[['nutritionGoals', '营养目标'], ['health', '健康偏好'], ['bodyProfile', '身体资料']].map(([key, label]) =>
              label + (backupFields.has(key) ? '将替换' : '缺失，将重置为默认值')).join(' · ')}</p>
            <small>确认后先备份再导入。资料文件、假期标注、专注会话和每日复盘保留。旧版单名单会转换为抽取项目并补齐默认项目。</small>
          </section>}
          <div className="data-hint"><Sparkles /><span><b>让 AI 帮你安排</b><small>直接说出需求，在可编辑卡片中核对日期和时间，再确认保存。</small></span><button onClick={() => openAiWithPrompt('我想安排接下来的日程，请先了解我的需求，再生成可编辑的草案。')}>打开 AI</button></div>
          </div>
          <DialogFooter><Button variant="outline" disabled={importBusy || choosingBackup} onClick={() => { setPendingImport(null); setModal(null); }}>关闭</Button>{pendingImport ? <Button disabled={importBusy || choosingBackup} onClick={() => void applyBackup(pendingImport).catch((error) => showNotice(error instanceof Error ? error.message : '导入失败，原数据未修改'))}>{importBusy ? <LoaderCircle className="spin" /> : <Upload />}{importBusy ? '正在备份并导入' : '确认导入'}</Button> : <Button disabled={choosingBackup || !importText.trim()} onClick={() => { try { prepareBackup(importText); showNotice('数据校验通过，请核对预览'); } catch (error) { showNotice(error instanceof Error ? error.message : '导入失败：请检查 JSON 格式'); } }}><Upload />校验并预览</Button>}</DialogFooter>
        </DialogContent>}

        {shownModal === 'context' && <DialogContent className="qishi-dialog">
          <DialogHeader><DialogTitle>背景资料库</DialogTitle><DialogDescription>这里保存 AI 可以在以后排程时调用、但当前不占用日历的背景。</DialogDescription></DialogHeader>
          <div className="context-detail-list">{savedStudyContext.map((item) => <div key={item.title}><span><Archive /></span><p><strong>{item.title}</strong><small>{item.detail}</small></p><b>{item.tag}</b></div>)}<div className="source-item"><span><ExternalLink /></span><p><strong>本学期固定课表</strong><small>2026—2027 学年第 1 学期 · 已结构化录入</small></p><b>已启用</b></div></div>
          <DialogFooter><Button variant="outline" onClick={() => setModal(null)}>关闭</Button><Button onClick={() => openAiWithPrompt('读取背景资料，给我一份复习安排草案')}><WandSparkles />生成草案</Button></DialogFooter>
        </DialogContent>}

        {shownModal === 'quick-course' && <DialogContent className="qishi-dialog"><DialogHeader><DialogTitle>快速添加课程资料库</DialogTitle><DialogDescription>选择课程创建关联资料库；已有资料库会直接打开。自定义名称仍可在左侧输入后按 Enter 创建。</DialogDescription></DialogHeader><div className="quick-course-list">{[...new Map(courseEntries.map((course) => [courseMaterialKey(course), course])).values()].map((course) => <Button variant="outline" key={courseMaterialKey(course)} onClick={() => { setMaterialSearch(''); openCourseLibrary(courseMaterialKey(course), course.name); }}><Archive />{course.name}</Button>)}</div></DialogContent>}
        {shownModal === 'tasks' && <DialogContent className="qishi-dialog task-dialog"><DialogHeader><DialogTitle>今日安排 · {todayIso}</DialogTitle><DialogDescription>显示今天已安排的个人日程；固定课程仍在课表查看。完成日程会从首页移除，记录保留在这里，任务状态单独记录。</DialogDescription></DialogHeader>{(['待完成', '未按时完成', '已完成'] as const).map((status) => <section className="daily-task-group" key={status}><h3>{status} · {todayTasks.filter((item) => taskStatus(item) === status).length}</h3>{todayTasks.filter((item) => taskStatus(item) === status).map((item) => <div key={item.id}><button className="daily-task-title" onClick={() => openCustom(item)}><strong>{item.title}</strong><small>{customTime(item)}</small></button><Button variant="outline" onClick={() => toggleEventCompletion(item)}><Check />{item.completed ? '撤销完成' : '完成'}</Button>{status === '未按时完成' && <Button variant="outline" onClick={() => setRescheduleCandidate(item)}><Sparkles />重新排期</Button>}</div>)}</section>)}{rescheduleCandidate && <section className="reschedule-confirm"><p>是否马上为“{rescheduleCandidate.title}”安排时段？本地快速排期无需等待 AI，保存前可修改。</p><Button variant="outline" onClick={() => setRescheduleCandidate(null)}>暂不安排</Button><Button onClick={() => quickReschedule(rescheduleCandidate)}>立即快速排期</Button><Button onClick={() => { const item = rescheduleCandidate; setRescheduleCandidate(null); openAiWithPrompt(`请重新安排未按时完成的日程“${item.title}”，原日期${item.date || dateForWeekDay(item.week, item.day)}，时间${customTime(item)}。请修改已有日程，草案 id 必须为 ${item.id}，不要重复新建；安排在当前时刻之后的空闲时间。`); }}>确认让 AI 排期</Button></section>}<DialogFooter><Button variant="outline" onClick={() => setModal('todos')}>打开待办箱</Button><Button onClick={() => { setEditingEventId(null); setModal('add'); }}>新建日程</Button></DialogFooter></DialogContent>}
        {shownModal === 'new-subfolder' && <DialogContent className="qishi-dialog"><form onSubmit={(event) => { event.preventDefault(); void createSubfolder(); }}><DialogHeader><DialogTitle>新建文件夹</DialogTitle><DialogDescription>创建于：{activeMaterialCourse?.name} / {currentFolder || '根目录'}</DialogDescription></DialogHeader><label className="new-folder-label">文件夹名称<input autoFocus className="library-text-input" value={subfolderName} onChange={(event) => setSubfolderName(event.target.value)} placeholder="例如：课件、复习、作业" /></label><DialogFooter><Button type="button" variant="outline" onClick={() => setModal(null)}>取消</Button><Button type="submit" disabled={!subfolderName.trim()}>创建</Button></DialogFooter></form></DialogContent>}
        {shownModal === 'todos' && <DialogContent className="qishi-dialog task-dialog quest-dialog">
          <DialogHeader><DialogTitle>待办箱 · 任务板</DialogTitle><DialogDescription>先接取目标，再安排时间。日程完成与任务完成分别记录；排期后任务继续保留。</DialogDescription></DialogHeader>
          <TaskBoard tasks={studyTasks} events={customEvents} filter={taskBoardFilter} onFilterChange={changeTaskBoardFilter} sourceApi={window.qishiDesktop?.assignmentTasks} focusedTaskId={focusedTaskId} courses={taskCourses} onSave={saveQuestTask} onComplete={toggleStudyTaskCompletion} onSchedule={scheduleStudyTask} onDirty={setTaskDraftDirty}
            onViewEvent={id=>{const event=customEvents.find(item=>item.id===id);if(event && canLeaveDialog())openCustom(event);}}
            onLibrary={task=>{if (!canLeaveDialog()) return; const key=task.courseKey||courseMaterialKey(courseEntries.find(course=>course.name===task.source)!);openCourseLibrary(key,task.source);}}
            onDelete={task=>commitQuestTasks(studyTasks.filter(item=>item.id!==task.id))} />
          <DialogFooter>
            <Button variant="outline" onClick={() => { if (canLeaveDialog()) setModal(null); }}>关闭</Button>
            <Button variant="outline" onClick={openTodayAgenda}>今日安排</Button>
            <Button onClick={() => { if (!canLeaveDialog()) return; setEditingEventId(null); setModal('add'); }}><Plus />新建日程</Button>
          </DialogFooter>
        </DialogContent>}

        {shownModal === 'search' && <DialogContent className="qishi-dialog search-dialog">
          <DialogHeader><DialogTitle>搜索日程</DialogTitle><DialogDescription>搜索当前第 {weekNumber} 周的课程、教室、教师或课程代码。</DialogDescription></DialogHeader>
          <div className="search-field"><Search /><Input autoFocus value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="输入关键词" /></div>
          <div className="search-results">{searchResults.map((course) => <button key={course.id} onClick={() => openCourse(course, dateForWeekDay(weekNumber, course.day))}><i className={course.tone} /><span><strong>{course.name}</strong><small>{dateForWeekDay(weekNumber, course.day)} · {dayNames[course.day - 1]} · {course.time} · {course.location}</small></span><ChevronRight /></button>)}{searchQuery && !searchResults.length && <div className="mini-empty"><Search /><p>没有匹配的课程</p></div>}</div>
        </DialogContent>}
      </Dialog>

      <output aria-live="polite" className={`app-notice ${notice ? 'show' : ''}`}><Check />{notice}</output>
    </main>
    <DevRestartControl {...devRestart} agentAvailable={typeof runPlanningAgent === 'function'} />
    </div>
  );
}
