// Lightweight, model-free classification of a chat message. Runs in both the
// main process and the renderer, so it must stay pure and cheap.
//
//   conversational - greetings, thanks, small talk          -> instant direct chat
//   informational  - general questions needing no workspace -> instant direct chat
//   small_task     - a focused change or lookup in a project -> quiet agent run
//   complex_task   - build / multi-file / long-running work  -> visible workflow
//
// The classifier only chooses how much ceremony a message gets. It never
// decides what the agent may do: approvals and verification are enforced by
// the task engine for every agent run, whichever class started it.

export type MessageClass = 'conversational' | 'informational' | 'small_task' | 'complex_task';

export type Classification = { kind: MessageClass; reason: string; confidence: number };

const SMALL_TALK_RE = /^(?:hi+|hello+|hey+|hiya|yo|sup|howdy|good\s+(?:morning|afternoon|evening|night)|thanks?(?:\s+a\s+lot|\s+so\s+much)?|thank\s+you(?:\s+so\s+much)?|thx|ty|cheers|ok(?:ay)?|cool|nice|great|awesome|perfect|got\s+it|sounds\s+good|bye|goodbye|see\s+you|lol|haha|how\s+are\s+you|how'?s\s+it\s+going|what'?s\s+up|who\s+are\s+you|what\s+can\s+you\s+do|are\s+you\s+there)(?:\s+(?:spark|there|again|buddy|friend))?\s*[!.?]*$/i;
const COMPLEX_RE = /\b(?:refactor|migrate|rewrite|re-?architect|restructure|overhaul|from\s+scratch|end[-\s]to[-\s]end|full(?:y)?[-\s]?(?:featured|stack|app|application)|entire|whole\s+(?:app|project|codebase|repo)|across\s+(?:the\s+)?(?:project|codebase|files|repo)|multiple\s+files|several\s+files|authentication|dashboard|e-?commerce|backend\s+and\s+frontend|frontend\s+and\s+backend|set\s*up\s+(?:ci|tests?|testing|docker|database))\b/i;
const BUILD_RE = /\b(?:create|build|make|generate|develop|write|code|scaffold|set\s*up|start)\b[^.?!]{0,60}\b(?:app|application|website|web\s*site|web\s*page|landing\s+page|page|site|game|calculator|tool|script|api|server|dashboard|cli|bot|extension|clone|project|todo|tracker|portfolio|component)\b/i;
const ACTION_RE = /\b(?:fix|change|rename|add|remove|delete|update|edit|modify|replace|move|extract|implement|install|run|test|lint|format|commit|undo|revert|swap|tweak|adjust|convert|make\s+(?:it|the|this)|set|increase|decrease|hide|show|center|align|style|debug)\b/i;
const WORKSPACE_REF_RE = /(?:\b(?:this|my|the|our)\s+(?:project|repo|repository|codebase|workspace|folder|file|files|function|component|class|module|page|button|test|tests|config|script|code|app|bug|error|route|endpoint|style|css)\b|[\w./-]+\.(?:tsx?|jsx?|cjs|mjs|json|css|scss|html?|py|rs|go|java|md|ya?ml|toml|sh|c|cpp|h|rb|php)\b|\bpackage\.json\b|\bsrc\/)/i;
const QUESTION_START_RE = /^(?:what|why|how|when|where|which|who|can|could|does|do|is|are|should|would|will|explain|describe|tell\s+me|compare|difference|define|give\s+me\s+an?\s+(?:example|overview|summary)|show\s+me\s+(?:an?\s+)?example|teach|help\s+me\s+understand)\b/i;

export function classifyMessage(message: string, opts: { hasWorkspace: boolean }): Classification {
  const text = String(message || '').trim();
  if (!text) return { kind: 'conversational', reason: 'empty message', confidence: 0.9 };

  if (text.length <= 60 && SMALL_TALK_RE.test(text)) {
    return { kind: 'conversational', reason: 'greeting or small talk', confidence: 0.95 };
  }

  const wantsBuild = BUILD_RE.test(text);
  const refsWorkspace = WORKSPACE_REF_RE.test(text);
  const action = ACTION_RE.test(text);

  if (wantsBuild || COMPLEX_RE.test(text) || text.length > 400) {
    // "Explain how to build a todo app" is a question, not a build request.
    if (!(QUESTION_START_RE.test(text) && !refsWorkspace && !/\b(?:for\s+me|please)\b/i.test(text) && /\b(?:explain|how|what|why|difference|compare|describe)\b/i.test(text.slice(0, 20)))) {
      return { kind: 'complex_task', reason: wantsBuild ? 'asks to build something' : 'multi-step or large change', confidence: wantsBuild ? 0.9 : 0.8 };
    }
  }

  if (opts.hasWorkspace && (refsWorkspace || action) && !(QUESTION_START_RE.test(text) && !refsWorkspace)) {
    // A question about "this file" still needs the tools to read it, but it is quick and read-only.
    return { kind: 'small_task', reason: action ? 'focused change in the project' : 'question about the project', confidence: action ? 0.75 : 0.6 };
  }

  if (!opts.hasWorkspace && refsWorkspace && action && !QUESTION_START_RE.test(text)) {
    // Wants project work but nothing is open: let the engine ask for a workspace.
    return { kind: 'small_task', reason: 'project change with no folder open', confidence: 0.6 };
  }

  if (QUESTION_START_RE.test(text) || text.endsWith('?')) {
    return { kind: 'informational', reason: 'general question', confidence: 0.8 };
  }

  // Unknown phrasing. With a project open, prefer the agent (it can look at the code); otherwise just talk.
  return opts.hasWorkspace
    ? { kind: 'small_task', reason: 'unclear request in a project', confidence: 0.35 }
    : { kind: 'informational', reason: 'no project open, answering directly', confidence: 0.5 };
}

/** True when the message should bypass the agent engine entirely. */
export function isDirectChat(c: Classification): boolean {
  return c.kind === 'conversational' || c.kind === 'informational';
}

/**
 * Escalation: a run that started quiet becomes visible once its real activity
 * shows it is bigger than expected. Inputs are counted from actual events.
 */
export function shouldEscalate(activity: { toolCalls: number; filesChanged: number; installs: number; devServer: boolean; elapsedMs: number }): boolean {
  return activity.filesChanged >= 3 || activity.toolCalls >= 8 || activity.installs > 0 || activity.devServer || activity.elapsedMs > 45_000;
}
