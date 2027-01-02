import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowDown,
  ChevronRight,
  Code2,
  Command,
  Eye,
  EyeOff,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  Menu,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import sparkMark from '../../assets/brand/spark-mark-64.png';
import sparkWordmark from '../../assets/brand/spark-code-wordmark.png';
import ModelMark from './components/ModelMark';
import ProviderSettings from './ProviderSettings';
import MessageContent from './MessageContent';
import Sidebar from './components/Sidebar';
import Composer, { type ComposerHandle } from './components/Composer';
import ActivityBar, { type SideView } from './components/ActivityBar';
import SidePanel, { parseGitStatus } from './components/SidePanel';
import TitleBar from './components/TitleBar';
import StatusBar from './components/StatusBar';
import TerminalPanel from './components/TerminalPanel';
import { modeOf, modelFitsMode } from './providers';
import { useResizable } from './hooks/useResizable';
import TaskCard from './components/TaskCard';
import { classifyMessage, isDirectChat } from '../../electron/core/message-classifier';
import WorkPanel, { type WorkTab } from './components/WorkPanel';
import Approvals from './components/Approvals';
import CommandPalette, { type PaletteAction } from './components/CommandPalette';
import DirectorSettings from './components/DirectorSettings';
import { useTasks } from './hooks/useTasks';
import { useTheme } from './hooks/useTheme';
import HomeSidebar from './components/HomeSidebar';
import HomeScreen from './components/HomeScreen';
import SettingsView, { type SettingsSection } from './components/SettingsView';
import { AppearanceSection, PermissionsSection, GeneralSection, AboutSection } from './components/SettingsSections';
import type { DirectorConfig, DirectorEvent, DirectorRunRecord, FileChangeRecord, TaskRecord } from '../../electron/core/contracts';

type Project = { id: string; name: string; path: string };
type Chat = {
  id: string;
  projectId?: string | null;
  title: string;
  model: string;
  messages: { role: 'user' | 'assistant'; content: string; direct?: boolean; at?: string; steps?: string[]; interrupted?: boolean; changes?: string[]; diffs?: FileChangeRecord[] }[];
  updatedAt: string;
};
type Task = { id: string; command: string; status: string; stdout: string; stderr: string; exitCode: number | null; processId: number | null; cwd: string; previewUrl?: string };

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

