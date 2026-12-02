import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import pg from 'pg';

const { Pool } = pg;
const scrypt = promisify(scryptCallback);
const tokenHash = value => createHash('sha256').update(value).digest('hex');
const positiveLimit = (value, fallback, max = 10_000_000) => Number.isSafeInteger(Number(value)) && Number(value) > 0 && Number(value) <= max ? Number(value) : fallback;

export function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = randomBytes(16).toString('hex');
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).then(key => resolve(`scrypt$32768$8$1$${salt}$${Buffer.from(key).toString('hex')}`), reject);
  });
}

async function verifyPassword(password, stored) {
  const [kind, n, r, p, salt, expected] = String(stored || '').split('$');
  if (kind !== 'scrypt' || !salt || !expected || expected.length !== 128) return false;
  try {
    const derived = Buffer.from(await scrypt(password, salt, 64, { N: Number(n), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 }));
    return timingSafeEqual(derived, Buffer.from(expected, 'hex'));
  } catch { return false; }
}

export class Store {
  constructor(env = process.env) {
    if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required for usage limits and AI access.');
    this.env = env;
    this.pool = new Pool({ connectionString: env.DATABASE_URL, ...(env.NODE_ENV === 'production' ? { ssl: { rejectUnauthorized: true } } : {}), max: positiveLimit(env.DB_POOL_MAX, 10, 100), connectionTimeoutMillis: 10_000, idleTimeoutMillis: 30_000 });
  }

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS spark_users (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE,
        password_hash text NOT NULL, role text NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
        enabled boolean NOT NULL DEFAULT true, daily_token_limit bigint NOT NULL, monthly_token_limit bigint NOT NULL,
        requests_per_minute integer NOT NULL DEFAULT 30,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS spark_sessions (
        token_hash char(64) PRIMARY KEY, user_id uuid NOT NULL REFERENCES spark_users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS spark_sessions_user_idx ON spark_sessions(user_id);
      CREATE TABLE IF NOT EXISTS spark_provider_settings (
        provider text PRIMARY KEY CHECK (provider IN ('gemini','nvidia','groq')),
        enabled boolean NOT NULL DEFAULT true, priority integer NOT NULL
      );
      CREATE TABLE IF NOT EXISTS spark_model_capabilities (
        provider text NOT NULL CHECK (provider IN ('gemini','nvidia','groq')), model text NOT NULL,
        capabilities jsonb NOT NULL, verified_by uuid NOT NULL REFERENCES spark_users(id),
        verified_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(provider,model)
      );
      CREATE TABLE IF NOT EXISTS spark_app_settings (
        id boolean PRIMARY KEY DEFAULT true CHECK (id), default_daily_token_limit bigint NOT NULL,
        default_monthly_token_limit bigint NOT NULL, max_request_tokens integer NOT NULL
      );
      CREATE TABLE IF NOT EXISTS spark_usage (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES spark_users(id) ON DELETE CASCADE,
        provider text NOT NULL, model text NOT NULL, status text NOT NULL CHECK (status IN ('pending','succeeded','failed')),
        input_tokens bigint NOT NULL DEFAULT 0, output_tokens bigint NOT NULL DEFAULT 0,
        error_code text, duration_ms integer, created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS spark_usage_user_date_idx ON spark_usage(user_id, created_at);
      CREATE INDEX IF NOT EXISTS spark_usage_provider_date_idx ON spark_usage(provider, created_at);
      CREATE TABLE IF NOT EXISTS spark_rate_windows (
        user_id uuid NOT NULL REFERENCES spark_users(id) ON DELETE CASCADE, window_start timestamptz NOT NULL,
        request_count integer NOT NULL, PRIMARY KEY(user_id,window_start)
      );
      CREATE TABLE IF NOT EXISTS spark_guest_usage (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), installation_hash char(64) NOT NULL, ip_hash char(64) NOT NULL,
        provider text NOT NULL, model text NOT NULL, status text NOT NULL CHECK (status IN ('pending','succeeded','failed')),
        input_tokens bigint NOT NULL DEFAULT 0, output_tokens bigint NOT NULL DEFAULT 0,
        error_code text, duration_ms integer, created_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS spark_guest_usage_install_date_idx ON spark_guest_usage(installation_hash,created_at);
      CREATE INDEX IF NOT EXISTS spark_guest_usage_ip_date_idx ON spark_guest_usage(ip_hash,created_at);
      CREATE TABLE IF NOT EXISTS spark_guest_rate_windows (
        installation_hash char(64) NOT NULL, window_start timestamptz NOT NULL, request_count integer NOT NULL,
        PRIMARY KEY(installation_hash,window_start)
      );
      ALTER TABLE spark_users ADD COLUMN IF NOT EXISTS requests_per_minute integer NOT NULL DEFAULT 30;
    `);
    const daily = positiveLimit(this.env.DEFAULT_DAILY_TOKEN_LIMIT, 25000);
    const monthly = positiveLimit(this.env.DEFAULT_MONTHLY_TOKEN_LIMIT, 500000);
    const maxTokens = positiveLimit(this.env.MAX_REQUEST_TOKENS, 8192, 32768);
    await this.pool.query('INSERT INTO spark_app_settings(id,default_daily_token_limit,default_monthly_token_limit,max_request_tokens) VALUES(true,$1,$2,$3) ON CONFLICT(id) DO NOTHING', [daily, monthly, maxTokens]);
    for (const [priority, provider] of ['gemini','nvidia','groq'].entries()) await this.pool.query('INSERT INTO spark_provider_settings(provider,priority) VALUES($1,$2) ON CONFLICT(provider) DO NOTHING', [provider, priority]);
    const adminEmail = String(this.env.BOOTSTRAP_ADMIN_EMAIL || '').trim().toLowerCase();
    const adminHash = String(this.env.BOOTSTRAP_ADMIN_PASSWORD_HASH || '');
    if (adminEmail && adminHash) {
      await this.pool.query('INSERT INTO spark_users(email,password_hash,role,daily_token_limit,monthly_token_limit) VALUES($1,$2,\'admin\',$3,$4) ON CONFLICT(email) DO NOTHING', [adminEmail, adminHash, daily, monthly]);
    }
  }

  async authenticate(email, password) {
    const result = await this.pool.query('SELECT id,email,password_hash,role,enabled,daily_token_limit,monthly_token_limit,requests_per_minute FROM spark_users WHERE email=$1', [String(email || '').trim().toLowerCase()]);
    const user = result.rows[0];
    if (!user || !user.enabled || !(await verifyPassword(String(password || ''), user.password_hash))) return null;
    const token = randomBytes(32).toString('base64url');
    await this.pool.query('INSERT INTO spark_sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'14 days\')', [tokenHash(token), user.id]);
    return { token, user: publicUser(user) };
  }

  async userForToken(token) {
    if (!token || token.length > 4096) return null;
    const result = await this.pool.query('SELECT u.id,u.email,u.role,u.enabled,u.daily_token_limit,u.monthly_token_limit,u.requests_per_minute FROM spark_sessions s JOIN spark_users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()', [tokenHash(token)]);
    return result.rows[0]?.enabled ? publicUser(result.rows[0]) : null;
  }

  async revoke(token) { if (token) await this.pool.query('DELETE FROM spark_sessions WHERE token_hash=$1', [tokenHash(token)]); }
  async consumeUserRate(user) {
    const result = await this.pool.query(`INSERT INTO spark_rate_windows(user_id,window_start,request_count) VALUES($1,date_trunc('minute',now()),1)
      ON CONFLICT(user_id,window_start) DO UPDATE SET request_count=spark_rate_windows.request_count+1 RETURNING request_count`, [user.id]);
    return Number(result.rows[0].request_count) <= Number(user.requests_per_minute || 30);
  }

  async consumeGuestRate(installationHash, limit) {
    const result = await this.pool.query(`INSERT INTO spark_guest_rate_windows(installation_hash,window_start,request_count) VALUES($1,date_trunc('minute',now()),1)
      ON CONFLICT(installation_hash,window_start) DO UPDATE SET request_count=spark_guest_rate_windows.request_count+1 RETURNING request_count`, [installationHash]);
    return Number(result.rows[0].request_count) <= limit;
  }

  async reserveGuestUsage(installationHash, ipHash, provider, model, estimatedInput, maxOutput) {
    const dailyLimit = positiveLimit(this.env.GUEST_DAILY_TOKEN_LIMIT, 25000);
    const monthlyLimit = positiveLimit(this.env.GUEST_MONTHLY_TOKEN_LIMIT, 500000);
    const ipDailyLimit = positiveLimit(this.env.IP_DAILY_TOKEN_LIMIT, 100000);
    const ipMonthlyLimit = positiveLimit(this.env.IP_MONTHLY_TOKEN_LIMIT, 2000000);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${installationHash}:${ipHash}`]);
      await client.query("UPDATE spark_guest_usage SET status='failed',error_code='interrupted_request',output_tokens=0,completed_at=now() WHERE status='pending' AND created_at<now()-interval '10 minutes'");
      const settings = (await client.query('SELECT max_request_tokens FROM spark_app_settings WHERE id=true')).rows[0];
      const outputReservation = Math.min(Math.max(1, maxOutput || settings.max_request_tokens), Number(settings.max_request_tokens));
      const dayInstallation = Number((await client.query("SELECT COALESCE(SUM(input_tokens+output_tokens),0) AS used FROM spark_guest_usage WHERE installation_hash=$1 AND created_at>=date_trunc('day',now()) AND status IN ('pending','succeeded')", [installationHash])).rows[0].used);
      const monthInstallation = Number((await client.query("SELECT COALESCE(SUM(input_tokens+output_tokens),0) AS used FROM spark_guest_usage WHERE installation_hash=$1 AND created_at>=date_trunc('month',now()) AND status IN ('pending','succeeded')", [installationHash])).rows[0].used);
      const dayIp = Number((await client.query("SELECT COALESCE(SUM(input_tokens+output_tokens),0) AS used FROM spark_guest_usage WHERE ip_hash=$1 AND created_at>=date_trunc('day',now()) AND status IN ('pending','succeeded')", [ipHash])).rows[0].used);
      const monthIp = Number((await client.query("SELECT COALESCE(SUM(input_tokens+output_tokens),0) AS used FROM spark_guest_usage WHERE ip_hash=$1 AND created_at>=date_trunc('month',now()) AND status IN ('pending','succeeded')", [ipHash])).rows[0].used);
      if (dayInstallation + estimatedInput + outputReservation > dailyLimit || dayIp + estimatedInput + outputReservation > ipDailyLimit) throw Object.assign(new Error('Daily shared AI usage limit reached. Try again tomorrow.'), { status: 429, code: 'daily_limit' });
      if (monthInstallation + estimatedInput + outputReservation > monthlyLimit || monthIp + estimatedInput + outputReservation > ipMonthlyLimit) throw Object.assign(new Error('Monthly shared AI usage limit reached.'), { status: 429, code: 'monthly_limit' });
      const id = (await client.query('INSERT INTO spark_guest_usage(installation_hash,ip_hash,provider,model,status,input_tokens,output_tokens) VALUES($1,$2,$3,$4,\'pending\',$5,$6) RETURNING id', [installationHash, ipHash, provider, model, estimatedInput, outputReservation])).rows[0].id;
      await client.query('COMMIT');
      return { id, maxOutput: outputReservation };
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }

