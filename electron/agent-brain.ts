export type AgentIntent =
  | 'conversation'
  | 'coding_knowledge'
  | 'exploration'
  | 'debugging'
  | 'code_review'
  | 'refactoring'
  | 'feature_implementation'
  | 'terminal_task'
  | 'github';

export type RiskLevel = 'read_only' | 'reversible_change' | 'destructive';
export type RoutingTier = 'fast' | 'coding' | 'reasoning';

export type AgentCapabilities = {
  needsWorkspace: boolean;
  readFiles: boolean;
  writeFiles: boolean;
  terminal: boolean;
  github: boolean;
};

export type AgentBrainPlan = {
  intent: AgentIntent;
  capabilities: AgentCapabilities;
  riskLevel: RiskLevel;
  routingTier: RoutingTier;
  maxRounds: number;
};

const GREETING_RE = /^(?:hi|hello|hey|yo|sup|good\s+(?:morning|afternoon|evening)|thanks|thank\s+you|ok|okay)[!.\s]*$/i;
const DESTRUCTIVE_RE = /\b(?:delete|remove|drop|wipe|purge|destroy|erase|reset|clean\s+up)\b/i;
const GITHUB_RE = /\b(?:github|pull\s+request|pr\b|branch(?:es)?|clone\s+repo|repository\s+on\s+github)\b/i;
const TERMINAL_RE = /\b(?:run\s+(?:tests?|build|lint|dev|server|npm|script|command)|execute|start\s+(?:dev\s+)?server|test\s+suite|typecheck)\b/i;
const DEBUG_RE = /\b(?:fix|debug|bug|error|issue|crash|broken|doesn'?t\s+work|not\s+working|failing|failed|exception|stack\s*trace|why\s+isn'?t)\b/i;
const REVIEW_RE = /\b(?:review|audit|check\s+for\s+bugs|inspect\s+code|security\s+check)\b/i;
const REFACTOR_RE = /\b(?:refactor|clean\s+up|simplify|optimize|make\s+it\s+faster|reorganize)\b/i;
const FEATURE_RE = /\b(?:create|build|implement|add|write|make\s+this|update|edit|modify|change|style|design|connect)\b/i;
const EXPLORE_RE = /\b(?:list\s+(?:the\s+)?files|what\s+files|show\s+(?:me\s+)?(?:the\s+)?files|find\s+files|search\s+(?:the\s+)?(?:code|workspace|repo)|what\s+kind\s+of\s+project|what\s+is\s+wrong\s+with\s+this\s+repo|explain\s+this\s+(?:project|codebase|repo))\b/i;
const KNOWLEDGE_RE = /^(?:explain|what\s+is|what\s+are|how\s+does|how\s+do|why\s+does|compare|write\s+an?\s+example)\b/i;
const ARCHITECTURE_RE = /\b(?:architecture|design\s+pattern|multi-step|across\s+\d+\s+files|orchestrat|system\s+design)\b/i;

const WORKSPACE_EXEC_RE = /\b(?:in\s+(?:this|my)\s+(?:project|workspace|folder|repo)|create\s+(?:the\s+)?files|edit\s+(?:the\s+)?file|modify\s+(?:the\s+)?file|write\s+to\s+disk|read\s+(?:the\s+)?file)\b/i;