const TITLE_ACRONYMS = new Set(['api', 'ipc', 'ui', 'ux', 'css', 'html', 'js', 'ts', 'tsx', 'jsx', 'sql', 'db', 'git', 'cli', 'sdk', 'dom', 'ssr', 'http', 'https', 'url', 'json', 'ai', 'llm', 'os', 'env', 'npm', 'vite', 'node']);
const TITLE_MINOR = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'for', 'nor', 'on', 'at', 'to', 'from', 'by', 'in', 'of', 'with', 'into', 'about', 'as']);
const isMeaningfulPrompt = (text: string) => text.trim().split(/\s+/).filter(Boolean).length >= 2 || text.trim().length >= 12;
const generateChatTitle = (raw: string) => {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[\r\n]+/g, ' ')
    .replace(/^(?:hey\s+spark|hi\s+spark|hello\s+spark|please|can\s+you|could\s+you|would\s+you|help\s+me(?:\s+to)?|i\s+want\s+to|i\s+need\s+to|let'?s)\b[\s,:-]*/i, '')
    .trim();
  const sentence = (cleaned.split(/(?<=[.!?])\s+/)[0] || cleaned).replace(/[.!?,;:]+$/, '').trim();
  const words = sentence.split(/\s+/).filter(Boolean).slice(0, 7);
  while (words.length > 2 && TITLE_MINOR.has(words[words.length - 1].toLowerCase())) words.pop();
  if (!words.length) return 'New chat';
  return words.map((w, i) => {
    const l = w.toLowerCase();
    if (TITLE_ACRONYMS.has(l)) return l.toUpperCase();
    if (i > 0 && TITLE_MINOR.has(l)) return l;
    return w.charAt(0).toUpperCase() + w.slice(1);
  }).join(' ').slice(0, 56);
};

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [chats, setChats] = useState<Chat[]>([]);
  const [provider, setProvider] = useState({
    name: 'Shared AI', mode: 'shared', baseUrl: 'https://spark-code-atiu.onrender.com',
    remoteBaseUrl: 'https://spark-code-atiu.onrender.com', localBaseUrl: 'http://127.0.0.1:31415/v1',
    model: 'auto', remoteModel: 'auto', localModel: 'auto', selectedProvider: 'auto',
    fallbackModels: [] as string[], maxFallbackAttempts: 2, externalBaseUrl: 'https://api.openai.com',
  });
  const [dataLoaded, setDataLoaded] = useState(false);
  const [activeProject, setActiveProject] = useState('');
  const [activeChat, setActiveChat] = useState('');
  const [chatScope, setChatScope] = useState<'all' | 'project'>('all');
  const [page, setPage] = useState<'chat' | 'settings'>('chat');
  const [editorTab, setEditorTab] = useState<WorkTab>('code');
  const [sideView, setSideView] = useState<SideView>('explorer');
  const [sideOpen, setSideOpen] = useState(() => window.innerWidth >= 1040);
  const [aiOpen, setAiOpen] = useState(true);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [attachActiveFile, setAttachActiveFile] = useState(false);
  const [treeRefreshKey, setTreeRefreshKey] = useState(0);
  const [searching, setSearching] = useState(false);
  const composerRef = useRef<ComposerHandle | null>(null);
  const sideSize = useResizable('spark-side-w', 264, 200, 440, 'x');
  const aiSize = useResizable('spark-ai-w', 430, 320, 720, 'x', true);
  const termSize = useResizable('spark-term-h', 230, 110, 560, 'y', true);
  // Compatibility wrapper: existing callers ask for a "work panel tab"; the terminal is now a bottom dock.
  const setWorkPanelTab = (t: WorkTab | 'terminal' | null) => {
    if (t === 'terminal') setTerminalOpen(true);
    else if (t) setEditorTab(t);
  };
  const [paletteOpen, setPaletteOpen] = useState(false);
  const { preference: themePref, theme, setPreference: setThemePref, toggle: toggleTheme } = useTheme();
  const [askBeforeEdits, setAskBeforeEdits] = useState<boolean>(() => { try { return localStorage.getItem('spark-ask-before-edits') !== 'off'; } catch { return true; } });
  const [enterToSend, setEnterToSend] = useState<boolean>(() => { try { return localStorage.getItem('spark-enter-to-send') !== 'off'; } catch { return true; } });
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('appearance');
  const [homeSideOpen, setHomeSideOpen] = useState(false);
  const [browserAccess, setBrowserAccess] = useState<'off' | 'ask' | 'on'>(() => { try { const v = localStorage.getItem('spark-browser-access'); return v === 'off' || v === 'on' ? v : 'ask'; } catch { return 'ask'; } });
  useEffect(() => { try { localStorage.setItem('spark-browser-access', browserAccess); } catch {} }, [browserAccess]);
  useEffect(() => { try { localStorage.setItem('spark-ask-before-edits', askBeforeEdits ? 'on' : 'off'); } catch {} }, [askBeforeEdits]);
  useEffect(() => { try { localStorage.setItem('spark-enter-to-send', enterToSend ? 'on' : 'off'); } catch {} }, [enterToSend]);
  const [prompt, setPrompt] = useState('');
  const [tree, setTree] = useState<any[]>([]);
  const [openFiles, setOpenFiles] = useState<{ path: string; content: string; dirty: boolean }[]>([]);
  const [filePath, setFilePath] = useState('');
  const [search, setSearch] = useState('');
  const [searchHits, setSearchHits] = useState<string[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [command, setCommand] = useState('');
  const [previewUrl, setPreviewUrl] = useState('http://localhost:5173');
  const [testing, setTesting] = useState(false);
  const [providerResult, setProviderResult] = useState('');
  const [providerModels, setProviderModels] = useState<string[]>([]);
  const [providerMetadata, setProviderMetadata] = useState<Record<string, any>>({});
  const [providerConnection, setProviderConnection] = useState<'checking' | 'connected' | 'disconnected'>('checking');
  const [externalModels, setExternalModels] = useState<string[]>([]);
  const [externalKey, setExternalKey] = useState('');
  const [externalKeySaved, setExternalKeySaved] = useState(false);
  const [externalKeySecure, setExternalKeySecure] = useState(false);
  const [showExternalKey, setShowExternalKey] = useState(false);
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [openrouterKeySaved, setOpenrouterKeySaved] = useState(false);
  const [showOpenRouterKey, setShowOpenRouterKey] = useState(false);
  const [openrouterModels, setOpenrouterModels] = useState<string[]>([]);
  const [geminiKey, setGeminiKey] = useState('');
  const [geminiKeySaved, setGeminiKeySaved] = useState(false);
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [geminiModels, setGeminiModels] = useState<string[]>([]);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [workspaceNotice, setWorkspaceNotice] = useState('');
  const [fallbackNotice, setFallbackNotice] = useState('');
  const conversationRef = useRef<HTMLDivElement | null>(null);
  const autoFollowRef = useRef(true);
  const scrollRafRef = useRef<number | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  const [github, setGithub] = useState({ connected: false, login: '' });
  const [githubRepos, setGithubRepos] = useState<any[]>([]);
  const [githubBranches, setGithubBranches] = useState<string[]>([]);
  const [githubSelectedRepo, setGithubSelectedRepo] = useState('');
  const [directorConfig, setDirectorConfig] = useState<DirectorConfig>({
    directorModel: 'auto',
    directorProvider: 'inherit',
    maxWorkers: 4,
    maxTotalRequests: 60,
    maxTotalTokens: 0,
    requireIntegrationApproval: true,
    workers: [
      { id: 'architect', name: 'Architect', role: 'Architecture, technical design, interfaces, and planning', enabled: true, provider: 'inherit', model: 'auto' },
      { id: 'frontend', name: 'Frontend Engineer', role: 'UI, components, styling, and client-side behavior', enabled: true, provider: 'inherit', model: 'auto' },
      { id: 'backend', name: 'Backend Engineer', role: 'APIs, data models, services, and backend logic', enabled: true, provider: 'inherit', model: 'auto' },
      { id: 'qa', name: 'QA Engineer', role: 'Tests, bug detection, verification, and code review', enabled: true, provider: 'inherit', model: 'auto' },
    ],
  });
  const [directorRuns, setDirectorRuns] = useState<DirectorRunRecord[]>([]);
  const [directorEvents, setDirectorEvents] = useState<Record<string, DirectorEvent[]>>({});
  const [githubCode, setGithubCode] = useState('');
  const [githubMessage, setGithubMessage] = useState('');
  const [gitStatus, setGitStatus] = useState('');
  const [gitDiff, setGitDiff] = useState('');
  const [error, setError] = useState('');
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [selectedDiffTaskId, setSelectedDiffTaskId] = useState<string | null>(null);

  const [directLive, setDirectLive] = useState<Record<string, string>>({});
  const { coreTasks, liveTextByChat, liveStepsByChat, activityByChat, runningChats, setRunningChats, approvals, respondApproval, refreshTasks } = useTasks();
  const chat = chats.find(c => c.id === activeChat);
  const effectiveProjectId = chat ? (chat.projectId || null) : (activeProject || null);
  const project = effectiveProjectId ? projects.find(p => p.id === effectiveProjectId) : undefined;
  const sendingChatsRef = useRef<Set<string>>(new Set());

  const patchChat = useCallback((id: string, fn: (c: Chat) => Chat) => setChats(old => old.map(c => (c.id === id ? fn(c) : c))), []);


  useEffect(() => {
    (async () => {
      const d = await window.spark.loadData();
      setProjects(d.projects || []);
      const normalizedChats: Chat[] = Array.isArray(d.chats)
        ? d.chats.map((c: any) => ({ ...c, projectId: c.projectId || null }))
        : [];
      setChats(normalizedChats);
      const loadedProvider = d.provider || {
        name: 'Shared AI', mode: 'shared', baseUrl: 'https://spark-code-atiu.onrender.com',
        remoteBaseUrl: 'https://spark-code-atiu.onrender.com', localBaseUrl: 'http://127.0.0.1:31415/v1',
        model: 'auto', selectedProvider: 'auto', fallbackModels: [], maxFallbackAttempts: 2, externalBaseUrl: 'https://api.openai.com',
      };
      loadedProvider.fallbackModels = Array.isArray(loadedProvider.fallbackModels) ? loadedProvider.fallbackModels : [];
      loadedProvider.maxFallbackAttempts = Number.isFinite(loadedProvider.maxFallbackAttempts) ? Math.max(0, Math.min(5, loadedProvider.maxFallbackAttempts)) : 2;
      loadedProvider.externalBaseUrl = loadedProvider.externalBaseUrl || 'https://api.openai.com';
      if (loadedProvider.baseUrl === 'http://localhost:3001/v1') loadedProvider.baseUrl = '';
      setProvider(loadedProvider);
      setDataLoaded(true);
      setActiveChat(normalizedChats[0]?.id || '');
      setActiveProject(normalizedChats[0]?.projectId || '');
      setTasks(await window.spark.listTasks());
      const sec = await window.spark.externalStatus();
      setExternalKeySaved(sec.configured);
      setExternalKeySecure(sec.secureStorage);
      const orSec = await window.spark.openrouterStatus?.().catch(() => ({ configured: false }));
      setOpenrouterKeySaved(!!orSec?.configured);
      const gemSec = await window.spark.geminiStatus?.().catch(() => ({ configured: false }));
      setGeminiKeySaved(!!gemSec?.configured);
      if (d.directorConfig) setDirectorConfig(d.directorConfig);
      else {
        const defCfg = await window.spark.directorDefaultConfig?.().catch(() => null);
        if (defCfg) setDirectorConfig(defCfg);
      }
      const dRuns = await window.spark.directorList?.().catch(() => []);
      if (Array.isArray(dRuns)) setDirectorRuns(dRuns);
    })();
    window.spark.onTask((t: Task) => setTasks(old => [t, ...old.filter(x => x.id !== t.id)]));
    window.spark.onChatDelta?.((e: any) => {
      if (e?.chatId && typeof e.text === 'string') setDirectLive(prev => ({ ...prev, [e.chatId]: (prev[e.chatId] || '') + e.text }));
    });
    window.spark.onAgentEvent((e: any) => {
      if (e.previewUrl) setPreviewUrl(e.previewUrl);
      if (typeof e.text === 'string' && (e.text.startsWith('Fallback:') || e.text.startsWith('Switched to fallback'))) {
        setFallbackNotice(e.text);
      }
    });
    const unsubDirector = window.spark.onDirectorEvent?.((ev: DirectorEvent) => {
      setDirectorEvents(prev => ({
        ...prev,
        [ev.runId]: [...(prev[ev.runId] || []).slice(-199), ev],
      }));
      void window.spark.directorGet?.(ev.runId).then((r: DirectorRunRecord | null) => {
        if (r) setDirectorRuns(old => [r, ...old.filter(x => x.id !== r.id)]);
      });
    });
    return () => { unsubDirector?.(); };
  }, []);

  const saveTimerRef = useRef<Promise<any>>(Promise.resolve());
  useEffect(() => {
    if (dataLoaded) {
      saveTimerRef.current = window.spark.saveData({ projects, chats, provider, directorConfig }).catch(() => {});
    }
  }, [projects, chats, provider, directorConfig, dataLoaded]);

  useEffect(() => {
    if (!dataLoaded) return;
    let alive = true;
    // Model lists never carry over from another mode.
    setProviderModels([]);
    setProviderMetadata({});
    setProviderConnection('checking');
    setProviderResult('');
    const timer = window.setTimeout(() => saveTimerRef.current.finally(() => {
      if (!alive) return;
      // The main process tests the SAVED active mode, i.e. exactly what a chat request will use.
      const promise = window.spark.testProvider();
      promise.then((r: any) => {
        if (!alive) return;
        setProviderModels(r.models || []);
        setProviderMetadata(r.metadata || {});
        setProviderConnection(r.ok ? 'connected' : 'disconnected');
        setProviderResult(r.message || '');
      }).catch((e: any) => {
        if (alive) {
          setProviderConnection('disconnected');
          setProviderResult(e.message || 'Could not connect to provider.');
        }
      });
    }), 400);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [dataLoaded, provider.mode, provider.baseUrl, provider.localBaseUrl, (provider as any).personalProvider]);

  useEffect(() => {
    if (externalKeySaved) {
      window.spark.externalModels(provider.externalBaseUrl).then((models: string[]) => setExternalModels(models)).catch(() => setExternalModels([]));
    } else setExternalModels([]);
  }, [externalKeySaved, provider.externalBaseUrl]);

  useEffect(() => {
    if (openrouterKeySaved) {
      window.spark.openrouterModels?.().then((models: string[]) => setOpenrouterModels(models)).catch(() => setOpenrouterModels([]));
    } else setOpenrouterModels([]);
  }, [openrouterKeySaved]);

  useEffect(() => {
    if (geminiKeySaved) {
      window.spark.geminiModels?.().then((models: string[]) => setGeminiModels(models)).catch(() => setGeminiModels([]));
    } else setGeminiModels([]);
  }, [geminiKeySaved]);

  useEffect(() => {
    window.spark.githubStatus().then((status: any) => {
      setGithub(status);
      if (status.connected) window.spark.githubRepos().then(setGithubRepos);
    });
    window.spark.onGithub((event: any) => {
      if (event.status === 'connected') {
        setGithub({ connected: true, login: event.login || '' });
        setGithubCode('');
        setGithubMessage('GitHub connected.');
        window.spark.githubRepos().then(setGithubRepos);
      } else if (event.status === 'disconnected') {
        setGithub({ connected: false, login: '' });
        setGithubRepos([]);
        setGithubBranches([]);
        setGithubMessage('GitHub disconnected.');
      } else setGithubMessage(event.message || 'GitHub sign-in failed.');
    });
  }, []);

  useEffect(() => {
    if (project) window.spark.listFiles(project.path, '.').then(setTree).catch(() => setTree([]));
    else { setTree([]); setOpenFiles([]); setFilePath(''); }
    if (project) void refreshGit(); else { setGitStatus(''); setGitDiff(''); }
  }, [project?.path]);

  const newChat = useCallback((projectIdOverride?: string | null) => {
    const pid = projectIdOverride !== undefined ? projectIdOverride : (activeProject || null);
    const c: Chat = { id: uid(), projectId: pid, title: 'New chat', model: provider.model || 'auto', messages: [], updatedAt: now() };
    setChats(x => [c, ...x]);
    setActiveChat(c.id);
    setPage('chat');
    setWorkPanelTab(null);
    setPrompt('');
    setError('');
  }, [activeProject, provider.model]);

  const renameChat = (id: string, title: string) => {
    patchChat(id, c => ({ ...c, title }));
  };

  const deleteChat = (id: string) => {
    const remaining = chats.filter(c => c.id !== id);
    setChats(remaining);
    if (activeChat === id) {
      setActiveChat(remaining[0]?.id || '');
      setActiveProject(remaining[0]?.projectId || '');
    }
  };

  const confirmWorkspaceChangeIfBusy = () => {
    if (!isChatBusy) return true;
    return window.confirm('A task is currently running in this chat. Changing or removing the workspace will apply to subsequent operations. Continue?');
  };

  const detachWorkspace = () => {
    if (!confirmWorkspaceChangeIfBusy()) return;
    if (project?.path) void window.spark.stopPreview?.(project.path);
    setActiveProject('');
    setWorkPanelTab(null);
    setWorkspaceMenuOpen(false);
    if (chat && chat.projectId) patchChat(chat.id, c => ({ ...c, projectId: null }));
    setWorkspaceNotice('Workspace removed. Continuing in Chat mode.');
  };

  const refreshGit = async () => {
    if (!project) return;
    try {
      const [r, d] = await Promise.all([window.spark.git(project.path, 'status --short --branch'), window.spark.git(project.path, 'diff --no-ext-diff')]);
      setGitStatus(r.stdout);
      setGitDiff(d.stdout);
    } catch (e: any) { setGitStatus(e.message); }
  };

  const attachProjectToCurrentChat = async (p: Project, resumeTask?: TaskRecord) => {
    setProjects(old => (old.some(x => x.path === p.path) ? old : [p, ...old]));
    setActiveProject(p.id);
    setPage('chat');
    let targetChatId = chat?.id || '';
    if (chat) {
      patchChat(chat.id, c => ({ ...c, projectId: p.id }));
    } else {
      const c: Chat = { id: uid(), projectId: p.id, title: 'New chat', model: provider.model || 'auto', messages: [], updatedAt: now() };
      setChats(old => [c, ...old]);
      setActiveChat(c.id);
      targetChatId = c.id;
    }
    if (resumeTask && targetChatId) {
      setRunningChats(prev => ({ ...prev, [targetChatId]: true }));
      try {
        const result = await window.spark.resumeTaskWithWorkspace({
          taskId: resumeTask.id,
          root: p.path,
          projectId: p.id,
          history: (chat?.messages || []).map(m => ({ role: m.role, content: m.content })),
        });
        await refreshTasks();
        if (result.previewUrl) setPreviewUrl(result.previewUrl);
        if (result.changes?.length) await refreshGit();
      } catch (e: any) {
        setError(e.message);
      } finally {
        setRunningChats(prev => ({ ...prev, [targetChatId]: false }));
      }
    }
  };

  const addProject = async (resumeTask?: TaskRecord) => {
    try {
      if (!resumeTask && !confirmWorkspaceChangeIfBusy()) return;
      const prevName = project?.name;
      const p = await window.spark.pickWorkspace();
      if (!p) return;
      setWorkspaceMenuOpen(false);
      await attachProjectToCurrentChat(p, resumeTask);
      setWorkspaceNotice(prevName ? `Switched workspace to ${p.name}` : `Workspace set to ${p.name}`);
    } catch (e: any) { setError(e.message); }
  };

  const createProject = async () => {
    try {
      const p = await window.spark.createProject(newProjectName);
      setNewProjectOpen(false);
      setNewProjectName('');
      await attachProjectToCurrentChat(p);
    } catch (e: any) { setError(e.message); }
  };

  const openFile = async (path: string) => {
    if (!project) return;
    try {
      const found = openFiles.find(f => f.path === path);
      if (found) { setFilePath(path); setWorkPanelTab('code'); return; }
      const x = await window.spark.readFile(project.path, path);
      setOpenFiles([...openFiles, { path, content: x.content, dirty: false }]);
      setFilePath(path);
      setWorkPanelTab('code');
    } catch (e: any) { setError(e.message); }
  };

  const sendPrompt = async (overrideText?: string, targetChatId?: string) => {
    const isRetry = typeof overrideText === 'string';
    const rawText = isRetry ? overrideText : prompt;
    if (!rawText.trim()) return;
    let target = targetChatId ? chats.find(c => c.id === targetChatId) : chat;
    let targetProj = target?.projectId ? projects.find(p => p.id === target?.projectId) : project;
    if (!target) {
      const c: Chat = { id: uid(), projectId: activeProject || null, title: 'New chat', model: provider.model || 'auto', messages: [], updatedAt: now() };
      setChats(x => [c, ...x]);
      setActiveChat(c.id);
      target = c;
      targetProj = c.projectId ? projects.find(p => p.id === c.projectId) : undefined;
    }
    const targetId = target.id;
    if (runningChats[targetId] || sendingChatsRef.current.has(targetId)) return;

    const userText = rawText.trim();
    const nextTitle = (target.title === 'New chat' || target.title === 'New conversation' || !target.title) && isMeaningfulPrompt(userText)
      ? generateChatTitle(userText)
      : target.title;

    if (!isRetry) setPrompt('');
    setError('');
    autoFollowRef.current = true;
    setShowJumpToLatest(false);
    sendingChatsRef.current.add(targetId);
    setRunningChats(prev => ({ ...prev, [targetId]: true }));

    const baseMessages = isRetry && target.messages[target.messages.length - 1]?.role === 'assistant' && target.messages[target.messages.length - 1]?.interrupted
      ? target.messages.slice(0, -1)
      : target.messages;
    const nextUserMessages = isRetry && baseMessages[baseMessages.length - 1]?.role === 'user' && baseMessages[baseMessages.length - 1]?.content === userText
      ? baseMessages
      : [...baseMessages, { role: 'user' as const, content: userText }];

    patchChat(targetId, c => ({ ...c, title: nextTitle, messages: nextUserMessages, updatedAt: now() }));

    const klass = classifyMessage(userText, { hasWorkspace: !!targetProj?.path });
    if (isDirectChat(klass)) {
      // Instant conversation: no task, no tools, no terminal. Streams straight from the saved route.
      setDirectLive(prev => ({ ...prev, [targetId]: '' }));
      patchChat(targetId, c => ({ ...c, messages: c.messages.map((m, i) => (i === c.messages.length - 1 && m.role === 'user' ? { ...m, direct: true, at: now() } : m)) }));
      try {
        const history = nextUserMessages.map(m => ({ role: m.role, content: m.content }));
        const r = await window.spark.chatDirect({ chatId: targetId, userMessage: userText, history: history.slice(0, -1).slice(-12), model: target.model || provider.model });
        const text = r.ok ? r.answer : (r.answer ? `${r.answer}\n\n(Stopped.)` : (r.interrupted ? 'Stopped.' : `I couldn't get a reply: ${r.error || 'unknown error'}`));
        patchChat(targetId, c => ({ ...c, messages: [...c.messages, { role: 'assistant', content: text, direct: true, at: now(), interrupted: !r.ok }], updatedAt: now() }));
      } catch (e: any) {
        patchChat(targetId, c => ({ ...c, messages: [...c.messages, { role: 'assistant', content: `I couldn't get a reply: ${e.message}`, direct: true, at: now(), interrupted: true }] }));
      } finally {
        setDirectLive(prev => ({ ...prev, [targetId]: '' }));
        sendingChatsRef.current.delete(targetId);
        setRunningChats(prev => ({ ...prev, [targetId]: false }));
      }
      return;
    }

    try {
      const history = nextUserMessages.map(m => ({ role: m.role, content: m.content }));
      const result = await window.spark.runAgent({
        root: targetProj?.path || '',
        chatId: targetId,
        projectId: targetProj?.id || null,
        userMessage: (!isRetry && attachActiveFile && filePath && targetProj?.path === project?.path)
          ? `${userText}\n\n(Context: the user currently has \`${filePath}\` open in the editor${openFiles.find(f => f.path === filePath)?.dirty ? ', with unsaved edits' : ''}.)`
          : userText,
        history: history.slice(0, -1),
        model: target.model || provider.model,
        askBeforeEdits,
        browserAccess,
      });
      await refreshTasks();
      // A build request with no folder open gets a managed project; attach it to this chat.
      if (result.project) {
        setProjects(old => (old.some(x => x.path === result.project.path) ? old : [result.project, ...old]));
        setActiveProject(result.project.id);
      }
      const previewNote = result.preview && !result.preview.ok && result.preview.kind !== 'none'
        ? `\n\nThe preview could not start. ${result.preview.message}`
        : '';
      patchChat(targetId, c => ({
        ...c,
        projectId: result.project ? result.project.id : c.projectId,
        title: (c.title === 'New chat' || c.title === 'New conversation' || !c.title) ? nextTitle : c.title,
        messages: [...c.messages, {
          role: 'assistant',
          content: (result.answer || (result.error ? `Task failed: ${result.error}` : 'Done.')) + previewNote,
          steps: result.stages || [],
          interrupted: !!result.interrupted || result.status === 'failed',
          changes: result.changes || [],
          diffs: result.diffs || [],
        }],
        updatedAt: now(),
      }));
      if (result.previewUrl) setPreviewUrl(result.previewUrl);
      if (result.preview?.ok && result.preview.url) { setPreviewUrl(result.preview.url); setWorkPanelTab('preview'); }
      if (result.changes?.length) await refreshGit();
    } catch (e: any) {
      await refreshTasks();
      patchChat(targetId, c => ({
        ...c,
        title: (c.title === 'New chat' || c.title === 'New conversation' || !c.title) ? nextTitle : c.title,
        messages: [...c.messages, { role: 'assistant', content: `Task failed: ${e.message}`, interrupted: true }],
      }));
    } finally {
      sendingChatsRef.current.delete(targetId);
      setRunningChats(prev => ({ ...prev, [targetId]: false }));
    }
  };

  useEffect(() => {
    // Below 1040px the side panel overlays the editor, so collapse it when the window shrinks past that point.
    let wasWide = window.innerWidth >= 1040;
    const onResize = () => { const wide = window.innerWidth >= 1040; if (wasWide && !wide) setSideOpen(false); wasWide = wide; };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const showSide = (view: SideView) => {
    setPage('chat');
    setSideView(view);
    setSideOpen(true);
    if (view === 'git') void refreshGit();
  };
  const focusAi = () => {
    setPage('chat');
    setAiOpen(true);
    setTimeout(() => composerRef.current?.focus(), 30);
  };
  const saveRef = useRef<() => void>(() => {});
  const handlersRef = useRef({ showSide, focusAi });
  handlersRef.current = { showSide, focusAi };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      const h = handlersRef.current;
      if (k === 'k' && !e.shiftKey && !e.altKey) { e.preventDefault(); setPaletteOpen(o => !o); }
      else if (k === 's' && !e.shiftKey) { e.preventDefault(); saveRef.current(); }
      else if (k === 'b' && e.altKey) { e.preventDefault(); setAiOpen(o => !o); }
      else if (k === 'b' && !e.shiftKey) { e.preventDefault(); setSideOpen(o => !o); }
      else if (e.key === '`' || (k === 'j' && !e.shiftKey)) { e.preventDefault(); setTerminalOpen(o => !o); }
      else if (k === 'l' && !e.shiftKey) { e.preventDefault(); h.focusAi(); }
      else if (e.key === ',') { e.preventDefault(); setPage('settings'); }
      else if (e.shiftKey && k === 'e') { e.preventDefault(); h.showSide('explorer'); }
      else if (e.shiftKey && k === 'f') { e.preventDefault(); h.showSide('search'); }
      else if (e.shiftKey && k === 'g') { e.preventDefault(); h.showSide('git'); }
      else if (e.shiftKey && k === 'h') { e.preventDefault(); h.showSide('chats'); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const paletteActions: PaletteAction[] = [
    { id: 'new-chat', label: 'New chat', run: () => { newChat(null); setAiOpen(true); setPage('chat'); } },
    { id: 'new-project', label: 'Create new project', run: () => setNewProjectOpen(true) },
    { id: 'attach-ws', label: 'Attach workspace folder to chat', run: () => void addProject() },
    { id: 'search-files', label: 'Search workspace files', hint: 'Ctrl+Shift+F', run: () => showSide('search') },
    ...(project ? [
      { id: 'detach-ws', label: 'Detach workspace (Chat mode)', run: detachWorkspace },
      { id: 'wp-diff', label: 'View changes / Diff panel', run: () => { setPage('chat'); setWorkPanelTab('diff'); } },
      { id: 'wp-files', label: 'Show Explorer', hint: 'Ctrl+Shift+E', run: () => showSide('explorer') },
      { id: 'wp-terminal', label: 'Toggle Terminal', hint: 'Ctrl+`', run: () => setTerminalOpen(o => !o) },
      { id: 'wp-preview', label: 'Open Preview panel', run: () => { setPage('chat'); setWorkPanelTab('preview'); } },
      { id: 'wp-verify', label: 'Open Verification panel', run: () => { setPage('chat'); setWorkPanelTab('verification'); } },
      { id: 'wp-director', label: 'Open Multi-Agent Director Mode', run: () => { setPage('chat'); setWorkPanelTab('director'); } },
    ] : []),
    { id: 'toggle-theme', label: theme === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode', run: toggleTheme },
    { id: 'focus-ai', label: 'Focus AI panel', hint: 'Ctrl+L', run: () => focusAi() },
    { id: 'toggle-side', label: 'Toggle side bar', hint: 'Ctrl+B', run: () => setSideOpen(o => !o) },
    { id: 'toggle-ai', label: 'Toggle AI panel', hint: 'Ctrl+Alt+B', run: () => setAiOpen(o => !o) },
    { id: 'settings', label: 'Open Settings', hint: 'Ctrl+,', run: () => setPage('settings') },
  ];

  const saveFile = async () => {
    const f = openFiles.find(x => x.path === filePath);
    if (!f || !project) return;
    try {
      await window.spark.writeFile(project.path, f.path, f.content);
      setOpenFiles(old => old.map(x => (x.path === f.path ? { ...x, dirty: false } : x)));
      await refreshGit();
    } catch (e: any) { setError(`Could not save ${f.path}: ${e.message || e}`); }
  };
  saveRef.current = () => { if (openFiles.find(x => x.path === filePath)?.dirty) void saveFile(); };

  const runTerminal = async () => {
    if (!project || !command.trim()) return;
    try {
      const t = await window.spark.startTask(command, project.path);
      setTasks(old => [t, ...old.filter(x => x.id !== t.id)]);
      setCommand('');
    } catch (e: any) { setError(e.message); }
  };

  const chooseProviderModel = (value: string) => {
    const selectedProvider = provider.mode === 'local' ? 'local' : value.startsWith('openai:') ? 'openai' : value.includes(':') ? value.split(':')[0] : 'auto';
    if (chat) patchChat(chat.id, c => ({ ...c, model: value }));
    setProvider(current => ({ ...current, model: value, selectedProvider, ...(current.mode === 'local' ? { localModel: value } : current.mode === 'personal' ? { personalModel: value } : { remoteModel: value }) }));
  };

  const saveExternalKey = async () => {
    try {
      const r = await window.spark.saveExternalKey(externalKey);
      setExternalKey('');
      setExternalKeySaved(true);
      setExternalKeySecure(r.secureStorage);
      setProviderResult('OpenAI-compatible key saved securely.');
    } catch (e: any) { setProviderResult(e.message); }
  };

  const removeExternalKey = async () => {
    await window.spark.removeExternalKey();
    setExternalKey('');
    setExternalKeySaved(false);
    setExternalModels([]);
    setProvider({ ...provider, fallbackModels: (provider.fallbackModels || []).filter((m: string) => !m.startsWith('openai:')), model: provider.model.startsWith('openai:') ? 'auto' : provider.model });
    setProviderResult('External provider key removed.');
  };

  const testExternalProvider = async () => {
    setTesting(true);
    setProviderResult('');
    try {
      const r = await window.spark.testExternal(provider.externalBaseUrl);
      setProviderResult(r.message);
      if (r.ok) setExternalModels(r.models || []);
    } finally { setTesting(false); }
  };

  const saveOpenRouterKey = async () => {
    try {
      await window.spark.saveOpenRouterKey(openrouterKey);
      setOpenrouterKey('');
      setOpenrouterKeySaved(true);
      setProviderResult('OpenRouter fallback key saved securely.');
    } catch (e: any) { setProviderResult(e.message); }
  };

  const removeOpenRouterKey = async () => {
    await window.spark.removeOpenRouterKey();
    setOpenrouterKey('');
    setOpenrouterKeySaved(false);
    setOpenrouterModels([]);
    setProviderResult('OpenRouter fallback key removed.');
  };

  const testOpenRouter = async () => {
    setTesting(true);
    setProviderResult('');
    try {
      const r = await window.spark.testOpenRouter();
      setProviderResult(r.message);
      if (r.ok) setOpenrouterModels(r.models || []);
    } finally { setTesting(false); }
  };

  const saveGeminiKey = async () => {
    try {
      await window.spark.saveGeminiKey(geminiKey);
      setGeminiKey('');
      setGeminiKeySaved(true);
      setProviderResult('Gemini API key saved securely.');
    } catch (e: any) { setProviderResult(e.message); }
  };

  const removeGeminiKey = async () => {
    await window.spark.removeGeminiKey();
    setGeminiKey('');
    setGeminiKeySaved(false);
    setGeminiModels([]);
    setProviderResult('Gemini API key removed.');
  };

  const testGemini = async () => {
    setTesting(true);
    setProviderResult('');
    try {
      const r = await window.spark.testGemini();
      setProviderResult(r.message);
      if (r.ok) setGeminiModels(r.models || []);
    } finally { setTesting(false); }
  };

  const connectGitHub = async () => {
    const result = await window.spark.githubStart();
    if (result.ok) {
      setGithubCode(result.userCode);
      setGithubMessage('Enter the displayed code in the GitHub page opened by Spark Code.');
    } else setGithubMessage(result.message);
  };

  const refreshGitHubRepos = async () => setGithubRepos(await window.spark.githubRepos());
  const chooseGitHubRepo = async (repo: string) => { setGithubSelectedRepo(repo); setGithubBranches(await window.spark.githubBranches(repo)); };
  const cloneGitHubRepo = async (repo: string) => {
    try {
      const p = await window.spark.githubClone(repo);
      if (p) await attachProjectToCurrentChat(p);
    } catch (e: any) { setGithubMessage(e.message); }
  };

  const switchProject = (id: string) => {
    if (activeProject === id) {
      setActiveProject('');
      setChatScope('all');
      return;
    }
    setActiveProject(id);
    setChatScope('project');
    setPage('chat');
  };

  // Switching modes keeps every conversation; only a chat whose model belongs
  // to another mode falls back to Auto so the next request is routed correctly.
  const lastModeRef = useRef<string | null>(null);
  useEffect(() => {
    if (!dataLoaded) return;
    const m = modeOf(provider.mode);
    if (lastModeRef.current && lastModeRef.current !== m) {
      setChats(list => list.map(c => (c.model && !modelFitsMode(m, c.model) ? { ...c, model: 'auto' } : c)));
      setProvider(cur => (modelFitsMode(m, cur.model || 'auto') ? cur : { ...cur, model: 'auto' }));
    }
    lastModeRef.current = m;
  }, [dataLoaded, provider.mode]);

  // Each mode only ever shows its own models: Local = the local server's list,
  // Shared = the hosted backend's list, Own key = the user's own providers.
  const activeMode = modeOf(provider.mode);
  const selectableModels = activeMode === 'personal'
    ? [...new Set(['auto', ...providerModels, ...geminiModels, ...externalModels, ...openrouterModels])]
    : [...new Set([...(activeMode === 'local' ? ['auto', 'auto:fast'] : ['auto']), ...providerModels])];
  const previewRunning = tasks.some(t => t.status === 'running' && t.previewUrl === previewUrl);

  const chatCoreTasks = chat
    ? [...coreTasks.filter(t => t.chatId === chat.id)].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    : [];
  const isChatBusy = !!(chat && runningChats[chat.id]);

  // Direct (instant) messages and agent tasks share one chronological timeline.
  const directMsgs = chat ? chat.messages.filter(m => m.direct) : [];
  const lastMsg = chat?.messages[chat.messages.length - 1];
  const directPending = !!(chat && isChatBusy && lastMsg?.role === 'user' && lastMsg.direct);
  const timeline: any[] | null = chat && (chatCoreTasks.length > 0 || directMsgs.length > 0)
    ? [
        ...chatCoreTasks.map(t => ({ at: t.createdAt, key: t.id, task: t })),
        ...directMsgs.map((m, i) => ({ at: m.at || '', key: `d${i}`, msg: m })),
        ...(directPending ? [{ at: '\uffff', key: 'live', msg: { role: 'assistant' as const, content: directLive[chat.id] || '', live: true } }] : []),
      ].sort((a, b) => a.at.localeCompare(b.at))
    : null;
  const directBubble = (m: any, key: string) => (
    <div className={`message ${m.role}`} key={key}>
      <div className="message-body">
        {m.role === 'assistant' && (
          <div className="message-name"><img className="assistant-mark" src={sparkMark} alt="" /><span>Spark</span>{chat?.model && chat?.model !== 'auto' && <span className="message-model"><ModelMark model={chat?.model} size={13} />{chat?.model}</span>}</div>
        )}
        {m.content ? <MessageContent content={m.content} /> : <div className="working-state subtle" role="status"><LoaderCircle size={12} className="spin" /><span>Thinking…</span></div>}
      </div>
    </div>
  );

  const isNearBottom = (el: HTMLDivElement) => el.scrollHeight - el.scrollTop - el.clientHeight <= 48;

  const scheduleScrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = conversationRef.current;
    if (!el) return;
    if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const target = conversationRef.current;
      if (!target) return;
      target.scrollTo({ top: target.scrollHeight, behavior });
    });
  }, []);

  const handleConversationScroll = () => {
    const el = conversationRef.current;
    if (!el) return;
    const near = isNearBottom(el);
    autoFollowRef.current = near;
    if (near) setShowJumpToLatest(false);
  };

  const jumpToLatest = () => {
    autoFollowRef.current = true;
    setShowJumpToLatest(false);
    scheduleScrollToBottom('smooth');
  };

  useEffect(() => {
    autoFollowRef.current = true;
    setShowJumpToLatest(false);
    scheduleScrollToBottom('auto');
  }, [activeChat, scheduleScrollToBottom]);

  const activeLiveText = chat ? (liveTextByChat[chat.id] || '') : '';
  const activeTaskCount = chatCoreTasks.length;
  const activeMsgCount = chat?.messages.length || 0;
  const activeLastTaskStatus = chatCoreTasks[chatCoreTasks.length - 1]?.status || '';
  const activeLastTaskRespLen = chatCoreTasks[chatCoreTasks.length - 1]?.finalResponse?.length || 0;

  useEffect(() => {
    const el = conversationRef.current;
    if (!el) return;
    if (autoFollowRef.current) {
      scheduleScrollToBottom(activeLiveText ? 'auto' : 'smooth');
    } else if (el.scrollHeight - el.scrollTop - el.clientHeight > 48) {
      setShowJumpToLatest(true);
    }
  }, [activeChat, activeTaskCount, activeMsgCount, activeLiveText, activeLastTaskStatus, activeLastTaskRespLen, scheduleScrollToBottom]);

  useEffect(() => {
    const el = conversationRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (autoFollowRef.current) {
        scheduleScrollToBottom('auto');
      }
    });
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => {
      ro.disconnect();
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [activeChat, activeTaskCount, activeMsgCount, scheduleScrollToBottom]);

  const diffSourceTask = selectedDiffTaskId
    ? coreTasks.find(t => t.id === selectedDiffTaskId)
    : [...chatCoreTasks].reverse().find(t => (t.diffs?.length || 0) > 0 || !!t.verification);
  const allDiffs: FileChangeRecord[] = diffSourceTask?.diffs || [];

  const gitInfo = parseGitStatus(gitStatus);
  const dirtyPaths = new Set(openFiles.filter(f => f.dirty).map(f => f.path));
  const activeModel = chat?.model || provider.model || 'auto';
  const hasProject = !!project;
  const homeMode = !hasProject;
  const emptyChat = !chatCoreTasks.length && !chat?.messages.length;
  const openSettings = (section: SettingsSection = 'appearance') => { setSettingsSection(section); setPage('settings'); setHomeSideOpen(false); };
  useEffect(() => { document.body.classList.toggle('home-mode', homeMode); return () => document.body.classList.remove('home-mode'); }, [homeMode]);

  const composerEl = (
                    <Composer
                      project={project}
                      prompt={prompt}
                      setPrompt={setPrompt}
                      isBusy={isChatBusy}
                      selectedModel={chat?.model || provider.model || 'auto'}
                      selectableModels={selectableModels}
                      onSelectModel={chooseProviderModel}
                      onConnectModels={() => openSettings('models')}
                      onSend={() => void sendPrompt()}
                      onStop={() => { if (chat) void window.spark.stopAgent(chat.id); }}
                      onAttachWorkspace={() => void addProject()}
                      onNewProject={() => setNewProjectOpen(true)}
                      onDetachWorkspace={detachWorkspace}
                      ref={composerRef}
                      providerMode={provider.mode}
                      connection={providerConnection}
                      hasModels={selectableModels.some(x => x !== 'auto' && x !== 'auto:fast')}
                      activeFile={filePath}
                      attachActiveFile={attachActiveFile}
                      setAttachActiveFile={setAttachActiveFile}
                      askBeforeEdits={askBeforeEdits}
                      onToggleAskBeforeEdits={() => setAskBeforeEdits(v => !v)}
                      enterToSend={enterToSend}
                      variant={homeMode ? 'home' : 'panel'}
                    />
  );

  const githubCard = (
    <div className="provider-card github-provider-card">
                    <div className="provider-title"><div className="provider-icon">GH</div><div><h3>GitHub</h3><p>Connect to browse repositories and clone a workspace</p></div><span className={`connection ${github.connected ? 'connected' : ''}`}><i />{github.connected ? github.login || 'Connected' : 'Not connected'}</span></div>
                    <div className="provider-form">
                      <div className="settings-controls">{github.connected ? <><button className="secondary-btn" onClick={refreshGitHubRepos}><RefreshCw size={14} /> Refresh repositories</button><button className="danger-btn" onClick={() => window.spark.githubDisconnect()}><Trash2 size={14} /> Disconnect</button></> : <button className="primary-btn" onClick={connectGitHub}>Connect GitHub</button>}</div>
                      {githubCode && <div className="provider-result">GitHub device code: <strong>{githubCode}</strong></div>}
                      {githubMessage && <div className="field-hint">{githubMessage}</div>}
                      {github.connected && <><label>Accessible repositories</label><div className="settings-grid"><select className="text-field" value={githubSelectedRepo} onChange={e => chooseGitHubRepo(e.target.value)}><option value="">Select a repository</option>{githubRepos.map(repo => <option key={repo.id} value={repo.fullName}>{repo.fullName}{repo.private ? ' · private' : ''}</option>)}</select>{githubSelectedRepo && <div><div className="field-hint">Branches: {githubBranches.join(', ') || 'None found'}</div><button className="secondary-btn" onClick={() => cloneGitHubRepo(githubSelectedRepo)}><FolderOpen size={14} /> Clone into workspace</button></div>}</div></>}
                    </div>
                  </div>
  );

  const settingsNode = (
    <SettingsView
      section={settingsSection}
      onSection={setSettingsSection}
      onBack={() => setPage('chat')}
      sections={{
        appearance: <AppearanceSection preference={themePref} resolved={theme} onChange={setThemePref} />,
        models: (<>
                  <ProviderSettings provider={provider} setProvider={setProvider} models={providerModels} setModels={setProviderModels} metadata={providerMetadata} setMetadata={setProviderMetadata} connection={providerConnection} setConnection={setProviderConnection} result={providerResult} setResult={setProviderResult} testing={testing} setTesting={setTesting} />
                  <DirectorSettings config={directorConfig} setConfig={setDirectorConfig} availableModels={selectableModels} />
        </>),
        github: githubCard,
        permissions: <PermissionsSection askBeforeEdits={askBeforeEdits} onToggle={() => setAskBeforeEdits(v => !v)} browserAccess={browserAccess} onBrowserAccess={setBrowserAccess} />,
        general: <GeneralSection enterToSend={enterToSend} onToggle={() => setEnterToSend(v => !v)} />,
        about: <AboutSection />,
      }}
    />
  );

  const overlays = (
    <>
        {error && <div className="toast"><Activity size={15} />{error}<button onClick={() => setError('')}><X size={14} /></button></div>}
        {workspaceNotice && <div className="toast notice-toast"><FolderOpen size={15} />{workspaceNotice}<button onClick={() => setWorkspaceNotice('')}><X size={14} /></button></div>}
        {fallbackNotice && <div className="toast notice-toast"><RefreshCw size={15} />{fallbackNotice}<button onClick={() => setFallbackNotice('')}><X size={14} /></button></div>}
        <Approvals requests={approvals} onRespond={respondApproval} />
        <CommandPalette open={paletteOpen} actions={paletteActions} onClose={() => setPaletteOpen(false)} />
        {newProjectOpen && (
          <div className="project-overlay" role="presentation" onClick={e => { if (e.target === e.currentTarget) setNewProjectOpen(false); }}>
            <form className="project-dialog" onSubmit={e => { e.preventDefault(); void createProject(); }}>
              <div className="dialog-mark"><img src={sparkMark} alt="" /></div>
              <button className="dialog-close" type="button" onClick={() => setNewProjectOpen(false)} aria-label="Close"><X size={15} /></button>
              <span className="dialog-eyebrow">NEW LOCAL PROJECT</span>
              <h2>Start with a clean workspace.</h2>
              <p>Spark will create a project folder for you. No existing repository or folder selection needed.</p>
              <label htmlFor="new-project-name">Project name</label>
              <input id="new-project-name" autoFocus value={newProjectName} onChange={e => setNewProjectName(e.target.value)} placeholder="e.g. Sunny Side Studio" />
              <small className="project-location">Documents / Spark Code Projects / {newProjectName.trim() || 'Project name'}</small>
              <div className="dialog-actions"><button type="button" className="secondary-btn" onClick={() => setNewProjectOpen(false)}>Cancel</button><button type="submit" className="primary-btn" disabled={!newProjectName.trim()}><Plus size={14} /> Create project</button></div>
            </form>
          </div>
        )}
    </>
  );

  const aiPanel = (
                <aside className="ai-panel" style={hasProject ? { width: aiSize.size } : undefined} aria-label="AI assistant">
                  <div className="ai-head" hidden={homeMode}>
                    <span className="ai-title"><img src={sparkMark} alt="" /> Spark</span>
                    <span className="ai-chat-title" title={chat?.title}>{chat?.title || 'New chat'}</span>
                    <button type="button" className="icon-btn" onClick={() => newChat(null)} title="New chat" aria-label="New chat"><Plus size={15} /></button>
                    <button type="button" className="icon-btn" onClick={() => showSide('chats')} title="Chat history (Ctrl+Shift+H)" aria-label="Chat history"><MessageSquare size={14} /></button>
                  </div>
                  <section className={`chat-view ${chatCoreTasks.length || chat?.messages.length ? 'has-messages' : ''}`}>
                    {!chatCoreTasks.length && !chat?.messages.length ? (
                      homeMode ? (
                        <HomeScreen
                          github={github}
                          setupNeeded={!provider.baseUrl}
                          onOpenFolder={() => void addProject()}
                          onNewProject={() => setNewProjectOpen(true)}
                          onGitHub={() => openSettings('github')}
                          onSetup={() => openSettings('models')}
                        >{composerEl}</HomeScreen>
                      ) : (
                      <div className="welcome">
                        <img className="home-wordmark" src={sparkWordmark} alt="Spark Code" />
                        <h1>What should we build?</h1>
                  <p className="welcome-lede">{project ? `Spark can read, edit and run code in ${project.name}. Changes are shown as a diff you can review and undo.` : 'Chat with Spark, or open a folder so it can read, edit and run code in your project.'}</p>
                        {!provider.baseUrl && <button className="setup-callout" onClick={() => setPage('settings')}><ShieldCheck size={13} /> Configure Spark Code AI service <ChevronRight size={13} /></button>}
                      </div>
                      )
                    ) : (
                      <div className="conversation" ref={conversationRef} onScroll={handleConversationScroll}>
                        {timeline ? timeline.map((item: any) => {
                          if (item.msg) return directBubble(item.msg, item.key);
                          const t: TaskRecord = item.task;
                          const active = !['completed', 'failed', 'interrupted', 'cancelled'].includes(t.status);
                          return (
                            <TaskCard
                              key={t.id}
                              task={t}
                              isRunning={active}
                              liveText={active ? liveTextByChat[t.chatId] : undefined}
                              liveSteps={active ? liveStepsByChat[t.chatId] : undefined}
                              activity={activityByChat[t.chatId]}
                              onCancel={id => void window.spark.cancelCoreTask(id)}
                              onRetry={tk => void sendPrompt(tk.prompt, tk.chatId)}
                              onContinue={tk => void sendPrompt(`Continue the interrupted task: ${tk.prompt}`, tk.chatId)}
                              onAttachWorkspace={tk => void addProject(tk)}
                              onReviewChanges={tk => { setSelectedDiffTaskId(tk.id); setWorkPanelTab('diff'); }}
                              onOpenPreview={url => { setPreviewUrl(url); setWorkPanelTab('preview'); }}
                              onOpenTerminal={() => setWorkPanelTab('terminal')}
                              onOpenVerification={tk => { setSelectedDiffTaskId(tk.id); setWorkPanelTab('verification'); }}
                              onUndoTask={async id => { await window.spark.undoTaskChanges(id); await refreshTasks(); await refreshGit(); }}
                            />
                          );
                        }) : chat?.messages.map((m, i) => (
                          <div className={`message ${m.role}`} key={i}>
                            <div className="message-body">
                              {m.role === 'assistant' && <div className="message-name"><img className="assistant-mark" src={sparkMark} alt="" />Spark <span className="message-model"><ModelMark model={chat.model || provider.model} size={13} />{chat.model || provider.model}</span></div>}
                              <MessageContent content={m.content} />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    {showJumpToLatest && (
                      <button type="button" className="jump-latest-btn" onClick={jumpToLatest}>
                        <ArrowDown size={13} /> Jump to latest
                      </button>
                    )}

                    {provider.mode === 'shared' && providerConnection === 'disconnected' && externalModels.length === 0 && (
                      <div className="provider-offline-banner" role="status">
                        <Activity size={14} />
                        <span>{providerResult || 'Shared Spark Code AI is currently unavailable.'}</span>
                        <button type="button" className="secondary-btn" onClick={() => setPage('settings')}>Open Settings</button>
                      </div>
                    )}

                    {!(homeMode && emptyChat) && composerEl}
                  </section>

                </aside>
  );

  if (homeMode) {
    return (
      <div className={`ide ${theme}`}>
        <div className={`home-shell ${homeSideOpen ? 'side-open' : ''}`}>
          <HomeSidebar
            chats={chats}
            activeChat={activeChat}
            runningChats={runningChats}
            github={github}
            settingsActive={page === 'settings'}
            onNewSession={() => { newChat(null); setPage('chat'); setHomeSideOpen(false); focusAi(); }}
            onSelectChat={id => { const target = chats.find(c => c.id === id); setActiveChat(id); setActiveProject(target?.projectId || ''); setPage('chat'); setAiOpen(true); setHomeSideOpen(false); }}
            onRenameChat={renameChat}
            onDeleteChat={deleteChat}
            onOpenSettings={() => openSettings(settingsSection)}
            onClose={() => setHomeSideOpen(false)}
          />
          <div className="home-scrim" onClick={() => setHomeSideOpen(false)} />
          <main className="home-main">
            <div className="home-topbar">
              <button type="button" className="home-menu-btn" onClick={() => setHomeSideOpen(true)} aria-label="Open sessions"><Menu size={18} /></button>
              <button type="button" className={`gh-chip ${github.connected ? 'on' : ''}`} onClick={() => openSettings('github')} title={github.connected ? 'GitHub settings' : 'Connect GitHub'}>
                <GitBranch size={14} />{github.connected ? `GitHub: ${github.login || 'connected'}` : 'GitHub not connected'}<i />
              </button>
            </div>
            <div className="home-body">{page === 'settings' ? settingsNode : aiPanel}</div>
          </main>
        </div>
        {overlays}
      </div>
    );
  }

  return (
    <div className={`ide ${theme}`}>
      <TitleBar
        project={project}
        chatTitle={chat?.title}
        workspaceMenuOpen={workspaceMenuOpen}
        setWorkspaceMenuOpen={setWorkspaceMenuOpen}
        onOpenFolder={() => void addProject()}
        onNewProject={() => setNewProjectOpen(true)}
        onDetach={detachWorkspace}
        onPalette={() => setPaletteOpen(true)}
        theme={theme}
        onToggleTheme={toggleTheme}
        sideOpen={sideOpen}
        onToggleSide={() => setSideOpen(o => !o)}
        terminalOpen={terminalOpen}
        onToggleTerminal={() => setTerminalOpen(o => !o)}
        aiOpen={aiOpen}
        onToggleAi={() => setAiOpen(o => !o)}
        hasWorkspace={hasProject}
      />

      <div className="ide-body">
        <ActivityBar
          view={sideView}
          panelOpen={sideOpen && page === 'chat'}
          onSelectView={v => { if (sideOpen && sideView === v && page === 'chat') setSideOpen(false); else showSide(v); }}
          directorActive={page === 'chat' && hasProject && editorTab === 'director'}
          onToggleDirector={() => { setPage('chat'); setEditorTab(editorTab === 'director' ? 'code' : 'director'); }}
          settingsActive={page === 'settings'}
          onSettings={() => setPage(page === 'settings' ? 'chat' : 'settings')}
          changeCount={gitInfo.files.length}
          hasWorkspace={hasProject}
        />

        {sideOpen && (
          <>
            <div className="side-wrap" style={{ width: sideSize.size }}>
              <SidePanel
                view={sideView}
                project={project}
                tree={tree}
                treeRefreshKey={treeRefreshKey}
                onRefreshTree={() => { if (project) window.spark.listFiles(project.path, '.').then(setTree).catch(() => setTree([])); setTreeRefreshKey(k => k + 1); }}
                activePath={filePath}
                dirtyPaths={dirtyPaths}
                onOpenFile={p => { setPage('chat'); setEditorTab('code'); if (window.innerWidth < 1040) setSideOpen(false); void openFile(p); }}
                onOpenFolder={() => void addProject()}
                onNewProject={() => setNewProjectOpen(true)}
                search={search}
                setSearch={setSearch}
                searchHits={searchHits}
                searching={searching}
                onSearch={() => {
                  if (!project || !search.trim()) return;
                  setSearching(true);
                  window.spark.searchFiles(project.path, search).then(setSearchHits).catch((e: any) => setError(e.message)).finally(() => setSearching(false));
                }}
                gitStatus={gitStatus}
                onRefreshGit={() => void refreshGit()}
                onReviewChanges={() => { setPage('chat'); setEditorTab('diff'); }}
                onNewChat={() => { newChat(null); focusAi(); }}
                chats={(
                  <Sidebar
                    projects={projects}
                    chats={chats}
                    activeProject={activeProject}
                    activeChat={activeChat}
                    chatScope={chatScope}
                    setChatScope={setChatScope}
                    runningChats={runningChats}
                    project={project}
                    github={github}
                    onSelectChat={id => {
                      const target = chats.find(c => c.id === id);
                      setActiveChat(id);
                      setActiveProject(target?.projectId || '');
                      setPage('chat');
                      setAiOpen(true);
                      setWorkspaceMenuOpen(false);
                    }}
                    onRenameChat={renameChat}
                    onDeleteChat={deleteChat}
                    onSwitchProject={switchProject}
                    onNewProject={() => setNewProjectOpen(true)}
                    onOpenFolder={() => void addProject()}
                  />
                )}
              />
            </div>
            <div className="resize-handle v" aria-label="Resize side bar" {...sideSize.handleProps} />
          </>
        )}

        <main className="ide-main">
          {page === 'settings' ? (
            <div className="sv-ide">{settingsNode}</div>
          ) : (
            <div className={`ide-work ${hasProject ? '' : 'no-ws'}`}>
              {hasProject && (
                <div className="editor-col">
                    <WorkPanel
                      tab={editorTab}
                      onTabChange={setEditorTab}
                      theme={theme}
                      project={project}
                      openFiles={openFiles}
                      setOpenFiles={setOpenFiles}
                      filePath={filePath}
                      setFilePath={setFilePath}
                      onOpenFile={p => void openFile(p)}
                      onSaveFile={() => void saveFile()}
                      diffs={allDiffs}
                      gitStatus={gitStatus}
                      gitDiff={gitDiff}
                      onRefreshGit={() => void refreshGit()}
                      onUndoFile={async rec => { if (!project) return; await window.spark.undoChange(project.path, rec); await refreshGit(); }}
                      onApplyFile={async rec => { if (!project) return; await window.spark.applyChange(project.path, rec); await refreshGit(); }}
                      onUndoTask={diffSourceTask?.checkpointId ? async () => { await window.spark.undoTaskChanges(diffSourceTask.id); await refreshTasks(); await refreshGit(); } : undefined}
                      previewUrl={previewUrl}
                      setPreviewUrl={setPreviewUrl}
                      previewRunning={previewRunning}
                      verification={diffSourceTask?.verification}
                      onError={setError}
                      directorPanelProps={{
                        run: directorRuns.find(r => r.workspaceRoot === project?.path) || directorRuns[0] || null,
                        events: (() => {
                          const activeRun = directorRuns.find(r => r.workspaceRoot === project?.path) || directorRuns[0];
                          return activeRun ? (directorEvents[activeRun.id] || []) : [];
                        })(),
                        config: directorConfig,
                        hasWorkspace: !!project,
                        onStart: async (goal: string) => {
                          if (!project) return;
                          const run = await window.spark.directorStart({
                            chatId: chat?.id || 'director',
                            projectId: project.id,
                            root: project.path,
                            prompt: goal,
                            config: directorConfig,
                            trusted: true,
                          });
                          setDirectorRuns(old => [run, ...old.filter(x => x.id !== run.id)]);
                          await refreshGit();
                        },
                        onPause: async (runId: string) => { await window.spark.directorPause(runId); },
                        onResume: async (runId: string) => {
                          const r = await window.spark.directorResume(runId);
                          setDirectorRuns(old => [r, ...old.filter(x => x.id !== r.id)]);
                          await refreshGit();
                        },
                        onCancel: async (runId: string) => { await window.spark.directorCancel(runId); },
                        onRetryTask: async (runId: string, taskId: string) => {
                          const r = await window.spark.directorRetryTask(runId, taskId);
                          setDirectorRuns(old => [r, ...old.filter(x => x.id !== r.id)]);
                          await refreshGit();
                        },
                        onReassignTask: async (runId: string, taskId: string, workerId: string) => {
                          const r = await window.spark.directorReassignTask(runId, taskId, workerId);
                          setDirectorRuns(old => [r, ...old.filter(x => x.id !== r.id)]);
                        },
                        onRespondIntegration: async (runId: string, approved: boolean) => {
                          const r = await window.spark.directorRespondIntegration(runId, approved);
                          setDirectorRuns(old => [r, ...old.filter(x => x.id !== r.id)]);
                          await refreshGit();
                        },
                        onUndoIntegration: async (runId: string) => {
                          await window.spark.undoTaskChanges(runId);
                          await refreshGit();
                        },
                        onOpenSettings: () => setPage('settings'),
                      }}
                    />

                  {terminalOpen && (
                    <>
                      <div className="resize-handle h" aria-label="Resize terminal" {...termSize.handleProps} />
                      <div className="term-wrap" style={{ height: termSize.size }}>
                        <TerminalPanel project={project} tasks={tasks} setTasks={setTasks} command={command} setCommand={setCommand} onRun={() => void runTerminal()} onClose={() => setTerminalOpen(false)} />
                      </div>
                    </>
                  )}
                </div>
              )}
              {hasProject && aiOpen && <div className="resize-handle v" aria-label="Resize AI panel" {...aiSize.handleProps} />}
              {(aiOpen || !hasProject) && aiPanel}
            </div>
          )}

        {overlays}
        </main>
      </div>

      <StatusBar
        branch={gitInfo.branch}
        changeCount={gitInfo.files.length}
        busy={isChatBusy}
        model={activeModel}
        mode={provider.mode}
        connection={providerConnection}
        hasModels={selectableModels.some(m => m !== 'auto' && m !== 'auto:fast')}
        activeFile={page === 'chat' && editorTab === 'code' ? filePath : ''}
        hasWorkspace={hasProject}
        onOpenGit={() => showSide('git')}
        onOpenSettings={() => setPage('settings')}
      />
    </div>
  );
}