  async finishGuestUsage(id, { status, inputTokens = 0, outputTokens = 0, errorCode = null, durationMs = 0, provider = null, model = null }) {
    await this.pool.query('UPDATE spark_guest_usage SET status=$2,input_tokens=$3,output_tokens=$4,error_code=$5,duration_ms=$6,provider=COALESCE($7,provider),model=COALESCE($8,model),completed_at=now() WHERE id=$1', [id, status, inputTokens, outputTokens, errorCode, durationMs, provider, model]);
  }
  async settings() {
    const [providers, app] = await Promise.all([this.pool.query('SELECT provider,enabled,priority FROM spark_provider_settings ORDER BY priority'), this.pool.query('SELECT default_daily_token_limit,default_monthly_token_limit,max_request_tokens FROM spark_app_settings WHERE id=true')]);
    return { providers: providers.rows, ...(app.rows[0] || {}) };
  }

  async modelCapabilities() {
    const result = await this.pool.query('SELECT provider,model,capabilities,verified_at FROM spark_model_capabilities');
    return result.rows;
  }

  async setModelCapabilities(admin, provider, model, capabilities) {
    if (!['gemini','nvidia','groq'].includes(provider) || typeof model !== 'string' || !model || model.length > 300) throw new Error('Provider model is invalid.');
    if (!capabilities || !['text','vision','tools','streaming'].every(key => typeof capabilities[key] === 'boolean')) throw new Error('Set each model capability explicitly to true or false.');
    const safe = Object.fromEntries(['text','vision','tools','streaming'].map(key => [key, capabilities[key]]));
    const result = await this.pool.query('INSERT INTO spark_model_capabilities(provider,model,capabilities,verified_by) VALUES($1,$2,$3,$4) ON CONFLICT(provider,model) DO UPDATE SET capabilities=EXCLUDED.capabilities,verified_by=EXCLUDED.verified_by,verified_at=now() RETURNING provider,model,capabilities,verified_at', [provider, model, JSON.stringify(safe), admin.id]);
    return result.rows[0];
  }