export function analyzeRequest(userMessage: string, hasWorkspace: boolean): AgentBrainPlan {
  const text = String(userMessage || '').trim();

  if (!hasWorkspace) {
    if (GREETING_RE.test(text)) {
      return {
        intent: 'conversation',
        capabilities: { needsWorkspace: false, readFiles: false, writeFiles: false, terminal: false, github: false },
        riskLevel: 'read_only',
        routingTier: 'fast',
        maxRounds: 1,
      };
    }
    const asksForWorkspaceOps = EXPLORE_RE.test(text) || DESTRUCTIVE_RE.test(text) || WORKSPACE_EXEC_RE.test(text);
    return {
      intent: asksForWorkspaceOps ? 'exploration' : 'coding_knowledge',
      capabilities: { needsWorkspace: asksForWorkspaceOps, readFiles: false, writeFiles: false, terminal: false, github: GITHUB_RE.test(text) },
      riskLevel: 'read_only',
      routingTier: ARCHITECTURE_RE.test(text) ? 'reasoning' : KNOWLEDGE_RE.test(text) ? 'fast' : 'coding',
      maxRounds: 1,
    };
  }

  if (GREETING_RE.test(text)) {
    return {
      intent: 'conversation',
      capabilities: { needsWorkspace: false, readFiles: false, writeFiles: false, terminal: false, github: false },
      riskLevel: 'read_only',
      routingTier: 'fast',
      maxRounds: 1,
    };
  }

  if (EXPLORE_RE.test(text) && !FEATURE_RE.test(text) && !DEBUG_RE.test(text) && !DESTRUCTIVE_RE.test(text)) {
    return {
      intent: 'exploration',
      capabilities: { needsWorkspace: true, readFiles: true, writeFiles: false, terminal: false, github: false },
      riskLevel: 'read_only',
      routingTier: 'fast',
      maxRounds: 4,
    };
  }

  if (REVIEW_RE.test(text) && !FEATURE_RE.test(text)) {
    return {
      intent: 'code_review',
      capabilities: { needsWorkspace: true, readFiles: true, writeFiles: false, terminal: false, github: false },
      riskLevel: 'read_only',
      routingTier: 'reasoning',
      maxRounds: 5,
    };
  }

  if (DESTRUCTIVE_RE.test(text)) {
    return {
      intent: 'refactoring',
      capabilities: { needsWorkspace: true, readFiles: true, writeFiles: true, terminal: TERMINAL_RE.test(text), github: false },
      riskLevel: 'destructive',
      routingTier: 'reasoning',
      maxRounds: 6,
    };
  }

  if (DEBUG_RE.test(text)) {
    return {
      intent: 'debugging',
      capabilities: { needsWorkspace: true, readFiles: true, writeFiles: true, terminal: true, github: false },
      riskLevel: 'reversible_change',
      routingTier: ARCHITECTURE_RE.test(text) ? 'reasoning' : 'coding',
      maxRounds: 8,
    };
  }

  if (REFACTOR_RE.test(text)) {
    return {
      intent: 'refactoring',
      capabilities: { needsWorkspace: true, readFiles: true, writeFiles: true, terminal: TERMINAL_RE.test(text), github: false },
      riskLevel: 'reversible_change',
      routingTier: ARCHITECTURE_RE.test(text) ? 'reasoning' : 'coding',
      maxRounds: 8,
    };
  }

  if (TERMINAL_RE.test(text) && !FEATURE_RE.test(text)) {
    return {
      intent: 'terminal_task',
      capabilities: { needsWorkspace: true, readFiles: true, writeFiles: false, terminal: true, github: false },
      riskLevel: 'reversible_change',
      routingTier: 'coding',
      maxRounds: 5,
    };
  }

  if (GITHUB_RE.test(text) && !FEATURE_RE.test(text)) {
    return {
      intent: 'github',
      capabilities: { needsWorkspace: true, readFiles: true, writeFiles: false, terminal: true, github: true },
      riskLevel: 'read_only',
      routingTier: 'coding',
      maxRounds: 4,
    };
  }

  if (FEATURE_RE.test(text)) {
    return {
      intent: 'feature_implementation',
      capabilities: { needsWorkspace: true, readFiles: true, writeFiles: true, terminal: true, github: false },
      riskLevel: 'reversible_change',
      routingTier: ARCHITECTURE_RE.test(text) ? 'reasoning' : 'coding',
      maxRounds: 8,
    };
  }

  if (KNOWLEDGE_RE.test(text)) {
    return {
      intent: 'coding_knowledge',
      capabilities: { needsWorkspace: false, readFiles: true, writeFiles: false, terminal: false, github: false },
      riskLevel: 'read_only',
      routingTier: 'fast',
      maxRounds: 3,
    };
  }

  return {
    intent: 'feature_implementation',
    capabilities: { needsWorkspace: true, readFiles: true, writeFiles: true, terminal: true, github: false },
    riskLevel: 'reversible_change',
    routingTier: 'coding',
    maxRounds: 8,
  };
}

export function selectToolsForBrain<T extends { function?: { name?: string } }>(
  plan: AgentBrainPlan,
  allDefinitions: T[],
  hasWorkspace: boolean,
): T[] {
  if (!hasWorkspace) return [];
  const allowed = new Set<string>();
  if (plan.capabilities.readFiles) {
    allowed.add('list_files');
    allowed.add('read_file');
    allowed.add('search_files');
    allowed.add('git_status');
  }
  if (plan.capabilities.writeFiles) {
    allowed.add('write_file');
  }
  if (plan.capabilities.terminal) {
    allowed.add('run_command');
    allowed.add('start_dev_server');
    allowed.add('get_task_output');
  }
  return allDefinitions.filter(def => allowed.has(String(def?.function?.name || '')));
}

export function buildSystemPrompt(plan: AgentBrainPlan, root: string, hasWorkspace: boolean): string {
  if (!hasWorkspace) {
    return 'You are Spark Code, a developer coding assistant. No workspace folder is currently selected. Answer questions, explain concepts, and provide code examples directly. If the user asks to inspect, create, edit, or delete files on disk or run terminal commands in a project, clearly ask them to select a workspace folder from the composer first.';
  }
  const safety = plan.riskLevel === 'destructive'
    ? 'This request may involve removing or replacing existing code. Inspect the exact scope first, confirm what is affected, and never delete unrelated files.'
    : 'Make minimal, targeted changes following existing project conventions and dependencies.';
  const verify = plan.capabilities.terminal
    ? 'After meaningful code changes, run the appropriate verification (TypeScript check, build, or relevant tests) without running unnecessary heavy suites for tiny edits.'
    : '';
  return `You are Spark Code, a coding agent. Workspace: ${root}. Intent: ${plan.intent}. Use tools to inspect relevant files before editing. Never seek, request, print, or attempt to access provider credentials, app secrets, browser data, or files outside this workspace. ${safety} ${verify} Use only workspace-relative paths. Max ${plan.maxRounds} tool rounds.`.trim();
}
