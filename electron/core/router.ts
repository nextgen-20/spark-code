// Context-aware routing of one chat message. Re-evaluated on every turn.
//
// Rules decide the obvious cases instantly and for free (greetings, plain questions, clear
// edits and builds, short follow-ups to a task that just ran). Only when the rules are unsure
// is one tiny model call made to classify the message. A route NEVER produces an answer; it
// only decides which path generates one. Direct chat is always answered by the selected model.
import { classifyMessage } from './message-classifier';

export type Route = 'chat' | 'clarify' | 'investigate' | 'edit' | 'build';
export type RouteDecision = { route: Route; confidence: number; reason: string; source: 'rules' | 'semantic' | 'fallback' };
export type RouteContext = {
  hasWorkspace: boolean;
  /** Last few turns, oldest first. `task` marks assistant turns produced by the agent. */
  recent: { role: string; content: string; task?: boolean }[];
};

export const CONFIDENT = 0.6;

// Multilingual / Hinglish small talk and greetings (romanised or native script).
const GREET_WORDS = '(?:hi+|hello+|hey+|hiya|yo|sup|howdy|namaste|namaskar|namaskaram|salaam|salam|assalam\\s*o?\\s*alaikum|hola|bonjour|salut|hallo|ciao|ol[aá]|kem\\s*cho|vanakkam|sat\\s*sri\\s*akal|good\\s+(?:morning|afternoon|evening|night)|नमस्ते|नमस्कार|हेलो|हैलो|你好|こんにちは|안녕|مرحبا|привет)';
const GREET_PREFIX_RE = new RegExp(`^\\s*${GREET_WORDS}(?:\\s+(?:spark|there|bhai|yaar|dost|friend|buddy|sir|ji))?\\s*[,!.:;-]*\\s*`, 'i');
const SMALL_TALK_RE = /^(?:how\s+are\s+(?:you|u)|how'?s\s+it\s+going|what'?s\s+up|who\s+are\s+you|what\s+can\s+you\s+do|are\s+you\s+there|thanks?|thank\s+you|thx|ty|cheers|ok(?:ay)?|cool|nice|great|awesome|perfect|got\s+it|bye|goodbye|lol|haha|kaise\s+ho|kya\s+haal|kya\s+hal|kaisa\s+hai|kya\s+chal\s+raha|kya\s+kar\s+rahe|shukriya|dhanyavad|dhanyawad|theek\s+hai|thik\s+hai|accha|achha|badhiya|mast|gracias|merci|danke|obrigad[oa]|c[oó]mo\s+est[aá]s|[çc]a\s+va|wie\s+geht'?s|धन्यवाद|शुक्रिया|कैसे\s+हो|आप\s+कैसे\s+हैं|क्या\s+हाल)\b[^.?!]{0,25}[!.?]*$/i;

const BUILD_WORDS = '(?:aplicaci[oó]n|p[aá]gina|sitio|juego|calculadora|jeu|anwendung|seite|spiel|rechner|app|application|website|web\\s*site|web\\s*page|landing\\s+page|page|site|game|calculator|tool|script|api|server|dashboard|bot|extension|clone|project|todo|tracker|portfolio|component)';
const BUILD_ML_RE = new RegExp(`\\b(?:bana(?:o|\\s*do|\\s*de|na)|banado|banao|crea|construye|haz|genera|erstelle|baue|cr[ée]e|construis|fais)\\b[^.?!]{0,60}\\b${BUILD_WORDS}\\b|\\b${BUILD_WORDS}\\b[^.?!]{0,40}\\b(?:bana(?:o|\\s*do|\\s*de)|banado)\\b`, 'i');
const EDIT_ML_RE = /\b(?:badal(?:o|\s*do)?|badlo|theek\s+kar(?:o|\s*do)?|sahi\s+kar(?:o|\s*do)?|hata\s*(?:o|do|de)|jod(?:o|\s*do)|add\s+kar(?:o|\s*do)?|change\s+kar(?:o|\s*do)?|fix\s+kar(?:o|\s*do)?|update\s+kar(?:o|\s*do)?|kar\s+do|cambia|arregla|a[ñn]ade|elimina|[äa]ndere|behebe|f[üu]ge|corrige|modifie|ajoute|supprime)\b/i;
const QUESTION_ML_RE = /^(?:kya|kaise|kaisa|kyun|kyu|kab|kahan|kaun|kitna|samjha(?:o|iye)|batao|bataiye|c[oó]mo|qu[eé]|por\s+qu[eé]|cu[aá]l|wie|was|warum|wer|comment|pourquoi|qu'est|क्या|कैसे|क्यों|समझाओ)\b/i;

const EDIT_VERB_RE = /\b(?:fix|change|rename|add|remove|delete|update|edit|modify|replace|move|extract|implement|install|run|lint|format|swap|tweak|adjust|convert|make\s+(?:it|the|this|that)|set|increase|decrease|hide|show|center|align|style|refactor|rewrite|optimi[sz]e)\b/i;
export const INVESTIGATE_RE = /\b(?:why\s+(?:is|are|does|do|did|isn'?t|aren'?t|doesn'?t)\b[^.?!]{0,60}\b(?:fail|failing|failed|error|erroring|broken|break|crash|crashing|slow|working|work|working)|what'?s\s+wrong|what\s+is\s+wrong|what\s+does\s+(?:this|the)\s+(?:project|repo|codebase|app|file)\b|what\s+(?:is|does)\s+[\w./-]+\.\w{1,5}\b|where\s+(?:is|are|do)\b[^.?!]{0,40}\b(?:defined|handled|used|located|configured)|find\s+(?:the\s+)?(?:cause|reason|bug|source)|debug|investigate|diagnose|look\s+(?:into|at)|review|audit|summari[sz]e\s+(?:this|the)\s+(?:project|repo|codebase)|explain\s+(?:this|the|my)\s+(?:project|repo|codebase|app|file|folder)|kyun\s+(?:fail|nahi|nahin)|kaam\s+nahi\s+kar)\b/i;
const FOLLOWUP_RE = /^(?:yes|yeah|yep|yup|ok(?:ay)?\s+(?:do|go|proceed|continue)|do\s+it|go\s+ahead|proceed|continue|also|now|then|and|and\s+then|next|again|instead|actually|same\s+(?:for|with|here)|haan|ha|kar\s+do|karo|chalo|ab|aur|bhi|fir|phir|and\s+also|plus|one\s+more|undo|revert|it|that|this)\b/i;
const DESTRUCTIVE_RE = /\b(?:delete|remove|drop|wipe|purge|destroy|erase|reset|clean\s+up|hata\s*(?:o|do|de)|elimina|supprime)\b/i;
const CODE_FENCE_RE = /```/;
const FILE_REF_RE = /[\w./-]+\.(?:tsx?|jsx?|cjs|mjs|json|css|scss|html?|py|rs|go|java|md|ya?ml|toml|sh|c|cpp|h|rb|php)\b|\b(?:package\.json|src\/)|\b(?:my|this|the|our)\s+(?:project|repo|repository|codebase|workspace|folder|app)\b/i;

function hasLatin(text: string): boolean { return /[A-Za-z]{2}/.test(text); }
export function looksLikePastedCode(text: string): boolean {
  if (CODE_FENCE_RE.test(text)) return true;
  const lines = text.split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 3) return false;
  const codey = lines.filter(l => /[{};]\s*$|^\s*(?:def|class|function|const|let|var|import|from|return|if|for|while|public|private|#include|<\/?\w+)\b|=>|\)\s*{/.test(l)).length;
  return codey >= Math.max(2, Math.floor(lines.length * 0.4));
}

const decision = (route: Route, confidence: number, reason: string, source: RouteDecision['source'] = 'rules'): RouteDecision => ({ route, confidence, reason, source });

/** Rule-based pass. Confidence below CONFIDENT means "ask the semantic classifier". */
export function ruleRoute(message: string, ctx: RouteContext): RouteDecision {
  const text = String(message || '').trim();
  if (!text) return decision('chat', 0.9, 'empty message');

  // "Hi, can you build a calculator?" -> judge the request, not the greeting.
  const greet = text.match(GREET_PREFIX_RE);
  if (greet) {
    const rest = text.slice(greet[0].length).trim();
    if (!rest) return decision('chat', 0.98, 'greeting');
    const inner = ruleRoute(rest, ctx);
    return { ...inner, reason: `greeting + ${inner.reason}` };
  }
  if (text.length <= 70 && SMALL_TALK_RE.test(text)) return decision('chat', 0.95, 'small talk');

  const pasted = looksLikePastedCode(text);
  const refsFile = FILE_REF_RE.test(text);
  const lastTurnWasTask = ctx.hasWorkspace && !![...ctx.recent].reverse().find(m => m.role === 'assistant')?.task;
  const isQuestion = QUESTION_ML_RE.test(text) || /^(?:what|why|how|when|where|which|who|can|could|does|do|is|are|should|would|will|explain|describe|tell\s+me|compare|define|teach)\b/i.test(text) || /\?\s*$/.test(text);

  if (pasted) {
    // Code in the message is the subject. Answer from it; don't go edit project files unless a file or project is named.
    if (refsFile && EDIT_VERB_RE.test(text) && ctx.hasWorkspace && !isQuestion) return decision('edit', 0.65, 'edit request naming a project file');
    return decision('chat', 0.85, 'question about pasted code');
  }

  if (!hasLatin(text) && !/[\u0900-\u097F]/.test(text)) return decision('chat', 0.3, 'script the rules do not cover');

  const c = classifyMessage(text, { hasWorkspace: ctx.hasWorkspace });
  const ml = BUILD_ML_RE.test(text);

  // "Explain how to build a todo app" is a question, even though it contains a build phrase.
  if (isQuestion && !refsFile && !/\b(?:for\s+me|please|kar\s+do|bana\s*do|banao)\b/i.test(text) && !ml) {
    if (!(ctx.hasWorkspace && INVESTIGATE_RE.test(text))) {
      return c.kind === 'complex_task' || c.kind === 'small_task'
        ? decision('chat', 0.7, 'how-to or conceptual question')
        : decision('chat', Math.max(c.confidence, 0.8), 'general question');
    }
  }

  if (ml || c.kind === 'complex_task') return decision('build', ml ? 0.85 : c.confidence, ml ? 'asks to build something' : c.reason);

  const editWord = EDIT_VERB_RE.test(text) || EDIT_ML_RE.test(text);
  if (ctx.hasWorkspace && INVESTIGATE_RE.test(text) && !(editWord && /\b(?:and|then|aur|phir)\b[^.?!]*\b(?:fix|change|update|edit|make|rename|add|remove|theek|badlo)\b/i.test(text))) {
    return decision('investigate', 0.8, 'asks to look into the project');
  }

  // Short follow-up right after the agent finished something ("make it blue", "also add a reset button").
  if (lastTurnWasTask && text.length <= 160 && (FOLLOWUP_RE.test(text) || editWord)) {
    return decision('edit', 0.8, 'follow-up to the previous task');
  }

  if (ctx.hasWorkspace && editWord) return decision('edit', 0.78, c.reason);
  if (!ctx.hasWorkspace && editWord && refsFile) return decision('edit', 0.6, 'project change, no folder open');
  if (ctx.hasWorkspace && FILE_REF_RE.test(text) && isQuestion) return decision('investigate', 0.7, 'question about project files');

  if (c.kind === 'conversational') return decision('chat', c.confidence, c.reason);
  if (c.kind === 'informational') return decision('chat', c.confidence, c.reason);
  return decision('chat', Math.min(c.confidence, 0.45), 'ambiguous');
}

const SEMANTIC_SYSTEM = `You route messages inside a coding IDE. Read the user's latest message and reply with exactly ONE word:
chat - conversation, or a question/explanation that needs no access to the user's project
investigate - needs reading the user's project files to answer, with NO changes
edit - modify the user's existing project (fix, change, add, update)
build - create a new application or multi-file project
clarify - too ambiguous or risky to act on; a short clarifying question is better
Reply with the single word only.`;

export type SemanticCall = (messages: { role: string; content: string }[], signal?: AbortSignal) => Promise<string>;

export function parseSemantic(reply: string): Route | null {
  const w = String(reply || '').toLowerCase().match(/\b(chat|investigate|edit|build|clarify)\b/);
  return w ? (w[1] as Route) : null;
}

export async function decideRoute(message: string, ctx: RouteContext, semantic?: SemanticCall, signal?: AbortSignal): Promise<RouteDecision> {
  const rules = ruleRoute(message, ctx);
  if (rules.confidence >= CONFIDENT || !semantic) {
    return rules.confidence >= CONFIDENT ? rules : { ...rules, route: 'chat', source: 'fallback', reason: `${rules.reason}; unsure, answering in chat` };
  }
  try {
    const context = ctx.recent.slice(-4).map(m => `${m.role}${m.task ? ' (agent task)' : ''}: ${String(m.content).slice(0, 200)}`).join('\n');
    const prompt = `Project open: ${ctx.hasWorkspace ? 'yes' : 'no'}\nRecent turns:\n${context || '(none)'}\n\nLatest message:\n${String(message).slice(0, 800)}`;
    const reply = await semantic([{ role: 'system', content: SEMANTIC_SYSTEM }, { role: 'user', content: prompt }], signal);
    const route = parseSemantic(reply);
    if (route) {
      // Unsure messages never trigger destructive work on their own.
      if ((route === 'edit' || route === 'build') && DESTRUCTIVE_RE.test(message)) return decision('clarify', 0.6, 'possibly destructive and ambiguous', 'semantic');
      return decision(route, 0.7, 'classified by the model', 'semantic');
    }
  } catch { /* fall through */ }
  return decision('chat', 0.4, `${rules.reason}; classifier unavailable, answering in chat`, 'fallback');
}
