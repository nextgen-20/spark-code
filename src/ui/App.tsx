import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Code2,
  Command,
  ExternalLink,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  GitBranch,
  LoaderCircle,
  MessageSquare,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Square,
  Sun,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import sparkMark from '../../assets/brand/spark-mark-64.png';
import sparkWordmark from '../../assets/brand/spark-code-wordmark.png';
import ProviderSettings from './ProviderSettings';
import MessageContent from './MessageContent';
import TaskCard from './components/TaskCard';
import WorkPanel, { type WorkTab } from './components/WorkPanel';
import Approvals from './components/Approvals';
import CommandPalette, { type PaletteAction } from './components/CommandPalette';
import { useTasks } from './hooks/useTasks';
import type { FileChangeRecord, TaskRecord } from '../../electron/core/contracts';

type Project = { id: string; name: string; path: string };
type Chat = {
  id: string;
  projectId: string;
  title: string;
  model: string;
  messages: { role: 'user' | 'assistant'; content: string; steps?: string[]; interrupted?: boolean; changes?: string[]; diffs?: FileChangeRecord[] }[];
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
  const [workPanelTab, setWorkPanelTab] = useState<WorkTab | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('spark-theme') === 'light' ? 'light' : 'dark'));
  const [prompt, setPrompt] = useState('');
  const [tree, setTree] = useState<any[]>([]);
  const [openFiles, setOpenFiles] = useState<{ path: string; content: string; dirty: boolean }[]>([]);
  const [filePath, setFilePath] = useState('');
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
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
  const [github, setGithub] = useState({ connected: false, login: '' });
  const [githubRepos, setGithubRepos] = useState<any[]>([]);
  const [githubBranches, setGithubBranches] = useState<string[]>([]);
  const [githubSelectedRepo, setGithubSelectedRepo] = useState('');
  const [githubCode, setGithubCode] = useState('');
  const [githubMessage, setGithubMessage] = useState('');
  const [gitStatus, setGitStatus] = useState('');
  const [gitDiff, setGitDiff] = useState('');
  const [error, setError] = useState('');
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [selectedDiffTaskId, setSelectedDiffTaskId] = useState<string | null>(null);

  const { coreTasks, liveTextByChat, liveStepsByChat, runningChats, setRunningChats, approvals, respondApproval, refreshTasks } = useTasks();
  const chat = chats.find(c => c.id === activeChat);
  // Chat owns its optional projectId; only fall back to activeProject when no chat is selected yet.
  const effectiveProjectId = chat ? (chat.projectId || '') : activeProject;
  const project = projects.find(p => p.id === effectiveProjectId);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const sendingChatsRef = useRef<Set<string>>(new Set());

  const patchChat = useCallback((id: string, fn: (c: Chat) => Chat) => setChats(old => old.map(c => (c.id === id ? fn(c) : c))), []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('spark-theme', theme); } catch {}
  }, [theme]);

  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [prompt, page, workPanelTab]);

  useEffect(() => {
    (async () => {
      const d = await window.spark.loadData();
      setProjects(d.projects || []);
      setChats(d.chats || []);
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
      // Chat-first: do NOT force-select a workspace on startup; restore last chat if any (and its own projectId if it had one).
      const firstChat = d.chats?.[0];
      setActiveChat(firstChat?.id || '');
      setActiveProject('');
      setTasks(await window.spark.listTasks());
      const sec = await window.spark.externalStatus();
      setExternalKeySaved(sec.configured);
      setExternalKeySecure(sec.secureStorage);
    })();
    window.spark.onTask((t: Task) => setTasks(old => [t, ...old.filter(x => x.id !== t.id)]));
    window.spark.onAgentEvent((e: any) => {
      if (e.previewUrl) setPreviewUrl(e.previewUrl);
    });
  }, []);

  useEffect(() => {
    if (dataLoaded) window.spark.saveData({ projects, chats, provider }).catch(() => {});
  }, [projects, chats, provider, dataLoaded]);

  useEffect(() => {
    if (!dataLoaded) return;
    let alive = true;
    setProviderConnection('checking');
    window.spark.testProvider().then((r: any) => {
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
    return () => { alive = false; };
  }, [dataLoaded, provider.mode, provider.baseUrl]);

  useEffect(() => {
    if (externalKeySaved) {
      window.spark.externalModels(provider.externalBaseUrl).then((models: string[]) => setExternalModels(models)).catch(() => setExternalModels([]));
    } else setExternalModels([]);
  }, [externalKeySaved, provider.externalBaseUrl]);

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
  }, [project?.path]);

  const newChat = useCallback((projectIdOverride?: string) => {
    const pid = typeof projectIdOverride === 'string' ? projectIdOverride : activeProject;
    const c: Chat = { id: uid(), projectId: pid, title: 'New chat', model: provider.model || 'auto', messages: [], updatedAt: now() };
    setChats(x => [c, ...x]);
    setActiveChat(c.id);
    setPage('chat');
    setWorkPanelTab(null);
    setPrompt('');
    setError('');
  }, [activeProject, provider.model]);

  const deleteChat = (id: string) => {
    setChats(old => old.filter(c => c.id !== id));
    if (activeChat === id) {
      const remaining = chats.filter(c => c.id !== id);
      setActiveChat(remaining[0]?.id || '');
    }
  };

  const detachWorkspace = () => {
    setActiveProject('');
    setWorkPanelTab(null);
    if (chat && chat.projectId) patchChat(chat.id, c => ({ ...c, projectId: '' }));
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
    setPlusMenuOpen(false);
    try {
      const p = await window.spark.pickWorkspace();
      if (!p) return;
      await attachProjectToCurrentChat(p, resumeTask);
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

  const refreshGit = async () => {
    if (!project) return;
    try {
      const [r, d] = await Promise.all([window.spark.git(project.path, 'status --short --branch'), window.spark.git(project.path, 'diff --no-ext-diff')]);
      setGitStatus(r.stdout);
      setGitDiff(d.stdout);
    } catch (e: any) { setGitStatus(e.message); }
  };

  const sendPrompt = async (overrideText?: string, targetChatId?: string) => {
    const isRetry = typeof overrideText === 'string';
    const rawText = isRetry ? overrideText : prompt;
    if (!rawText.trim()) return;
    let target = targetChatId ? chats.find(c => c.id === targetChatId) : chat;
    let targetProj = target ? projects.find(p => p.id === target?.projectId) : project;
    if (!target) {
      const c: Chat = { id: uid(), projectId: activeProject || '', title: 'New chat', model: provider.model || 'auto', messages: [], updatedAt: now() };
      setChats(x => [c, ...x]);
      setActiveChat(c.id);
      target = c;
      targetProj = projects.find(p => p.id === c.projectId);
    }
    if (runningChats[target.id] || sendingChatsRef.current.has(target.id)) return;
    const targetId = target.id;
    const userText = rawText.trim();
    const nextTitle = (target.title === 'New chat' || target.title === 'New conversation' || !target.title) && isMeaningfulPrompt(userText)
      ? generateChatTitle(userText)
      : target.title;

    if (!isRetry) setPrompt('');
    setError('');
    sendingChatsRef.current.add(targetId);
    setRunningChats(prev => ({ ...prev, [targetId]: true }));

    const baseMessages = isRetry && target.messages[target.messages.length - 1]?.role === 'assistant' && target.messages[target.messages.length - 1]?.interrupted
      ? target.messages.slice(0, -1)
      : target.messages;
    const nextUserMessages = isRetry && baseMessages[baseMessages.length - 1]?.role === 'user' && baseMessages[baseMessages.length - 1]?.content === userText
      ? baseMessages
      : [...baseMessages, { role: 'user' as const, content: userText }];

    patchChat(targetId, c => ({ ...c, title: nextTitle, messages: nextUserMessages, updatedAt: now() }));

    try {
      const history = nextUserMessages.map(m => ({ role: m.role, content: m.content }));
      const result = await window.spark.runAgent({
        root: targetProj?.path || '',
        chatId: targetId,
        projectId: targetProj?.id || null,
        userMessage: userText,
        history: history.slice(0, -1),
        model: target.model || provider.model,
      });
      await refreshTasks();
      patchChat(targetId, c => ({
        ...c,
        title: (c.title === 'New chat' || c.title === 'New conversation' || !c.title) ? nextTitle : c.title,
        messages: [...c.messages, {
          role: 'assistant',
          content: result.answer || (result.error ? `Task failed: ${result.error}` : 'Done.'),
          steps: result.stages || [],
          interrupted: !!result.interrupted || result.status === 'failed',
          changes: result.changes || [],
          diffs: result.diffs || [],
        }],
        updatedAt: now(),
      }));
      if (result.previewUrl) setPreviewUrl(result.previewUrl);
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
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen(o => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const paletteActions: PaletteAction[] = [
    { id: 'new-chat', label: 'New chat', hint: 'Ctrl+K', run: () => newChat('') },
    { id: 'attach-ws', label: 'Attach workspace folder to chat', run: () => void addProject() },
    ...(project ? [
      { id: 'detach-ws', label: 'Detach workspace (Chat mode)', run: detachWorkspace },
      { id: 'wp-diff', label: 'Open Changes / Diff panel', run: () => { setPage('chat'); setWorkPanelTab('diff'); } },
      { id: 'wp-files', label: 'Open Files panel', run: () => { setPage('chat'); setWorkPanelTab('code'); } },
      { id: 'wp-terminal', label: 'Open Terminal panel', run: () => { setPage('chat'); setWorkPanelTab('terminal'); } },
      { id: 'wp-preview', label: 'Open Preview panel', run: () => { setPage('chat'); setWorkPanelTab('preview'); } },
    ] : []),
    { id: 'toggle-theme', label: theme === 'dark' ? 'Switch to Light mode' : 'Switch to Dark mode', run: () => setTheme(theme === 'dark' ? 'light' : 'dark') },
    { id: 'settings', label: 'Open Settings', run: () => setPage('settings') },
  ];

  const saveFile = async () => {
    const f = openFiles.find(x => x.path === filePath);
    if (!f || !project) return;
    await window.spark.writeFile(project.path, f.path, f.content);
    setOpenFiles(old => old.map(x => (x.path === filePath ? { ...x, dirty: false } : x)));
    await refreshGit();
  };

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
    setProvider(current => ({ ...current, model: value, selectedProvider, ...(current.mode === 'local' ? { localModel: value } : { remoteModel: value }) }));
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
    setProvider({ ...provider, fallbackModels: (provider.fallbackModels || []).filter((m: string) => !m.startsWith('openai:')), model: provider.model.startsWith('openai:') ? '' : provider.model });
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

  const filteredChats = chatScope === 'project' && activeProject ? chats.filter(c => c.projectId === activeProject) : chats;
  const selectableModels = [...new Set([...(provider.mode === 'local' ? ['auto', 'auto:fast'] : ['auto']), ...providerModels, ...externalModels])];
  const previewRunning = tasks.some(t => t.status === 'running' && t.previewUrl === previewUrl);

  const chatCoreTasks = chat
    ? [...coreTasks.filter(t => t.chatId === chat.id)].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    : [];
  const isChatBusy = !!(chat && runningChats[chat.id]);

  const diffSourceTask = selectedDiffTaskId
    ? coreTasks.find(t => t.id === selectedDiffTaskId)
    : [...chatCoreTasks].reverse().find(t => (t.diffs?.length || 0) > 0);
  const allDiffs: FileChangeRecord[] = diffSourceTask?.diffs || [];

  return (
    <div className={`app ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <aside className="rail">
        <button className={`rail-btn ${page === 'chat' ? 'selected' : ''}`} title="Chats" onClick={() => setPage('chat')}><MessageSquare size={17} /></button>
        <div className="rail-spacer" />
        <button className={`rail-btn ${page === 'settings' ? 'selected' : ''}`} title="Settings" onClick={() => setPage('settings')}><Settings size={17} /></button>
      </aside>

      <aside className="sidebar">
        <div className="side-head">
          <button className="brand-name" onClick={() => setPage('chat')}><img className="logo-mini" src={sparkMark} alt="Spark Code" /><span>Spark Code</span></button>
          <div className="side-head-actions">
            <button className="icon-btn" title="Search workspace files" onClick={() => setSearchOpen(!searchOpen)}><Search size={15} /></button>
            <button className="icon-btn" title="Collapse sidebar" onClick={() => setCollapsed(true)}><PanelLeft size={15} /></button>
          </div>
        </div>
        <button className="new-chat" onClick={() => newChat('')}><Plus size={16} /> New chat <span className="shortcut">⌘ K</span></button>

        {searchOpen && (
          <div className="searchbox">
            <Search size={14} />
            <input value={search} placeholder={project ? `Search ${project.name}` : 'Attach a workspace to search files'} onChange={e => setSearch(e.target.value)} onKeyDown={async e => { if (e.key === 'Enter' && project) setSearchHits(await window.spark.searchFiles(project.path, search)); }} />
            <button onClick={() => setSearchOpen(false)}><X size={13} /></button>
            {searchHits.length > 0 && (
              <div className="search-results">
                {searchHits.slice(0, 12).map((h, i) => <button key={i} onClick={() => { void openFile(h.split(':')[0]); setSearchOpen(false); }}>{h}</button>)}
              </div>
            )}
          </div>
        )}

        <div className="side-section">
          <div className="section-label">
            <span>Recents</span>
            {activeProject && (
              <div className="chat-scope-tabs">
                <button type="button" className={chatScope === 'all' ? 'active' : ''} onClick={() => setChatScope('all')}>All</button>
                <button type="button" className={chatScope === 'project' ? 'active' : ''} onClick={() => setChatScope('project')}>Project</button>
              </div>
            )}
          </div>
          {filteredChats.slice(0, 20).map(c => {
            const cProj = c.projectId ? projects.find(p => p.id === c.projectId) : null;
            return (
              <div className={`recent-row ${c.id === activeChat ? 'active' : ''}`} key={c.id}>
                <button className={`recent ${c.id === activeChat ? 'active' : ''}`} onClick={() => { setActiveChat(c.id); setPage('chat'); setWorkPanelTab(null); }}>
                  <span className={`recent-dot ${runningChats[c.id] ? 'running' : ''}`} />
                  <span className="recent-title">{c.title || 'New chat'}</span>
                  {cProj && <span className="recent-proj">{cProj.name}</span>}
                </button>
                <button type="button" className="recent-del" title="Delete chat" onClick={() => deleteChat(c.id)}><Trash2 size={12} /></button>
              </div>
            );
          })}
          {!filteredChats.length && <div className="muted-small">Your conversations appear here</div>}
        </div>

        <div className="side-section projects-section">
          <div className="section-label">Projects <button title="Create project" onClick={() => setNewProjectOpen(true)}><Plus size={15} /></button></div>
          {projects.map(p => (
            <button className={`project-row ${p.id === activeProject ? 'active' : ''}`} key={p.id} onClick={() => switchProject(p.id)}>
              <Folder size={15} /><span>{p.name}</span>
            </button>
          ))}
          <button className="add-project" onClick={() => setNewProjectOpen(true)}><Plus size={14} /> New project</button>
          <button className="add-project" onClick={() => void addProject()}><FolderOpen size={14} /> Open folder</button>
        </div>

        <div className="sidebar-bottom">
          <div className="sidebar-status">
            <span className={`status-dot ${project ? 'ws' : 'chat'}`} />
            <span>{project ? project.name : 'Chat mode · no workspace'}</span>
            {github.connected && <span className="gh-tag">GH · {github.login || 'connected'}</span>}
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="crumbs">
            <button className="mobile-sidebar" onClick={() => setCollapsed(false)}><PanelLeft size={17} /></button>
            <span>{project ? project.name : 'Spark Code'}</span>
            <ChevronRight size={14} />
            <span className="crumb-current">{page === 'settings' ? 'Settings' : chat?.title || 'New chat'}</span>
          </div>
          <div className="top-actions">
            {project && (
              <>
                <button className="branch-pill" onClick={() => setWorkPanelTab(workPanelTab === 'code' ? null : 'code')} title="Toggle project files">
                  <Code2 size={12} /> Files
                </button>
                <button className="branch-pill" onClick={() => setWorkPanelTab(workPanelTab === 'terminal' ? null : 'terminal')} title="Toggle terminal">
                  <Terminal size={12} /> Terminal
                </button>
                <button className="branch-pill" onClick={refreshGit} title="Refresh git status">
                  <GitBranch size={12} />{gitStatus.split('\n')[0]?.replace('## ', '') || 'Git'}
                </button>
              </>
            )}
            <button className="icon-btn" title="Command palette (Ctrl+K)" onClick={() => setPaletteOpen(true)}><Command size={15} /></button>
            <button className="icon-btn" title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}</button>
            <button className="icon-btn" title="Settings" onClick={() => setPage('settings')}><Settings size={16} /></button>
          </div>
        </header>

        {page === 'settings' ? (
          <section className="settings-page">
            <div className="settings-wrap">
              <div className="eyebrow"><span className="eyebrow-line" /> PREFERENCES</div>
              <h1>Settings</h1>
              <p className="settings-lede">Manage your models and how Spark Code connects to them.</p>
              <div className="settings-layout">
                <div className="settings-content">
                  <div className="settings-heading">
                    <div><h2>Models &amp; API Keys</h2><p>Shared Gemini, NVIDIA NIM and Groq models, with a local FreeLLMAPI option.</p></div>
                    <span className="secure-chip"><ShieldCheck size={13} /> Server secured</span>
                  </div>
                  <ProviderSettings provider={provider} setProvider={setProvider} models={providerModels} setModels={setProviderModels} metadata={providerMetadata} setMetadata={setProviderMetadata} externalModels={externalModels} connection={providerConnection} setConnection={setProviderConnection} result={providerResult} setResult={setProviderResult} testing={testing} setTesting={setTesting} />
                  <div className="provider-card external-provider-card">
                    <div className="provider-title"><div className="provider-icon">O</div><div><h3>OpenAI-compatible provider</h3><p>Optional · key stored with OS-backed encryption</p></div><span className={`connection ${externalKeySaved ? 'connected' : ''}`}><i />{externalKeySaved ? 'Key saved' : 'Not configured'}</span></div>
                    <div className="provider-form">
                      <label>API key</label>
                      <div className="key-field"><input type={showExternalKey ? 'text' : 'password'} autoComplete="new-password" spellCheck={false} value={externalKey} placeholder={externalKeySaved ? 'Saved securely · enter a new key to replace' : 'Enter provider API key'} onChange={e => setExternalKey(e.target.value)} /><button title={showExternalKey ? 'Hide key' : 'Show key'} onClick={() => setShowExternalKey(!showExternalKey)}>{showExternalKey ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>
                      <div className="settings-grid"><div><label>Base URL</label><input className="text-field" value={provider.externalBaseUrl} onChange={e => setProvider({ ...provider, externalBaseUrl: e.target.value })} placeholder="https://api.openai.com" /></div><div><label>Model availability</label><div className="field-hint">Provider models are listed only after connection succeeds.</div></div></div>
                      <div className="settings-controls"><button className="primary-btn" disabled={!externalKey.trim()} onClick={saveExternalKey}>{externalKeySaved ? 'Replace key' : 'Save key'}</button><button className="secondary-btn" disabled={!externalKeySaved || testing} onClick={testExternalProvider}>{testing ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Test connection &amp; load models</button>{externalKeySaved && <button className="danger-btn" onClick={removeExternalKey}><Trash2 size={14} /> Remove</button>}</div>
                      {externalKeySecure && <div className="field-hint">Credential is protected by the operating system and stays in the Electron main process.</div>}
                    </div>
                  </div>
                  <div className="provider-card github-provider-card">
                    <div className="provider-title"><div className="provider-icon">GH</div><div><h3>GitHub</h3><p>Connect to browse repositories and clone a workspace</p></div><span className={`connection ${github.connected ? 'connected' : ''}`}><i />{github.connected ? github.login || 'Connected' : 'Not connected'}</span></div>
                    <div className="provider-form">
                      <div className="settings-controls">{github.connected ? <><button className="secondary-btn" onClick={refreshGitHubRepos}><RefreshCw size={14} /> Refresh repositories</button><button className="danger-btn" onClick={() => window.spark.githubDisconnect()}><Trash2 size={14} /> Disconnect</button></> : <button className="primary-btn" onClick={connectGitHub}>Connect GitHub</button>}</div>
                      {githubCode && <div className="provider-result">GitHub device code: <strong>{githubCode}</strong></div>}
                      {githubMessage && <div className="field-hint">{githubMessage}</div>}
                      {github.connected && <><label>Accessible repositories</label><div className="settings-grid"><select className="text-field" value={githubSelectedRepo} onChange={e => chooseGitHubRepo(e.target.value)}><option value="">Select a repository</option>{githubRepos.map(repo => <option key={repo.id} value={repo.fullName}>{repo.fullName}{repo.private ? ' · private' : ''}</option>)}</select>{githubSelectedRepo && <div><div className="field-hint">Branches: {githubBranches.join(', ') || 'None found'}</div><button className="secondary-btn" onClick={() => cloneGitHubRepo(githubSelectedRepo)}><FolderOpen size={14} /> Clone into workspace</button></div>}</div></>}
                    </div>
                  </div>
                  <p className="settings-note"><ShieldCheck size={14} /> Shared provider keys stay on the Spark Code backend. Local FreeLLMAPI keys are encrypted with OS secure storage and used only by Electron’s main process.</p>
                </div>
              </div>
            </div>
          </section>
        ) : (
          <div className={`workspace-split ${workPanelTab ? 'with-panel' : ''}`}>
            <section className={`chat-view ${chatCoreTasks.length || chat?.messages.length ? 'has-messages' : ''}`}>
              {!chatCoreTasks.length && !chat?.messages.length ? (
                <div className="welcome">
                  <img className="home-wordmark" src={sparkWordmark} alt="Spark Code" />
                  <h1>What should we build?</h1>
                  {!provider.baseUrl && <button className="setup-callout" onClick={() => setPage('settings')}><ShieldCheck size={13} /> Configure Spark Code AI service <ChevronRight size={13} /></button>}
                </div>
              ) : (
                <div className="conversation">
                  {chatCoreTasks.length > 0 ? chatCoreTasks.map((t: TaskRecord) => {
                    const active = !['completed', 'failed', 'interrupted', 'cancelled'].includes(t.status);
                    return (
                      <TaskCard
                        key={t.id}
                        task={t}
                        isRunning={active}
                        liveText={active ? liveTextByChat[t.chatId] : undefined}
                        liveSteps={active ? liveStepsByChat[t.chatId] : undefined}
                        onCancel={id => void window.spark.cancelCoreTask(id)}
                        onRetry={tk => void sendPrompt(tk.prompt, tk.chatId)}
                        onContinue={tk => void sendPrompt(`Continue the interrupted task: ${tk.prompt}`, tk.chatId)}
                        onAttachWorkspace={tk => void addProject(tk)}
                        onReviewChanges={tk => { setSelectedDiffTaskId(tk.id); setWorkPanelTab('diff'); }}
                        onOpenPreview={url => { setPreviewUrl(url); setWorkPanelTab('preview'); }}
                        onOpenTerminal={() => setWorkPanelTab('terminal')}
                        onUndoTask={async id => { await window.spark.undoTaskChanges(id); await refreshTasks(); await refreshGit(); }}
                      />
                    );
                  }) : chat?.messages.map((m, i) => (
                    <div className={`message ${m.role}`} key={i}>
                      <div className="message-avatar">{m.role === 'user' ? 'S' : <img className="assistant-mark" src={sparkMark} alt="" />}</div>
                      <div className="message-body">
                        <div className="message-name">{m.role === 'user' ? 'You' : 'Spark Code'} {m.role === 'assistant' && <span className="message-model">{chat.model || provider.model}</span>}</div>
                        <MessageContent content={m.content} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="composer-zone">
                <div className="composer">
                  <div className="composer-head">
                    <button type="button" className={`workspace-label ${project ? '' : 'no-workspace'}`} onClick={() => void addProject()} title={project?.path || 'Attach a project folder (optional)'}>
                      <FolderOpen size={13} /><span>{project?.name || 'No workspace'}</span><ChevronDown size={12} />
                    </button>
                    {project && <button type="button" className="workspace-detach" onClick={detachWorkspace} title="Detach workspace (return to chat mode)"><X size={11} /></button>}
                    {project && <span className="composer-path" title={project.path}>{project.path}</span>}
                    <div className="composer-head-spacer" />
                    <span className="composer-mode-badge">{project ? 'Agent' : 'Chat'}</span>
                  </div>
                  <textarea
                    ref={composerRef}
                    value={prompt}
                    onChange={e => setPrompt(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void sendPrompt(); } }}
                    placeholder={project ? `Ask Spark to work in ${project.name}…` : 'Do anything…'}
                    rows={2}
                  />
                  <div className="composer-foot">
                    <div className="composer-left">
                      <div className="plus-wrap">
                        <button type="button" className="plus-btn" title="Attach workspace or create project" onClick={() => setPlusMenuOpen(o => !o)}>
                          <Plus size={14} />
                        </button>
                        {plusMenuOpen && (
                          <div className="plus-menu">
                            <button type="button" onClick={() => void addProject()}><FolderOpen size={13} /> Attach workspace folder</button>
                            <button type="button" onClick={() => { setPlusMenuOpen(false); setNewProjectOpen(true); }}><Plus size={13} /> New project folder</button>
                            {project && <button type="button" onClick={() => { setPlusMenuOpen(false); detachWorkspace(); }}><X size={13} /> Detach workspace</button>}
                          </div>
                        )}
                      </div>
                      <span className="composer-keys"><kbd>Enter</kbd> send <span>·</span> <kbd>Shift+Enter</kbd> newline</span>
                    </div>
                    <div className="composer-right">
                      <label className="model-label">
                        <select aria-label="AI provider and model" value={chat?.model || provider.model || 'auto'} onChange={e => chooseProviderModel(e.target.value)}>
                          {selectableModels.map(model => {
                            const providerName = model.startsWith('gemini:') ? 'Gemini' : model.startsWith('nvidia:') ? 'NVIDIA' : model.startsWith('groq:') ? 'Groq' : model.startsWith('openai:') ? 'OpenAI' : 'FreeLLMAPI';
                            const label = model === 'auto' ? 'Auto' : model === 'auto:fast' ? 'Auto · Fast' : `${providerName} · ${model.replace(/^(gemini|nvidia|groq|openai):/, '')}`;
                            return <option key={model} value={model}>{label}</option>;
                          })}
                        </select>
                        <ChevronDown size={12} />
                      </label>
                      <button
                        type="button"
                        className={`send-btn ${isChatBusy ? 'stop' : ''}`}
                        onClick={isChatBusy ? () => { if (chat) void window.spark.stopAgent(chat.id); } : () => void sendPrompt()}
                        disabled={!prompt.trim() && !isChatBusy}
                        title={isChatBusy ? 'Stop' : 'Send'}
                      >
                        {isChatBusy ? <Square size={13} /> : <ArrowUp size={15} />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            {workPanelTab && (
              <WorkPanel
                tab={workPanelTab}
                onTabChange={setWorkPanelTab}
                onClose={() => setWorkPanelTab(null)}
                project={project}
                tree={tree}
                setTree={setTree}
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
                tasks={tasks}
                setTasks={setTasks}
                command={command}
                setCommand={setCommand}
                onRunTerminal={() => void runTerminal()}
                previewUrl={previewUrl}
                setPreviewUrl={setPreviewUrl}
                previewRunning={previewRunning}
                onError={setError}
              />
            )}
          </div>
        )}

        {error && <div className="toast"><Activity size={15} />{error}<button onClick={() => setError('')}><X size={14} /></button></div>}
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
      </main>
    </div>
  );
}
