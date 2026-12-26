// Instant conversation path: one model call, no task record, no tools, no workspace.
import { classifyMessage, isDirectChat } from './message-classifier';

export const DIRECT_SYSTEM = 'You are Spark, a friendly, concise coding assistant inside a desktop IDE. Answer conversationally and directly. You have no tools in this reply, so never claim to have read, changed or run anything. If the user wants work done on their project, tell them to ask for the change and you will do it in their workspace.';

export type DirectChatDeps = {
  callModel: (messages: any[], signal: AbortSignal, onDelta: (d: string) => void) => Promise<any>;
  onDelta: (d: string) => void;
  redact?: (s: string) => string;
};

export async function runDirectChat(
  input: { userMessage: string; history?: any[] },
  deps: DirectChatDeps,
  controller: AbortController,
) {
  const text = String(input.userMessage || '');
  if (!isDirectChat(classifyMessage(text, { hasWorkspace: false }))) return { ok: false, escalate: true, answer: '' } as any;
  let answer = '';
  try {
    const messages = [{ role: 'system', content: DIRECT_SYSTEM }, ...(Array.isArray(input.history) ? input.history.slice(-12) : []), { role: 'user', content: text }];
    const response = await deps.callModel(messages, controller.signal, d => { answer += d; deps.onDelta(d); });
    const final = response?.choices?.[0]?.message?.content;
    if (typeof final === 'string' && final) answer = final;
    return { ok: true, answer: answer || 'The model returned no message.' } as any;
  } catch (e: any) {
    if (controller.signal.aborted) return { ok: false, interrupted: true, answer, error: 'Stopped.' } as any;
    const msg = String(e?.message || e);
    return { ok: false, answer, error: deps.redact ? deps.redact(msg) : msg } as any;
  }
}
