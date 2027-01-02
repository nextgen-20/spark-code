import React from 'react';
import { Github, Info, KeyRound, Palette, ShieldCheck, SlidersHorizontal } from 'lucide-react';

export type SettingsSection = 'appearance' | 'models' | 'github' | 'permissions' | 'general' | 'about';

export const SETTINGS_NAV: { id: SettingsSection; label: string; icon: React.ReactNode; blurb: string }[] = [
  { id: 'appearance', label: 'Appearance', icon: <Palette size={15} />, blurb: 'Choose how Spark Code looks.' },
  { id: 'models', label: 'Models & API keys', icon: <KeyRound size={15} />, blurb: 'Providers, keys and the models you can pick from.' },
  { id: 'github', label: 'GitHub', icon: <Github size={15} />, blurb: 'Connect to browse and clone repositories.' },
  { id: 'permissions', label: 'Permissions & privacy', icon: <ShieldCheck size={15} />, blurb: 'Control what the agent may do on its own.' },
  { id: 'general', label: 'General', icon: <SlidersHorizontal size={15} />, blurb: 'Everyday preferences.' },
  { id: 'about', label: 'About Spark Code', icon: <Info size={15} />, blurb: 'Version and project information.' },
];

type Props = {
  section: SettingsSection;
  onSection: (s: SettingsSection) => void;
  onBack: () => void;
  sections: Record<SettingsSection, React.ReactNode>;
};

export default function SettingsView({ section, onSection, onBack, sections }: Props) {
  const current = SETTINGS_NAV.find(n => n.id === section)!;
  return (
    <section className="sv">
      <aside className="sv-nav" aria-label="Settings sections">
        <button type="button" className="sv-back" onClick={onBack}>&larr; Back</button>
        <h2>Settings</h2>
        <div role="tablist" aria-orientation="vertical" className="sv-tabs">
          {SETTINGS_NAV.map(n => (
            <button key={n.id} type="button" role="tab" aria-selected={n.id === section} className={n.id === section ? 'active' : ''} onClick={() => onSection(n.id)}>
              {n.icon}<span>{n.label}</span>
            </button>
          ))}
        </div>
      </aside>
      <div className="sv-body" role="tabpanel" aria-label={current.label}>
        <header className="sv-head"><h1>{current.label}</h1><p>{current.blurb}</p></header>
        {sections[section]}
      </div>
    </section>
  );
}
