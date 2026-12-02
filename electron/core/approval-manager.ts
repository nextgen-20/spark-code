import { randomUUID } from 'node:crypto';
import type { PermissionDecision, PermissionRequest } from './contracts';

type PendingApproval = {
  request: PermissionRequest;
  resolve: (decision: PermissionDecision) => void;
};

export class ApprovalManager {
  private pending = new Map<string, PendingApproval>();
  private taskApprovals = new Map<string, Set<string>>();

  isApprovedForTask(taskId: string, signature: string): boolean {
    return this.taskApprovals.get(taskId)?.has(signature) ?? false;
  }

  listPending(): PermissionRequest[] {
    return [...this.pending.values()].map(item => item.request);
  }

  requestApproval(
    input: Omit<PermissionRequest, 'approvalId'>,
    signature: string,
    abortSignal?: AbortSignal,
  ): Promise<PermissionDecision> {
    if (this.isApprovedForTask(input.taskId, signature)) {
      return Promise.resolve({ approvalId: 'task-cached', decision: 'approve', scope: 'task' });
    }
    const approvalId = randomUUID();
    const request: PermissionRequest = { ...input, approvalId };
    return new Promise<PermissionDecision>(resolve => {
      const onAbort = () => {
        this.pending.delete(approvalId);
        resolve({ approvalId, decision: 'deny', scope: 'once' });
      };
      if (abortSignal?.aborted) {
        resolve({ approvalId, decision: 'deny', scope: 'once' });
        return;
      }
      abortSignal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(approvalId, {
        request,
        resolve: decision => {
          abortSignal?.removeEventListener('abort', onAbort);
          if (decision.decision === 'approve' && decision.scope === 'task') {
            const set = this.taskApprovals.get(input.taskId) || new Set<string>();
            set.add(signature);
            this.taskApprovals.set(input.taskId, set);
          }
          resolve(decision);
        },
      });
    });
  }

  respond(decision: PermissionDecision): PermissionRequest | null {
    const entry = this.pending.get(decision.approvalId);
    if (!entry) return null;
    this.pending.delete(decision.approvalId);
    entry.resolve(decision);
    return entry.request;
  }

  clearTask(taskId: string) {
    this.taskApprovals.delete(taskId);
    for (const [id, entry] of this.pending.entries()) {
      if (entry.request.taskId === taskId) {
        this.pending.delete(id);
        entry.resolve({ approvalId: id, decision: 'deny', scope: 'once' });
      }
    }
  }
}
