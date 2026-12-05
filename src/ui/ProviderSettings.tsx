import React, { useCallback, useEffect, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound, LoaderCircle, LogOut, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import sparkMark from '../../assets/brand/spark-mark-64.png';

type PersonalProviderId = 'gemini' | 'groq' | 'openai' | 'freellm' | 'openrouter' | 'custom';
type ProviderConfig = Record<string, any>;
type ModelMeta = Record<string, { provider?: string; contextLength?: number | null; capabilities?: Record<string, boolean>; metadata?: Record<string, unknown> }>;

const PERSONAL_PROVIDER_LIST: { id: PersonalProviderId; label: string; defaultUrl: string; placeholder: string; needsUrl: boolean }[] = [
  { id: 'gemini', label: 'Google AI Studio (Gemini API)', defaultUrl: 'https://generativelanguage.googleapis.com/v1beta', placeholder: 'AIza...', needsUrl: false },
  { id: 'groq', label: 'Groq', defaultUrl: 'https://api.groq.com/openai/v1', placeholder: 'gsk_...', needsUrl: false },
  { id: 'openai', label: 'OpenAI', defaultUrl: 'https://api.openai.com/v1', placeholder: 'sk-...', needsUrl: false },
  { id: 'freellm', label: 'FreeLLM', defaultUrl: 'http://127.0.0.1:31415/v1', placeholder: 'Optional for local FreeLLM server', needsUrl: true },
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

  const [signedIn, setSignedIn] = useState(false);
  const [userEmail, setUserEmail] = useState('');
  const [showLogin, setShowLogin] = useState(false);
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authMessage, setAuthMessage] = useState('');

  const isPersonal = provider.mode === 'personal' || provider.mode === 'local';
  const activePid: PersonalProviderId = (provider.personalProvider as PersonalProviderId) || (provider.mode === 'local' ? 'freellm' : 'gemini');
  const activeMeta = PERSONAL_PROVIDER_LIST.find(p => p.id === activePid) || PERSONAL_PROVIDER_LIST[0];
  const currentUrl = provider.baseUrlsByProvider?.[activePid] ?? (activePid === 'freellm' ? provider.localBaseUrl : activeMeta.defaultUrl);
  const keySaved = !!configuredMap[activePid];

  const loadPersonalStatus = useCallback(async () => {
    const st = await window.spark.personalStatus?.().catch(() => null);
    if (st) {
      setSecureStorage(!!st.secureStorage);
      setConfiguredMap(st.configured || {});
    }
  }, []);

  useEffect(() => {
    void loadPersonalStatus();
    void window.spark.sharedStatus().then((account: any) => {
      setSignedIn(!!account.signedIn);
      setUserEmail(account.user?.email || '');
    }).catch(() => {});
  }, [loadPersonalStatus]);

  const switchPrimaryMode = (mode: 'personal' | 'shared') => {
    setModels([]);
    setMetadata({});
    setResult('');
    if (mode === 'personal') {
      const m = provider.personalModel || provider.localModel || 'auto';
      setProvider({
        ...provider,
        mode: 'personal',
        name: 'Personal API Key',
        personalProvider: activePid,
        model: m,
        selectedProvider: activePid,
      });
    } else {
      const m = provider.remoteModel || 'auto';
      setProvider({
        ...provider,
        mode: 'shared',
        name: 'Shared AI',
        baseUrl: provider.remoteBaseUrl || 'https://spark-code-atiu.onrender.com',
        model: m,
        selectedProvider: m.includes(':') ? m.split(':')[0] : 'auto',
      });
    }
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
      ...(activePid === 'freellm' ? { localBaseUrl: val } : {}),
    });
  };

  const changeModel = (value: string) => {
    if (isPersonal) {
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
        const res = await window.spark.testProvider();
        setModels(res.models || []);
        setMetadata(res.metadata || {});
        setConnection(res.ok ? 'connected' : 'disconnected');
        setResult(res.message || 'Could not connect to Shared AI.');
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
  const modelChoices = isPersonal ? [...new Set(['auto', ...models, ...(provider.model && provider.model !== 'auto' ? [provider.model] : [])])] : ['auto', ...models];

  return (
    <div className="provider-card primary-ai-provider">
      <div className="provider-title">
        <div className="provider-icon">
          <img className="logo-mini" src={sparkMark} alt="Spark Code" />
        </div>
        <div>
          <h3>{isPersonal ? 'Personal API Key' : 'Shared AI'}</h3>
          <p>{isPersonal ? `${activeMeta.label} · encrypted with OS safeStorage` : 'Spark Code managed backend · separate from personal keys'}</p>
        </div>
        <span className={`connection ${connection}`}><i />{statusText}</span>
      </div>

      <div className="mode-switch-row" role="tablist" aria-label="AI connection mode">
        <button type="button" role="tab" aria-selected={isPersonal} className={`mode-switch-btn ${isPersonal ? 'active' : ''}`} onClick={() => switchPrimaryMode('personal')}>
          <KeyRound size={13} /> Personal API Key
        </button>
        <button type="button" role="tab" aria-selected={!isPersonal} className={`mode-switch-btn ${!isPersonal ? 'active' : ''}`} onClick={() => switchPrimaryMode('shared')}>
          <ShieldCheck size={13} /> Shared AI
        </button>
      </div>

      <div className="provider-form">
        {isPersonal ? (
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
                      {id === 'auto' ? `Auto · ${activeMeta.label}` : id.replace(/^(gemini|groq|openai|freellm|openrouter|custom):/, '')}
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
