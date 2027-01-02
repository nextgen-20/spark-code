import React from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePreference } from '../hooks/useTheme';
import sparkWordmark from '../../../assets/brand/spark-code-wordmark.png';
import pkg from '../../../package.json';

const THEMES: { id: ThemePreference; label: string; icon: React.ReactNode }[] = [
  { id: 'light', label: 'Light', icon: <Sun size={15} /> },
  { id: 'dark', label: 'Dark', icon: <Moon size={15} /> },
  { id: 'system', label: 'System', icon: <Monitor size={15} /> },
];

export function AppearanceSection({ preference, resolved, onChange }: { preference: ThemePreference; resolved: 'light' | 'dark'; onChange: (p: ThemePreference) => void }) {
  return (
    <div className="sv-card">
      <h3>Theme</h3>
      <div className="seg" role="radiogroup" aria-label="Theme">
        {THEMES.map(t => (
          <button key={t.id} type="button" role="radio" aria-checked={preference === t.id} className={preference === t.id ? 'active' : ''} onClick={() => onChange(t.id)}>
            {t.icon}{t.label}
          </button>
        ))}
      </div>
      <p className="sv-hint">{preference === 'system' ? `Following your operating system. Currently ${resolved}.` : `Spark Code stays ${preference} regardless of your operating system.`}</p>
    </div>
  );
}

function Toggle({ on, onChange, label, hint }: { on: boolean; onChange: () => void; label: string; hint: string }) {
  return (
    <div className="sv-row">
      <div><strong>{label}</strong><p>{hint}</p></div>
      <button type="button" role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} onClick={onChange}><i /></button>
    </div>
  );
}

export type BrowserAccess = 'off' | 'ask' | 'on';
const BROWSER_HINT: Record<BrowserAccess, string> = {
  off: 'Spark cannot open web pages. The browser tool is not offered to the model.',
  ask: 'Spark asks before it opens a site, once per site for each task. Pages are read only: no clicking, typing or signing in.',
  on: 'Spark can read web pages without asking. Page text is sent to the model you chose, so leave this off for sensitive work.',
};

export function PermissionsSection({ askBeforeEdits, onToggle, browserAccess, onBrowserAccess }: { askBeforeEdits: boolean; onToggle: () => void; browserAccess: BrowserAccess; onBrowserAccess: (v: BrowserAccess) => void }) {
  return (
    <>
      <div className="sv-card">
        <Toggle on={askBeforeEdits} onChange={onToggle} label="Ask before edits"
          hint="When on, Spark waits for your approval before it creates or changes any file. Denying skips that edit and Spark carries on without it." />
      </div>
      <div className="sv-card">
        <h3>Built-in browser</h3>
        <div className="seg" role="radiogroup" aria-label="Built-in browser access">
          {(['off', 'ask', 'on'] as BrowserAccess[]).map(v => (
            <button key={v} type="button" role="radio" aria-checked={browserAccess === v} className={browserAccess === v ? 'active' : ''} onClick={() => onBrowserAccess(v)}>{v === 'off' ? 'Off' : v === 'ask' ? 'Ask first' : 'Allow'}</button>
          ))}
        </div>
        <p className="sv-hint">{BROWSER_HINT[browserAccess]}</p>
      </div>
      <div className="sv-card">
        <h3>Always asks, regardless of this setting</h3>
        <ul className="sv-list">
          <li>Installing packages from the internet.</li>
          <li>Commands that are blocked as high risk, or not on the standard build, test and git-read list in an untrusted workspace.</li>
        </ul>
      </div>
      <div className="sv-card">
        <h3>Privacy</h3>
        <p className="sv-hint">Provider keys you add here are encrypted with your operating system&rsquo;s secure storage and used only by the desktop app&rsquo;s main process. Shared provider keys stay on the Spark Code backend. Your sessions are stored on this computer.</p>
      </div>
    </>
  );
}

export function GeneralSection({ enterToSend, onToggle }: { enterToSend: boolean; onToggle: () => void }) {
  return (
    <div className="sv-card">
      <Toggle on={enterToSend} onChange={onToggle} label="Press Enter to send"
        hint={enterToSend ? 'Enter sends your message. Shift+Enter adds a new line.' : 'Ctrl+Enter sends your message. Enter adds a new line.'} />
    </div>
  );
}

export function AboutSection() {
  return (
    <div className="sv-card">
      <div className="brand-plate big"><img src={sparkWordmark} alt="Spark Code" /></div>
      <p className="sv-hint">Version {pkg.version}</p>
      <p className="sv-hint">A local-first desktop coding agent. Your projects stay on this computer; you choose which model does the work.</p>
    </div>
  );
}
