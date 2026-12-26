import React, { useCallback, useEffect, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, LoaderCircle, LogOut, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { modeOf, MODE_LABEL } from './providers';
import sparkMark from '../../assets/brand/spark-mark-64.png';

type PersonalProviderId = 'gemini' | 'groq' | 'openai' | 'openrouter' | 'custom';
type ProviderConfig = Record<string, any>;
type ModelMeta = Record<string, { provider?: string; contextLength?: number | null; capabilities?: Record<string, boolean>; metadata?: Record<string, unknown> }>;

const PERSONAL_PROVIDER_LIST: { id: PersonalProviderId; label: string; defaultUrl: string; placeholder: string; needsUrl: boolean }[] = [
  { id: 'gemini', label: 'Google AI Studio (Gemini API)', defaultUrl: 'https://generativelanguage.googleapis.com/v1beta', placeholder: 'AIza...', needsUrl: false },
  { id: 'groq', label: 'Groq', defaultUrl: 'https://api.groq.com/openai/v1', placeholder: 'gsk_...', needsUrl: false },
  { id: 'openai', label: 'OpenAI', defaultUrl: 'https://api.openai.com/v1', placeholder: 'sk-...', needsUrl: false },
  { id: 'openrouter', label: 'OpenRouter', defaultUrl: 'https://openrouter.ai/api/v1', placeholder: 'sk-or-v1-...', needsUrl: false },
  { id: 'custom', label: 'Custom OpenAI-compatible provider', defaultUrl: '', placeholder: 'Enter provider API key', needsUrl: true },
];

type Props = {
  provider: ProviderConfig;
  setProvider: (next: any) => void;
  models: string[];
  setModels: (models: string[]) => void;
  metadata: ModelMeta;
  setMetadata: (metadata: ModelMeta) => void;
  connection: 'checking' | 'connected' | 'disconnected';
  setConnection: (state: 'checking' | 'connected' | 'disconnected') => void;
  result: string;
  setResult: (text: string) => void;
  testing: boolean;
  setTesting: (busy: boolean) => void;
};

export default function ProviderSettings({
  provider, setProvider, models, setModels, metadata, setMetadata,
  connection, setConnection, result, setResult, testing, setTesting,
}: Props) {
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [secureStorage, setSecureStorage] = useState(true);
  const [configuredMap, setConfiguredMap] = useState<Record<string, boolean>>({});
  const [showCustomUrl, setShowCustomUrl] = useState(false);
  const [discoverySupported, setDiscoverySupported] = useState(true);
  const [manualModel, setManualModel] = useState('');
  const [localKeySaved, setLocalKeySaved] = useState(false);
  const [localKeyInput, setLocalKeyInput] = useState('');
  const [showLocalKey, setShowLocalKey] = useState(false);

  const [signedIn, setSignedIn] = useState(false);
  const [userEmail, setUserEmail] = useState('');
  const [showLogin, setShowLogin] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authMessage, setAuthMessage] = useState('');

  const mode = modeOf(provider.mode);
  const isPersonal = mode === 'personal'; // "Own key"
  const isLocal = mode === 'local';
  const activePid: PersonalProviderId = PERSONAL_PROVIDER_LIST.some(p => p.id === provider.personalProvider) ? (provider.personalProvider as PersonalProviderId) : 'gemini';
  const activeMeta = PERSONAL_PROVIDER_LIST.find(p => p.id === activePid) || PERSONAL_PROVIDER_LIST[0];
  const currentUrl = provider.baseUrlsByProvider?.[activePid] ?? activeMeta.defaultUrl;
  const keySaved = !!configuredMap[activePid];

  const loadPersonalStatus = useCallback(async () => {
    const st = await window.spark.personalStatus?.().catch(() => null);
    if (st) {
      setSecureStorage(!!st.secureStorage);
      setConfiguredMap(st.configured || {});
    }
  }, []);

  useEffect(() => {
    void window.spark.localKeyStatus?.().then((st: any) => setLocalKeySaved(!!st?.configured)).catch(() => {});
    void loadPersonalStatus();
    void window.spark.sharedStatus().then((account: any) => {
      setSignedIn(!!account.signedIn);
      setUserEmail(account.user?.email || '');
    }).catch(() => {});
  }, [loadPersonalStatus]);

  // Switching only changes where the NEXT request goes. Conversations stay,
  // model lists are cleared (never mixed) and the app re-tests the new route.
  const switchMode = (next: 'local' | 'shared' | 'personal') => {
    if (next === mode) return;
    setModels([]);
    setMetadata({});
    setResult('');
    setConnection('checking');
    if (next === 'local') {
      const m = provider.localModel || 'auto';
      setProvider({ ...provider, mode: 'local', name: MODE_LABEL.local, baseUrl: provider.localBaseUrl || 'http://127.0.0.1:31415/v1', model: m, selectedProvider: 'freellm' });
    } else if (next === 'personal') {
      const m = provider.personalModel || 'auto';
      setProvider({ ...provider, mode: 'personal', name: MODE_LABEL.personal, personalProvider: activePid, model: m, selectedProvider: activePid });
    } else {
      const m = provider.remoteModel || 'auto';
      setProvider({ ...provider, mode: 'shared', name: MODE_LABEL.shared, baseUrl: provider.remoteBaseUrl || 'https://spark-code-atiu.onrender.com', model: m, selectedProvider: m.includes(':') ? m.split(':')[0] : 'auto' });
    }
  };

  const saveLocalKey = async () => {
    try {
      await window.spark.saveLocalKey(localKeyInput);
      setLocalKeyInput(''); setShowLocalKey(false); setLocalKeySaved(true);
      setResult('Local API key saved securely.');
      await testConnection();
    } catch (e: any) { setResult(e?.message || 'Could not save the key.'); }
  };
  const removeLocalKey = async () => {
    try { await window.spark.removeLocalKey(); setLocalKeySaved(false); setResult('Local API key removed.'); await testConnection(); }
    catch (e: any) { setResult(e?.message || 'Could not remove the key.'); }
  };

  const selectPersonalProvider = (id: PersonalProviderId) => {
    setApiKeyInput('');
    setShowKey(false);
    setModels([]);
    setResult('');
    setDiscoverySupported(true);
    const savedModel = provider.modelsByProvider?.[id] || 'auto';
    setProvider({
      ...provider,
      mode: 'personal',
      personalProvider: id,
      selectedProvider: id,
      model: savedModel,
      personalModel: savedModel,
    });
  };

  const updateProviderUrl = (val: string) => {
    setProvider({
      ...provider,
      baseUrlsByProvider: { ...(provider.baseUrlsByProvider || {}), [activePid]: val },
    });
  };

  const changeModel = (value: string) => {
    if (isLocal) {
      setProvider({ ...provider, model: value, localModel: value, selectedProvider: 'freellm' });
    } else if (isPersonal) {
      setProvider({
        ...provider,
        model: value,
        personalModel: value,
        selectedProvider: activePid,
        modelsByProvider: { ...(provider.modelsByProvider || {}), [activePid]: value },
      });
    } else {
      const selectedProvider = value.includes(':') ? value.split(':')[0] : 'auto';
      setProvider({ ...provider, model: value, remoteModel: value, selectedProvider });
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setConnection('checking');
    setResult('');
    try {
      if (isPersonal) {
        const res = await window.spark.testPersonalProvider(activePid, currentUrl || undefined);
        setModels(res.models || []);
        setDiscoverySupported(res.discoverySupported !== false);
        setConnection(res.ok ? 'connected' : 'disconnected');
        setResult(res.message || '');
      } else {
        // Let the just-edited settings reach disk before the main process reads them.
        await new Promise(r => setTimeout(r, 450));
        const res = await window.spark.testProvider();
        setModels(res.models || []);
        setMetadata(res.metadata || {});
        setConnection(res.ok ? 'connected' : 'disconnected');
        setResult(res.message || (isLocal ? 'Could not connect to the local AI server.' : 'Could not connect to Shared AI.'));
      }
    } catch (e: any) {
      setConnection('disconnected');
      setResult(e?.message || 'Connection test failed.');
    } finally {
      setTesting(false);
    }
  };

  const saveKey = async () => {
    try {
      await window.spark.savePersonalKey(activePid, apiKeyInput);
      setApiKeyInput('');
      setShowKey(false);
      await loadPersonalStatus();
      setResult(`${activeMeta.label} key saved securely.`);
      await testConnection();
    } catch (e: any) {
      setResult(e?.message || 'Could not save API key.');
    }
  };

  const clearConnection = async () => {
    try {
      await window.spark.removePersonalKey(activePid);
      setApiKeyInput('');
      setModels([]);
      setConnection('disconnected');
      await loadPersonalStatus();
      setResult(`${activeMeta.label} credentials cleared.`);
    } catch (e: any) {
      setResult(e?.message || 'Could not clear credentials.');
    }
  };

  const applyManualModel = () => {
    const clean = manualModel.trim();
    if (!clean) return;
    const prefixed = clean.includes(':') ? clean : `${activePid}:${clean}`;
    if (!models.includes(prefixed)) setModels([prefixed, ...models]);
    changeModel(prefixed);
    setManualModel('');
  };

  const login = async () => {
    setTesting(true);
    setAuthMessage('');
    try {
      const res = await window.spark.sharedLogin(emailInput, passwordInput);
      setSignedIn(true);
      setUserEmail(res.user?.email || emailInput);
      setPasswordInput('');
      setEmailInput('');
      setShowLogin(false);
      setAuthMessage('Signed in securely.');
      await testConnection();
    } catch (e: any) {
      setAuthMessage(e?.message || 'Sign-in failed.');
    } finally {
      setTesting(false);
    }
  };

  const logout = async () => {
    setTesting(true);
    try {
      await window.spark.sharedLogout();
      setSignedIn(false);
      setUserEmail('');
      setAuthMessage('Signed out.');
      await testConnection();
    } finally {
      setTesting(false);
    }
  };

  const statusText = connection === 'checking' ? 'Checking' : connection === 'connected' ? 'Connected' : 'Disconnected';
  const modelChoices = [...new Set(['auto', ...models, ...(provider.model && provider.model !== 'auto' ? [provider.model] : [])])];

  return (
    <div className="provider-card primary-ai-provider">
      <div className="provider-title">
        <div className="provider-icon">
          <img className="logo-mini" src={sparkMark} alt="Spark Code" />
        </div>
        <div>
          <h3>{MODE_LABEL[mode]}</h3>
          <p>{isPersonal ? `${activeMeta.label} · encrypted with OS safeStorage` : isLocal ? 'An AI server on this computer · requests never leave your machine' : 'Spark Code hosted backend · provider keys stay on the server'}</p>
        </div>
        <span className={`connection ${connection}`}><i />{statusText}</span>
      </div>

      <div className="mode-switch-row" role="tablist" aria-label="AI connection mode">
        {(['local', 'shared', 'personal'] as const).map(m => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} className={`mode-switch-btn ${mode === m ? 'active' : ''}`} onClick={() => switchMode(m)}>
            {m === 'personal' ? <KeyRound size={13} /> : <ShieldCheck size={13} />} {MODE_LABEL[m]}
          </button>
        ))}
      </div>

      <div className="provider-form">
        {isLocal ? (
          <>
            <div className="settings-grid">
              <div>
                <label>Local server URL</label>
                <input className="text-field" value={provider.localBaseUrl || ''} spellCheck={false}
                  onChange={e => setProvider({ ...provider, localBaseUrl: e.target.value, baseUrl: e.target.value })}
                  placeholder="http://127.0.0.1:31415/v1" />
                <div className="field-hint">FreeLLM default. Plain http:// is accepted for localhost only; any other host must use https://.</div>
              </div>
              <div>
                <label>Model</label>
                <select className="text-field" value={provider.model || 'auto'} onChange={e => changeModel(e.target.value)}>
                  <option value="auto">Auto · Local server routing</option>
                  {models.map(id => <option key={id} value={id}>{id}</option>)}
                </select>
                {connection === 'connected' && models.length === 0 && <div className="field-hint">The local server is reachable but reports no models.</div>}
              </div>
            </div>
            <div className="settings-grid">
              <div>
                <label>API key (optional)</label>
                <div className="key-field">
                  <input type={showLocalKey ? 'text' : 'password'} autoComplete="new-password" spellCheck={false} value={localKeyInput}
                    placeholder={localKeySaved ? 'Saved securely · enter a new key to replace' : 'Only if your local server requires one'}
                    onChange={e => setLocalKeyInput(e.target.value)} />
                  <button type="button" title={showLocalKey ? 'Hide key' : 'Show key'} onClick={() => setShowLocalKey(!showLocalKey)}>{showLocalKey ? <EyeOff size={16} /> : <Eye size={16} />}</button>
                </div>
                <div className="field-hint">Encrypted with Electron safeStorage; never exposed to the renderer or logs.</div>
              </div>
            </div>
            <div className="settings-controls">
              <button type="button" className="primary-btn" disabled={!localKeyInput.trim() || !secureStorage || testing} onClick={() => void saveLocalKey()}>{localKeySaved ? 'Save new key' : 'Save key'}</button>
              <button type="button" className="secondary-btn" disabled={testing} onClick={() => void testConnection()}>
                {testing ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Test connection
              </button>
              {localKeySaved && <button type="button" className="danger-btn" disabled={testing} onClick={() => void removeLocalKey()}><Trash2 size={13} /> Remove key</button>}
            </div>
            {!secureStorage && <div className="provider-result">OS secure credential storage is unavailable; key saving is disabled.</div>}
          </>
        ) : isPersonal ? (
          <>
            <div className="settings-grid">
              <div>
                <label>Provider</label>
                <select className="text-field" value={activePid} onChange={e => selectPersonalProvider(e.target.value as PersonalProviderId)}>
                  {PERSONAL_PROVIDER_LIST.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.label}{configuredMap[p.id] ? ' (Key saved)' : ''}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label>Model</label>
                <select className="text-field" value={provider.model || 'auto'} onChange={e => changeModel(e.target.value)}>
                  {modelChoices.map(id => (
                    <option key={id} value={id}>
                      {id === 'auto' ? `Auto · ${activeMeta.label}` : id.replace(/^(gemini|groq|openai|openrouter|custom):/, '')}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="settings-grid">
              <div>
                <label>API key</label>
                <div className="key-field">
                  <input
                    type={showKey ? 'text' : 'password'}
                    autoComplete="new-password"
                    spellCheck={false}
                    value={apiKeyInput}
                    placeholder={keySaved ? 'Saved securely · enter a new key to replace' : activeMeta.placeholder}
                    onChange={e => setApiKeyInput(e.target.value)}
                  />
                  <button type="button" title={showKey ? 'Hide key' : 'Show key'} onClick={() => setShowKey(!showKey)}>
                    {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
                <div className="field-hint">Encrypted with Electron safeStorage; never exposed to the renderer or logs.</div>
              </div>

              {(activeMeta.needsUrl || showCustomUrl) ? (
                <div>
                  <label>{activeMeta.id === 'custom' ? 'Base URL (required)' : 'Custom Base URL (optional)'}</label>
                  <input
                    className="text-field"
                    value={currentUrl || ''}
                    onChange={e => updateProviderUrl(e.target.value)}
                    placeholder={activeMeta.defaultUrl || 'https://your-endpoint.example/v1'}
                  />
                </div>
              ) : (
                <div className="url-toggle-col">
                  <label>Endpoint</label>
                  <button type="button" className="secondary-btn" onClick={() => setShowCustomUrl(true)}>
                    Use custom Base URL
                  </button>
                </div>
              )}
            </div>

            {(!discoverySupported || models.length === 0) && (
              <div className="manual-model-row">
                <input
                  className="text-field"
                  value={manualModel}
                  onChange={e => setManualModel(e.target.value)}
                  placeholder="Manual model ID (e.g. gemini-2.5-flash, gpt-4o, llama-3.3-70b-versatile)"
                />
                <button type="button" className="secondary-btn" disabled={!manualModel.trim()} onClick={applyManualModel}>
                  Use model ID
                </button>
              </div>
            )}

            <div className="settings-controls">
              <button type="button" className="primary-btn" disabled={!apiKeyInput.trim() || !secureStorage || testing} onClick={() => void saveKey()}>
                {keySaved ? 'Save new key' : 'Save'}
              </button>
              <button type="button" className="secondary-btn" disabled={testing} onClick={() => void testConnection()}>
                {testing ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Test connection
              </button>
              {keySaved && (
                <button type="button" className="danger-btn" disabled={testing} onClick={() => void clearConnection()}>
                  <Trash2 size={13} /> Clear connection
                </button>
              )}
            </div>
            {!secureStorage && <div className="provider-result">OS secure credential storage is unavailable; key saving is disabled.</div>}
          </>
        ) : (
          <>
            <div className="settings-grid">
              <div>
                <label>Spark Code API URL</label>
                <input
                  className="text-field"
                  value={provider.remoteBaseUrl || provider.baseUrl || ''}
                  onChange={e => setProvider({ ...provider, baseUrl: e.target.value, remoteBaseUrl: e.target.value })}
                  placeholder="https://spark-code-atiu.onrender.com"
                />
              </div>
              <div>
                <label>Model</label>
                <select className="text-field" value={provider.model || 'auto'} onChange={e => changeModel(e.target.value)}>
                  <option value="auto">Auto · Backend routing</option>
                  {models.map(id => {
                    const context = metadata[id]?.contextLength;
                    return <option key={id} value={id}>{id}{context ? ` · ${context.toLocaleString()} context` : ''}</option>;
                  })}
                </select>
              </div>
            </div>
            <div className="settings-grid">
              <div>
                <label>Shared AI Account</label>
                {signedIn ? (
                  <div className="account-pill">
                    <ShieldCheck size={13} />
                    <span>{userEmail}</span>
                    <button type="button" className="secondary-btn" disabled={testing} onClick={() => void logout()}>
                      <LogOut size={13} /> Sign out
                    </button>
                  </div>
                ) : (
                  <>
                    <div className="account-pill">
                      <ShieldCheck size={13} />
                      <span>Guest access · no personal keys needed</span>
                      <button type="button" className="secondary-btn" onClick={() => setShowLogin(!showLogin)}>
                        {showLogin ? 'Cancel' : 'Sign in'}
                      </button>
                    </div>
                    {showLogin && (
                      <div className="account-login">
                        <input className="text-field" type="email" autoComplete="username" placeholder="Account email" value={emailInput} onChange={e => setEmailInput(e.target.value)} />
                        <input className="text-field" type="password" autoComplete="current-password" placeholder="Password" value={passwordInput} onChange={e => setPasswordInput(e.target.value)} />
                        <button type="button" className="primary-btn" disabled={!emailInput.trim() || !passwordInput || testing || !secureStorage} onClick={() => void login()}>
                          Sign in
                        </button>
                      </div>
                    )}
                  </>
                )}
                {authMessage && <div className="field-hint">{authMessage}</div>}
              </div>
            </div>
            <div className="settings-controls">
              <button type="button" className="secondary-btn" disabled={testing} onClick={() => void testConnection()}>
                {testing ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />} Test connection
              </button>
            </div>
          </>
        )}

        {result && (
          <div className={`provider-result ${connection === 'connected' ? 'good' : ''}`}>
            {connection === 'connected' ? <Check size={14} /> : null}
            <span>{result}</span>
          </div>
        )}
      </div>
    </div>
  );
}