  async createUser({ email, password, dailyTokenLimit, monthlyTokenLimit, requestsPerMinute }) {
    const normalized = String(email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized) || normalized.length > 254) throw new Error('Enter a valid email address.');
    if (typeof password !== 'string' || password.length < 12 || password.length > 1024) throw new Error('Password must be 12–1024 characters.');
    const hash = await hashPassword(password);
    const settings = await this.settings();
    const requests = positiveLimit(requestsPerMinute, positiveLimit(this.env.DEFAULT_USER_REQUESTS_PER_MINUTE, 30, 600), 600);
    const result = await this.pool.query('INSERT INTO spark_users(email,password_hash,daily_token_limit,monthly_token_limit,requests_per_minute) VALUES($1,$2,$3,$4,$5) RETURNING id,email,role,enabled,daily_token_limit,monthly_token_limit,requests_per_minute,created_at', [normalized, hash, positiveLimit(dailyTokenLimit, Number(settings.default_daily_token_limit)), positiveLimit(monthlyTokenLimit, Number(settings.default_monthly_token_limit)), requests]);
    return publicUser(result.rows[0]);
  }

  async updateSettings(input) {
    if (!Array.isArray(input?.providers) || input.providers.length !== 3) throw new Error('Provide all three provider settings.');
    const ids = new Set();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of input.providers) {
        if (!['gemini','nvidia','groq'].includes(item.provider) || ids.has(item.provider) || typeof item.enabled !== 'boolean' || !Number.isInteger(item.priority) || item.priority < 0 || item.priority > 2) throw new Error('Provider configuration is invalid.');
        ids.add(item.provider);
        await client.query('UPDATE spark_provider_settings SET enabled=$2,priority=$3 WHERE provider=$1', [item.provider, item.enabled, item.priority]);
      }
      if (new Set(input.providers.map(x => x.priority)).size !== 3) throw new Error('Provider priorities must be unique.');
      const daily = positiveLimit(input.defaultDailyTokenLimit, 25000);
      const monthly = positiveLimit(input.defaultMonthlyTokenLimit, 500000);
      const maxTokens = positiveLimit(input.maxRequestTokens, 8192, 32768);
      await client.query('UPDATE spark_app_settings SET default_daily_token_limit=$1,default_monthly_token_limit=$2,max_request_tokens=$3 WHERE id=true', [daily, monthly, maxTokens]);
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    return this.settings();
  }

  async setUserLimits(id, input) {
    const result = await this.pool.query('UPDATE spark_users SET daily_token_limit=$2,monthly_token_limit=$3,requests_per_minute=$4,enabled=COALESCE($5,enabled) WHERE id=$1 RETURNING id,email,role,enabled,daily_token_limit,monthly_token_limit,requests_per_minute', [id, positiveLimit(input.dailyTokenLimit, 0), positiveLimit(input.monthlyTokenLimit, 0), positiveLimit(input.requestsPerMinute, 30, 600), typeof input.enabled === 'boolean' ? input.enabled : null]);
    if (!result.rows[0]) throw new Error('User not found.');
    return publicUser(result.rows[0]);
  }

  async users() {
    const result = await this.pool.query('SELECT id,email,role,enabled,daily_token_limit,monthly_token_limit,requests_per_minute,created_at FROM spark_users ORDER BY created_at DESC LIMIT 1000');
    return result.rows.map(publicUser);
  }

  async reserveUsage(user, provider, model, estimatedInput, maxOutput) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("UPDATE spark_usage SET status='failed',error_code='interrupted_request',output_tokens=0,completed_at=now() WHERE status='pending' AND created_at<now()-interval '10 minutes'");
      const row = (await client.query('SELECT daily_token_limit,monthly_token_limit FROM spark_users WHERE id=$1 FOR UPDATE', [user.id])).rows[0];
      const settings = (await client.query('SELECT max_request_tokens FROM spark_app_settings WHERE id=true')).rows[0];
      const day = (await client.query('SELECT COALESCE(SUM(input_tokens+output_tokens),0) AS used FROM spark_usage WHERE user_id=$1 AND created_at>=date_trunc(\'day\',now()) AND status IN (\'pending\',\'succeeded\')', [user.id])).rows[0].used;
      const month = (await client.query('SELECT COALESCE(SUM(input_tokens+output_tokens),0) AS used FROM spark_usage WHERE user_id=$1 AND created_at>=date_trunc(\'month\',now()) AND status IN (\'pending\',\'succeeded\')', [user.id])).rows[0].used;
      const outputReservation = Math.min(Math.max(1, maxOutput || settings.max_request_tokens), Number(settings.max_request_tokens));
      if (Number(day) + estimatedInput + outputReservation > Number(row.daily_token_limit)) throw Object.assign(new Error('Daily usage limit reached.'), { status: 429, code: 'daily_limit' });
      if (Number(month) + estimatedInput + outputReservation > Number(row.monthly_token_limit)) throw Object.assign(new Error('Monthly usage limit reached.'), { status: 429, code: 'monthly_limit' });
      const id = (await client.query('INSERT INTO spark_usage(user_id,provider,model,status,input_tokens,output_tokens) VALUES($1,$2,$3,\'pending\',$4,$5) RETURNING id', [user.id, provider, model, estimatedInput, outputReservation])).rows[0].id;
      await client.query('COMMIT');
      return { id, maxOutput: outputReservation };
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
  }

  async finishUsage(id, { status, inputTokens = 0, outputTokens = 0, errorCode = null, durationMs = 0, provider = null, model = null }) {
    await this.pool.query('UPDATE spark_usage SET status=$2,input_tokens=$3,output_tokens=$4,error_code=$5,duration_ms=$6,provider=COALESCE($7,provider),model=COALESCE($8,model),completed_at=now() WHERE id=$1', [id, status, inputTokens, outputTokens, errorCode, durationMs, provider, model]);
  }

  async usageStats() {
    const result = await this.pool.query(`SELECT provider,status,day,COUNT(*)::int AS requests,COALESCE(SUM(input_tokens),0)::bigint AS input_tokens,COALESCE(SUM(output_tokens),0)::bigint AS output_tokens FROM (
      SELECT provider,status,date_trunc('day',created_at) AS day,input_tokens,output_tokens FROM spark_usage WHERE created_at>=now()-interval '30 days'
      UNION ALL SELECT provider,status,date_trunc('day',created_at) AS day,input_tokens,output_tokens FROM spark_guest_usage WHERE created_at>=now()-interval '30 days'
    ) usage GROUP BY provider,status,day ORDER BY day DESC,provider`);
    return result.rows;
  }

  async close() { await this.pool.end(); }
}

function publicUser(user) {
  return { id: user.id, email: user.email, role: user.role, enabled: user.enabled, dailyTokenLimit: Number(user.daily_token_limit), monthlyTokenLimit: Number(user.monthly_token_limit), requestsPerMinute: Number(user.requests_per_minute || 30) };
}
