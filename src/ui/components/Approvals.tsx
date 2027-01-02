import React, { useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { PermissionDecision, PermissionRequest } from '../../../electron/core/contracts';

type Props = {
  requests: PermissionRequest[];
  onRespond: (decision: PermissionDecision) => Promise<void>;
};

const ACTION: Record<string, string> = { write_file: 'create or overwrite a file', edit_file: 'change a file', run_command: 'run a command', browse_page: 'open a web page', start_dev_server: 'start a dev server' };

export default function Approvals({ requests, onRespond }: Props) {
  const [busy, setBusy] = useState(false);
  const req = requests[0];
  if (!req) return null;

  const decide = async (decision: 'approve' | 'deny', scope: 'once' | 'task') => {
    setBusy(true);
    try {
      await onRespond({ approvalId: req.approvalId, decision, scope });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="project-overlay" role="dialog" aria-modal="true" aria-label="Approval required">
      <div className="project-dialog approval-dialog">
        <div className="dialog-mark"><ShieldAlert size={18} /></div>
        <h2>Spark wants to {ACTION[req.tool] || `use ${req.tool}`}</h2>
        <p>{req.reason}</p>
        <pre className="approval-cmd">{req.summary}</pre>
        <div className="dialog-actions">
          <button type="button" className="secondary-btn" disabled={busy} onClick={() => decide('deny', 'once')}>
            Deny
          </button>
          <button type="button" className="secondary-btn" disabled={busy} onClick={() => decide('approve', 'task')}>
            Allow for this task
          </button>
          <button type="button" className="primary-btn" disabled={busy} onClick={() => decide('approve', 'once')}>
            Allow once
          </button>
        </div>
      </div>
    </div>
  );
}
