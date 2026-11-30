import mysql from 'mysql2/promise';
import {FLEET_EVIDENCE_SQL} from './fleet-evidence.js';
import {createTicketStore,createTestTicketQuery} from './ticket-workflow.js';
import {SOFTWARE_INVENTORY_SQL} from './software-inventory.js';
import {LICENSE_EVIDENCE_SQL} from './license-evidence.js';
import Redis from 'ioredis';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { extractMeasurements, deviceMetricView } from './device-metrics.js';
import bcrypt from 'bcrypt';
import { fileURLToPath } from 'url';
import { getAgentVersion } from './agent-artifacts.js';
import { classifyDeviceCredentialRecovery, isCredentialDeviceId, credentialDbCount } from './enrollment-security.js';
import { appUsageCredentialCacheKey } from './telemetry-security.js';
import { withSchemaMigrationLock } from './schema-migration-lock.js';
import { planMigrationHistory } from './schema-migration-integrity.js';
import { verifyBoundRuntimeHistory,probeBoundRuntimeIdentity } from './bound-runtime-schema.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import {createTaskTracker} from './runtime-shutdown.js';
import {createCacheLifecycle} from './cache-runtime-lifecycle.js';
import {guardTransactionConnection} from './transaction-connection-custody.js';
import {withDeviceAdvisoryLocks,observeMysqlPool} from './database-pool-custody.js';
import {outboxLeaseParameters,confirmedLeaseRenewal,requireLegacyTelemetryTestProfile,requireConfirmedTelemetryInsert} from './durable-delivery-boundary.js';
import {recoverCommittedTelemetryReceipt} from './telemetry-commit-recovery.js';
const databaseTasks=createTaskTracker();
let databaseStopping=false;
let pool = null;
let isConnected = false;
const cacheLifecycle=createCacheLifecycle();

// ---------------- REDIS CACHE INITIALIZATION ----------------
export function initRedisClient() {
  if(databaseStopping||cacheLifecycle.current)return;
  const redisUrl=process.env.REDIS_URL||'redis://127.0.0.1:6379';
  let client;
  try{
    client=new Redis(redisUrl,{
      maxRetriesPerRequest:1,connectTimeout:2000,
      enableOfflineQueue:false,autoResendUnfulfilledCommands:false,
      retryStrategy:times=>times<=3?1000:null,lazyConnect:true
    });
    cacheLifecycle.install(client);
    client.on('ready',()=>cacheLifecycle.markReady(client));
    for(const event of ['error','close','end','reconnecting']){
      client.on(event,()=>cacheLifecycle.markUnavailable(client));
    }
    void client.connect().catch(()=>cacheLifecycle.markUnavailable(client));
  }catch{
    if(client)cacheLifecycle.markUnavailable(client);
  }
}
export function cacheGet(key){
  return cacheLifecycle.run(null,async client=>{
    const value=await client.get(key);return value?JSON.parse(value):null;
  });
}
export function cacheSet(key,value,ttlSec=30){
  return cacheLifecycle.run(false,async client=>
    (await client.set(key,JSON.stringify(value),'EX',ttlSec))==='OK');
}
export function cacheDel(key){
  return cacheLifecycle.run(false,async client=>{await client.del(key);return true});
}
export function cacheDelPattern(pattern){
  return cacheLifecycle.run(false,async(client,valid)=>{
    const keys=await client.keys(pattern);
    if(!valid())return false;
    if(keys.length)await client.del(...keys);
    return true;
  });
}

// All real deployments must use persistent MySQL. Only an explicitly
// isolated automated test profile may use the demo/memory SQL emulator.
// Unset/development/staging NODE_ENV is never proof of a safe test harness.
// ---------------- MYSQL INITIALIZATION & RESILIENCE ----------------
let isConnecting = false;
let activeIdentitySessions=0;
let dbHealthCheckTimer = null;

export function attemptConnection(){
  if(databaseStopping)return Promise.resolve(false);
  return databaseTasks.track(connectDatabase());
}
async function connectDatabase() {
  if (isConnecting||activeIdentitySessions>0) return false;
  // Read/validate configuration BEFORE setting isConnecting. A validation
  // failure must not poison all future health-check/reconnect attempts.
  if (process.env.NODE_ENV !== 'test') {
    for (const name of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
      if (!process.env[name] || !process.env[name].trim()) {
        throw new Error(`${name} must be explicitly configured in production`);
      }
    }
  }

  const host = process.env.DB_HOST || '127.0.0.1';
  const user = process.env.DB_USER || 'itk_user';
  const password = process.env.DB_PASSWORD || 'itk_password_2026';
  const database = process.env.DB_NAME || 'it_toolkit';
  const port = parseInt(process.env.DB_PORT || '3306', 10);
  const poolSize = parseInt(process.env.DB_POOL_SIZE || '20', 10);
  // Device identity advisory locks pin one connection temporarily; require
  // at least one additional connection for the protected DB operations.
  if (process.env.NODE_ENV !== 'test') {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('DB_PORT must be a valid TCP port in production');
    }
    if (!Number.isInteger(poolSize) || poolSize < 2 || poolSize > 500) {
      throw new Error('DB_POOL_SIZE must be between 2 and 500 in production for device identity locking');
    }
  }
  isConnecting = true;
  isConnected=false;
  let newPool=null;
  try {
    const oldPool=pool;
    if(oldPool){
      // Fail closed on an unconfirmed retirement; never install a new pool
      // on top of an old pool whose close failed.
      await oldPool.end();
      if(pool!==oldPool)throw Error('DATABASE_POOL_CHANGED');
      pool=null;
    }
    if(databaseStopping)return false;
    newPool = mysql.createPool({
      host,
      port,
      user,
      password,
      database,
      // DATETIME values are UTC; never reinterpret them in the host timezone.
      timezone: 'Z',
      waitForConnections: true,
      connectionLimit: poolSize,
      queueLimit: 0,
      multipleStatements: true,
      connectTimeout: 8000
    });

    // Own the candidate pool immediately so a failed first query is closed.
    pool = newPool;
    isConnected = false;

    // Handle unexpected pool errors to log and attempt reconnection instead of crashing
    let candidateFailed=false;
    newPool.on('error', (err) => {
      if(pool!==newPool)return;
      candidateFailed=true;
      console.error('⚠️ MySQL pool runtime error:', err.code || 'DATABASE_UNAVAILABLE');
      isConnected = false;
      if(!isConnecting&&!databaseStopping)attemptConnection().catch(e => console.error('Reconnection after pool error failed:', e.code || 'DATABASE_UNAVAILABLE'));
    });

    try {
      await newPool.query('SELECT 1 + 1 AS solution');
    } catch (conErr) {
      if (process.env.NODE_ENV === 'test' && (conErr.code === 'ECONNREFUSED' || conErr.message?.includes('ECONNREFUSED')) && (host === '127.0.0.1' || host === 'localhost')) {
        try {
          const { execSync } = await import('node:child_process');
          execSync('/etc/init.d/mariadb start', { stdio: 'ignore' });
          await new Promise(r => setTimeout(r, 1200));
          await newPool.query('SELECT 1 + 1 AS solution');
        } catch {
          throw conErr;
        }
      } else {
        throw conErr;
      }
    }

    // Keep the service unavailable until the locked migration history and
    // all pending migrations are verified. A TCP connection alone is not ready.
    await runDatabaseMigrationsOnPool(newPool);
    if(pool!==newPool||candidateFailed||databaseStopping)throw Error('DATABASE_CANDIDATE_UNCONFIRMED');
    isConnected = true;
    console.log(`✅ Connected successfully to MySQL Database (${host}:${port}/${database}) [Pool size: ${poolSize}]!`);
    return true;
  } catch (err) {
    if(newPool&&pool===newPool){
      isConnected=false;
      try{await newPool.end();if(pool===newPool)pool=null}
      catch{console.error('DATABASE_POOL_RETIREMENT_UNCONFIRMED')}
    }
    throw err;
  }finally{isConnecting=false}
}

export function startDbHealthCheck(intervalMs = 30000) {
  if(databaseStopping)return null;
  if (dbHealthCheckTimer) return dbHealthCheckTimer;
  let tickActive=false;
  const tick=async()=>{
    if(databaseStopping)return;
    if (!isConnected) {
      console.log('🔄 Periodic DB health-check: retrying MySQL connection...');
      try {
        if(await attemptConnection())console.log('✅ DB recovered! Connected to MySQL Database.');
      } catch (err) {
        // Still down; will retry on next interval
      }
    } else if (pool) {
      await probeDbReadiness();
    }
  };
  dbHealthCheckTimer=setInterval(()=>{
    if(databaseStopping||tickActive)return;
    tickActive=true;
    databaseTasks.track(tick()).catch(()=>console.error('DATABASE_HEALTH_CHECK_FAILED')).finally(()=>{tickActive=false});
  },intervalMs);
  if (dbHealthCheckTimer.unref) dbHealthCheckTimer.unref();
  return dbHealthCheckTimer;
}

export function stopDbHealthCheck() {
  if (dbHealthCheckTimer) {
    clearInterval(dbHealthCheckTimer);
    dbHealthCheckTimer = null;
  }
}

export async function initDbPool(options = {}) {
  if(databaseStopping)return false;
  // Initialize Redis in background
  initRedisClient();

  // Start background worker for batched telemetry flush
  startTelemetryFlushWorker();

  // Always start periodic 30s health-check so disconnected DBs get picked up automatically
  startDbHealthCheck(options.healthCheckIntervalMs || 30000);

  if (isConnected && pool) {
    return true;
  }

  const defaultDelays = process.env.DB_RETRY_DELAYS
    ? process.env.DB_RETRY_DELAYS.split(',').map(s => parseInt(s.trim(), 10)).filter(n => !isNaN(n))
    : (process.env.NODE_ENV === 'test' ? [50, 100, 150, 200, 250] : [2000, 4000, 8000, 16000, 32000]);

  const delays = options.retryDelays || defaultDelays;
  const attempts = options.maxAttempts || (delays.length + 1);

  for (let attempt = 1; attempt <= attempts; attempt++) {
    if(databaseStopping)return false;
    try {
      console.log(`[DB Boot] Connection attempt ${attempt}/${attempts}...`);
      if (await attemptConnection()) return true;
      throw new Error('DB_SCHEMA_INITIALIZATION_IN_PROGRESS');
    } catch (err) {
      console.log(`[DB Boot] MySQL connection attempt ${attempt}/${attempts} not ready: ${err.message}`);
      if (attempt < attempts) {
        const delay = delays[attempt - 1] || delays[delays.length - 1] || 2000;
        console.log(`[DB Boot] Retrying in ${delay}ms...`);
        await new Promise(res => setTimeout(res, delay));
      }
    }
  }

  console.log('[DB Boot] Initial DB connection attempts finished. Operating in resilient fallback mode; periodic background health-check active.');
  return false;
}

// ---------------- ENTERPRISE SCHEMA MIGRATION RUNNER ----------------
export async function runDatabaseMigrations() {
  if (!pool || !isConnected) {
    if (memAppliedMigrations.size === 0) {
      memAppliedMigrations.add('001');
      memAppliedMigrations.add('002');
      memAppliedMigrations.add('003');
      memAppliedMigrations.add('004');
      memAppliedMigrations.add('005');
      memAppliedMigrations.add('006');
      memAppliedMigrations.add('007');
      memAppliedMigrations.add('008');
      memAppliedMigrations.add('009');
      memAppliedMigrations.add('010');
      memAppliedMigrations.add('011');
      memAppliedMigrations.add('012');
      memAppliedMigrations.add('013');
      memAppliedMigrations.add('014');
      memAppliedMigrations.add('015');
      memAppliedMigrations.add('016');
      memAppliedMigrations.add('017');
      memAppliedMigrations.add('018');
      memAppliedMigrations.add('019');
      memAppliedMigrations.add('020');
    }
    return { applied: [], skipped: ['001_init_schema.sql', '002_partitioning.sql', '003_rbac_and_audit.sql', '004_workspace_memberships.sql', '005_remediation_tenant_logs.sql', '006_notification_outbox.sql', '007_scrub_legacy_github_pat.sql', '008_scrub_legacy_ticket_keys.sql', '009_notification_destination_binding.sql', '010_events_tenant_device_identity.sql', '011_security_posture_provenance.sql', '012_measured_device_telemetry.sql', '013_events_idempotency.sql', '014_telemetry_batches.sql', '015_batch_receipt_retention_index.sql', '016_app_usage_snapshot.sql', '017_device_recovery_reviews.sql', '018_troubleshooting_incidents.sql', '019_troubleshooting_diagnostic_plans.sql', '020_troubleshooting_employee_bindings.sql', '021_installation_database_identity.sql', '022_troubleshooting_incident_reviews.sql', '023_troubleshooting_diagnostic_consent.sql', '024_troubleshooting_hazard_assessments.sql', '025_ticket_description.sql', '026_ticket_notes.sql'], status: 'FALLBACK_MODE' };
  }

  return runDatabaseMigrationsOnPool(pool);
}

async function runDatabaseMigrationsOnPool(activePool) {
  return withSchemaMigrationLock(activePool, async connection => {
    // Bound deployments are provisioned by the exclusive signed initializer.
    // No CREATE/ALTER, seed replay or partition pruning before identity and
    // complete history verification. Explicit operator upgrades are required.
    if(process.env.AADITECH_BOUND_REPORTS==='enabled'){
      const migrationsDir=path.join(__dirname,'database','migrations');
      const files=fs.readdirSync(migrationsDir).filter(f=>f.endsWith('.sql')&&!f.startsWith('.')).sort().map(name=>({name,sql:fs.readFileSync(path.join(migrationsDir,name),'utf8')}));
      return verifyBoundRuntimeHistory(connection,files,process.env);
    }
    const result = { applied: [], skipped: [] };
    // 2. Ensure schema_migrations tracking table exists
    await connection.query(`
      CREATE TABLE IF NOT EXISTS \`schema_migrations\` (
        \`version\` VARCHAR(64) NOT NULL,
        \`name\` VARCHAR(255) NOT NULL,
        \`applied_at\` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
        \`execution_time_ms\` INT NOT NULL DEFAULT 0,
        \`checksum\` VARCHAR(64) NULL,
        PRIMARY KEY (\`version\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // 3. Fetch already applied versions
    const [appliedRows] = await connection.query("SELECT version, name, checksum FROM `schema_migrations`");

    // 4. Discover and order migration files
    const migrationsDir = path.join(__dirname, 'database', 'migrations');
    if (!fs.existsSync(migrationsDir)) {
      console.warn('⚠️ [Migrations] Directory not found:', migrationsDir);
      throw new Error('MIGRATION_DIRECTORY_MISSING');
    }

    const migrationFiles = fs.readdirSync(migrationsDir)
      .filter(f => f.endsWith('.sql') && !f.startsWith('.'))
      .sort();

    const history = planMigrationHistory(migrationFiles.map(name => ({
      name, sql: fs.readFileSync(path.join(migrationsDir, name), 'utf8')
    })), appliedRows);
    result.skipped.push(...history.applied.map(f => f.name));
    for (const prior of history.applied) memAppliedMigrations.add(prior.version);
    for (const { version, name: file, sql, checksum: hash } of history.pending) {
      console.log(`[Migrations] Applying migration: ${file}...`);

      const t0 = Date.now();
      await connection.query(sql);
      const elapsed = Date.now() - t0;

      await connection.query(
        "INSERT INTO `schema_migrations` (`version`, `name`, `execution_time_ms`, `checksum`, `applied_at`) VALUES (?, ?, ?, ?, NOW(3))",
        [version, file, elapsed, hash]
      );

      result.applied.push({ version, name: file, execution_time_ms: elapsed });
      memAppliedMigrations.add(version);
      console.log(`[Migrations] ✅ Applied ${file} in ${elapsed}ms (checksum: ${hash.slice(0, 8)})`);
    }

    // 5. Ensure device_uid column and indexes are present
    try {
      await connection.query("ALTER TABLE devices ADD COLUMN device_uid VARCHAR(128) NULL AFTER hostname");
    } catch (_) {}
    try {
      await connection.query("CREATE INDEX idx_devices_uid ON devices (device_uid)");
    } catch (_) {}
    try {
      await connection.query("CREATE INDEX idx_cmd_dev_status_disp ON command_queue (device_id, status, dispatched_at)");
    } catch (_) {}

    // 6. Pre-create upcoming monthly partitions and prune expired partitions
    await maintainTelemetryPartitions(30, connection);

    console.log(`[Migrations] Migration status: ${result.applied.length} applied, ${result.skipped.length} up to date.`);
    return result;
  });
}

// ---------------- TELEMETRY PARTITION MAINTENANCE ----------------
export async function maintainTelemetryPartitions(retentionDays = 30, migrationConnection = null) {
  if (!migrationConnection && (!isMysqlConnected() || !pool)) {
    return { created: [], dropped: [] };
  }
  const results = { created: [], dropped: [] };
  const connection = migrationConnection || pool;

  try {
    // 1. Fetch current partitions
    const [partitions] = await connection.query(`
      SELECT PARTITION_NAME, PARTITION_DESCRIPTION 
      FROM INFORMATION_SCHEMA.PARTITIONS 
      WHERE TABLE_SCHEMA = DATABASE() 
        AND TABLE_NAME = 'telemetry_history' 
        AND PARTITION_NAME IS NOT NULL
    `);

    const existingNames = new Set((partitions || []).map(p => p.PARTITION_NAME));
    const hasFuture = existingNames.has('p_future');

    // 2. Pre-create forward partitions for next 2 months ahead
    const now = new Date();
    for (let offset = 0; offset <= 2; offset++) {
      const targetDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
      const year = targetDate.getUTCFullYear();
      const month = String(targetDate.getUTCMonth() + 1).padStart(2, '0');
      const partName = `p_${year}_${month}`;

      if (!existingNames.has(partName)) {
        // Upper bound for this month is first day of next month
        const nextDate = new Date(Date.UTC(year, targetDate.getUTCMonth() + 1, 1));
        const nYear = nextDate.getUTCFullYear();
        const nMonth = String(nextDate.getUTCMonth() + 1).padStart(2, '0');
        const upperBoundStr = `${nYear}-${nMonth}-01`;

        try {
          if (hasFuture) {
            await connection.query(`
              ALTER TABLE telemetry_history REORGANIZE PARTITION p_future INTO (
                PARTITION ${partName} VALUES LESS THAN (TO_DAYS('${upperBoundStr}')),
                PARTITION p_future VALUES LESS THAN MAXVALUE
              )
            `);
          } else {
            await connection.query(`
              ALTER TABLE telemetry_history ADD PARTITION (
                PARTITION ${partName} VALUES LESS THAN (TO_DAYS('${upperBoundStr}'))
              )
            `);
          }
          results.created.push(partName);
          existingNames.add(partName);
          console.log(`[Partition Maintenance] ✅ Added forward partition ${partName} (< ${upperBoundStr})`);
        } catch (addErr) {
          if (!addErr.message?.includes('Duplicate partition') && !addErr.message?.includes('already exists')) {
            console.warn(`[Partition Maintenance] Notice creating ${partName}:`, addErr.message);
          }
        }
      }
    }

    // 3. Drop partitions older than the retention window
    const cutoffDate = new Date(Date.now() - (retentionDays * 86400000));
    const cutoffToDays = Math.floor(cutoffDate.getTime() / 86400000) + 719528;

    for (const p of (partitions || [])) {
      if (p.PARTITION_NAME === 'p_future' || p.PARTITION_NAME === 'p_historical') continue;
      const partVal = parseInt(p.PARTITION_DESCRIPTION, 10);
      if (!isNaN(partVal) && partVal < cutoffToDays) {
        try {
          await connection.query(`ALTER TABLE telemetry_history DROP PARTITION ${p.PARTITION_NAME}`);
          results.dropped.push(p.PARTITION_NAME);
          console.log(`[Partition Maintenance] 🗑️ Dropped expired partition ${p.PARTITION_NAME}`);
        } catch (dropErr) {
          console.warn(`[Partition Maintenance] Could not drop partition ${p.PARTITION_NAME}:`, dropErr.message);
        }
      }
    }
  } catch (err) {
    console.warn('[Partition Maintenance] Partition maintenance notice:', err.message);
  }

  return results;
}

export function isMysqlConnected() {
  return isConnected && pool !== null;
}

// A readiness request must probe real MySQL, not a potentially stale 30s
// background health flag. Fail closed immediately after a network partition.
// The periodic worker owns reconnect attempts; never query demo state here.
export async function probeDbReadiness() {
  if(databaseStopping)return false;
  return observeMysqlPool(pool,{
    isCurrent:candidate=>pool===candidate,
    isReady:()=>isMysqlConnected()&&!databaseStopping,
    probe:async candidate=>{
      if(process.env.AADITECH_BOUND_REPORTS==='enabled')return probeBoundRuntimeIdentity(candidate,process.env);
      await candidate.query('SELECT 1');return true;
    },
    onFailure:()=>{isConnected=false;console.warn('[DB Readiness] MySQL probe failed')}
  });
}

export function getPool() {
  return pool;
}

export function setConnectionStateForTesting(connected, testPool = null) {
  isConnected = !!connected;
  if (testPool !== undefined) {
    pool = testPool;
  }
}

// In-memory fallback datastore for resilient offline/container operation
const memTenants = [
  { id: '00000000-0000-0000-0000-000000000001', name: 'Aaditech Enterprise Corp', slug: 'aaditech-corp', plan: 'enterprise', status: 'active', created_at: new Date() }
];

const memCompanies = [
  { id: 1, tenant_id: '00000000-0000-0000-0000-000000000001', name: 'Aaditech Enterprise', users_count: 3, agents_count: 3, created_at: new Date() }
];

const memUsers = [
  { id: 1, tenant_id: '00000000-0000-0000-0000-000000000001', company_id: 1, username: 'admin', email: 'admin@aaditech.com', password_hash: '$2b$10$TdjPGYqvBhQ/znxrISK4leR0Q7x4QAQW2ZGzOCAx.YK35eHrbROmW', role: 'SUPER_ADMIN', active: 1, status: 'ACTIVE' },
  { id: 2, tenant_id: '00000000-0000-0000-0000-000000000001', company_id: 1, username: 'ops_lead', email: 'ops@aaditech.com', password_hash: '$2b$10$tL4nJuWXUzt/0GCKKGBdYONSEz3DaUwJY/CjeNyFSymTjnLsG3tTu', role: 'OPERATOR', active: 1, status: 'ACTIVE' },
  { id: 3, tenant_id: '00000000-0000-0000-0000-000000000001', company_id: 1, username: 'sec_monitor', email: 'monitor@aaditech.com', password_hash: '$2b$10$NsbjYaSfny5cA4RBHXyw5OtEBfolN57DqRLAzNv2rpA22laPAd1Fe', role: 'MONITORING', active: 1, status: 'ACTIVE' }
];

const memDevices = [
  { id: '1', tenant_id: '00000000-0000-0000-0000-000000000001', company_id: 1, hostname: 'DESKTOP-CORP-01', device_uid: 'dev-uid-desktop-corp-01', os_version: 'Windows 11 Pro', arch: 'x64', ip_address: '192.168.1.101', status: 'online', cpu_usage: '12.5%', memory_usage: '45.2%', disk_free: '120.4 GB', battery: '100% (AC)', bitlocker_status: 'ENCRYPTED', antivirus_name: 'Windows Defender', antivirus_status: 'ACTIVE', firewall_status: 'ACTIVE', last_seen_at: new Date() },
  { id: '2', tenant_id: '00000000-0000-0000-0000-000000000001', company_id: 1, hostname: 'SRV-FINANCE-02', device_uid: 'dev-uid-srv-finance-02', os_version: 'Windows Server 2022', arch: 'x64', ip_address: '192.168.1.20', status: 'online', cpu_usage: '28.0%', memory_usage: '62.1%', disk_free: '450.8 GB', battery: '100% (AC)', bitlocker_status: 'ENCRYPTED', antivirus_name: 'Windows Defender', antivirus_status: 'ACTIVE', firewall_status: 'ACTIVE', last_seen_at: new Date() },
  { id: '3', tenant_id: '00000000-0000-0000-0000-000000000001', company_id: 1, hostname: 'LAPTOP-EXEC-03', device_uid: 'dev-uid-laptop-exec-03', os_version: 'Windows 11 Pro', arch: 'x64', ip_address: '192.168.1.155', status: 'online', cpu_usage: '8.2%', memory_usage: '38.4%', disk_free: '85.0 GB', battery: '92%', bitlocker_status: 'ENCRYPTED', antivirus_name: 'Windows Defender', antivirus_status: 'ACTIVE', firewall_status: 'ACTIVE', last_seen_at: new Date() }
];

const memAlertRules = [
  { id: 'rule-1', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'High CPU Sustained (>85%)', description: 'Alert when CPU exceeds 85% sustained load', metric: 'cpu', condition_op: '>=', threshold: 85.0, duration_mins: 5, severity: 'critical', enabled: 1 },
  { id: 'rule-2', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'Low System Disk Space (<15 GB)', description: 'Alert when free space falls below 15 GB', metric: 'disk', condition_op: '<=', threshold: 15.0, duration_mins: 1, severity: 'warning', enabled: 1 },
  { id: 'rule-3', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'Agent Missed Heartbeat (>10 mins)', description: 'Alert when agent is offline', metric: 'heartbeat', condition_op: '>=', threshold: 10.0, duration_mins: 10, severity: 'critical', enabled: 1 },
  { id: 'rule-4', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'High RAM Memory Load (>90%)', description: 'Alert when RAM usage exceeds 90%', metric: 'ram', condition_op: '>=', threshold: 90.0, duration_mins: 15, severity: 'warning', enabled: 1 }
];

const memGroups = [
  { id: 'grp-1', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'Engineering Laptops', description: 'High performance developer devices', member_count: 8, policy_id: 'pol-1' },
  { id: 'grp-2', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'Finance & Operations', description: 'Secure workstation group for accounting', member_count: 5, policy_id: 'pol-2' },
  { id: 'grp-3', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'Executive Fleet', description: 'VIP devices with priority monitoring', member_count: 3, policy_id: 'pol-1' }
];

const memPolicies = [
  { id: 'pol-1', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'Standard Enterprise Telemetry', checkin_interval_sec: 30, auto_update: 1, maintenance_mode: 0, data_retention_days: 90 },
  { id: 'pol-2', tenant_id: '00000000-0000-0000-0000-000000000001', name: 'High-Security PCI Compliance Policy', checkin_interval_sec: 15, auto_update: 1, maintenance_mode: 0, data_retention_days: 365 }
];

const memRemediationPolicies = [
  { id: 'clean_temp', name: 'Auto Disk Space Remediation', description: 'Automatically cleans Windows Temp...', enabled: 1, trigger_condition: 'disk_free < 20GB', action_type: 'clean_temp_files', executions_count: 14 },
  { id: 'restart_spooler', name: 'Print Spooler Self-Healing', description: 'Restarts Print Spooler service...', enabled: 1, trigger_condition: 'spooler_status == stopped', action_type: 'restart_spooler', executions_count: 8 },
  { id: 'reset_network', name: 'Network Adapter & DNS Auto-Reset', description: 'Flushes DNS cache...', enabled: 1, trigger_condition: 'ping_gateway_failed', action_type: 'reset_network', executions_count: 5 },
  { id: 'clear_bits', name: 'BITS Queue Auto-Flush', description: 'Clears stuck BITS...', enabled: 0, trigger_condition: 'bits_stuck_jobs > 5', action_type: 'clear_bits', executions_count: 2 }
];

const memRemediationLogs = [];
const memCommands = [];
const memAlerts = [];
const memTelemetry = [];
const memProcesses = [];
const memEvents = [];
const memAuditLogs = [];
const memMsiPackages = [];
const memRevokedTokens = new Set();
const memBootstrapTokens = new Set();
const memAppliedMigrations = new Set();
const memTickets = [];
const memTicketNotes = [];
const memSettings = new Map();

let monotonicInsertId = Date.now() * 1000;

export async function executeQuery(sql, params = []) {
  if (isMysqlConnected()) {
    const observedPool=pool;
    try {
      const [results] = await observedPool.query(sql, params);
      return results;
    } catch (err) {
      if (process.env.NODE_ENV !== 'test') {
        console.error("MySQL query execution error in production:", err.message);
        if (err.fatal || ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'PROTOCOL_CONNECTION_LOST'].includes(err.code)) {
          if(pool===observedPool)isConnected = false;
        }
        throw err;
      }
      console.warn("MySQL query error, using in-memory engine:", err.message);
    }
  }

  // Production must never enter the demo/in-memory datastore, even when a
  // stale ALLOW_FALLBACK_DB setting is present on a deployed machine.
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Database connection unavailable in production environment: cannot execute query on memory fallback');
  }

  // Resilient fallback SQL emulator for essential query patterns and EXPLAIN plans
  const cleanSql = String(sql).trim();
  const upperSql = cleanSql.toUpperCase();

  if (upperSql.startsWith('EXPLAIN')) {
    return [{
      mocked: true,
      reason: "mysql offline",
      query: cleanSql,
      id: null,
      select_type: null,
      table: null,
      type: null,
      possible_keys: null,
      key: null,
      rows: null
    }];
  }

  if (upperSql.includes('FROM USERS')) {
    // Mirror parameterized tenant inventory reads in nonproduction fixtures.
    // A tenant WHERE clause is NOT a lookup by username or user ID.
    if (/WHERE\s+TENANT_ID\s*=\s*\?/.test(upperSql)) {
      return memUsers.filter(u => String(u.tenant_id) === String(params[0]));
    }
    if (params.length >= 1) {
      const p = String(params[0]).toLowerCase();
      const p1 = params.length > 1 ? String(params[1]).toLowerCase() : p;
      const u = memUsers.find(x => x.username.toLowerCase() === p || x.email.toLowerCase() === p || x.username.toLowerCase() === p1 || x.email.toLowerCase() === p1 || String(x.id) === p);
      return u ? [u] : [];
    }
    return [...memUsers];
  }

  if (upperSql.includes('FROM TENANTS')) {
    if (params.length > 0 && params[0]) {
      const found = memTenants.find(t => t.id === String(params[0]));
      return found ? [found] : [];
    }
    return [...memTenants];
  }

  if (upperSql.includes('FROM COMPANIES')) {
    if (/WHERE\s+TENANT_ID\s*=\s*\?/.test(upperSql)) {
      return memCompanies.filter(c => String(c.tenant_id) === String(params[0]));
    }
    return [...memCompanies];
  }

  if (upperSql.includes('FROM DEVICES')) {
    if (upperSql.includes('WHERE')) {
      if (upperSql.includes('WHERE ID') || upperSql.includes('DEVICE_ID')) {
        const idVal = String(params[0] || '').toLowerCase();
        const d = memDevices.find(x => String(x.id).toLowerCase() === idVal);
        return d ? [d] : [];
      }
      if (upperSql.includes('HOSTNAME')) {
        const h = String(params[0] || '').toLowerCase();
        const d = memDevices.find(x => x.hostname.toLowerCase() === h);
        return d ? [d] : [];
      }
      if (upperSql.includes('DEVICE_UID')) {
        const u = String(params[0] || '').toLowerCase();
        const d = memDevices.find(x => (x.device_uid || '').toLowerCase() === u);
        return d ? [d] : [];
      }
      if (upperSql.includes('DEVICE_TOKEN_HASH') || upperSql.includes('AUTH_TOKEN_HASH')) {
        const t = String(params[0] || '');
        const d = memDevices.find(x => (x.device_token_hash && x.device_token_hash === t) || (x.auth_token_hash && x.auth_token_hash === t));
        return d ? [d] : [];
      }
      if (upperSql.includes('STATUS')) {
        return memDevices.filter(x => (x.status || '').toLowerCase() === 'online');
      }
      return [];
    }
    return [...memDevices];
  }

  if (upperSql.includes('FROM AUDIT_LOGS')) {
    return [...memAuditLogs];
  }

  if (upperSql.includes('FROM ALERT_RULES')) {
    if (upperSql.includes('WHERE ID =') && params.length >= 1) {
      const r = memAlertRules.find(x => String(x.id) === String(params[0]));
      return r ? [r] : [];
    }
    if (upperSql.includes('WHERE NAME =') && params.length >= 1) {
      const r = memAlertRules.find(x => String(x.name) === String(params[0]));
      return r ? [r] : [];
    }
    return [...memAlertRules];
  }

  if (upperSql.includes('FROM ALERTS')) {
    if (upperSql.includes('WHERE ID =') && params.length >= 1) {
      const a = memAlerts.find(x => String(x.id) === String(params[0]));
      return a ? [a] : [];
    }
    return [...memAlerts];
  }

  if (upperSql.includes('FROM GROUPS')) {
    if (upperSql.includes('WHERE TENANT_ID = ?')) {
      return memGroups.filter(g => String(g.tenant_id) === String(params[0]));
    }
    if (upperSql.includes('WHERE ID = ?')) {
      return memGroups.filter(g => String(g.id) === String(params[0]));
    }
    return [...memGroups];
  }

  if (upperSql.includes('FROM POLICIES')) {
    if (upperSql.includes('WHERE TENANT_ID = ?')) {
      return memPolicies.filter(p => String(p.tenant_id) === String(params[0]));
    }
    if (upperSql.includes('WHERE ID = ?')) {
      return memPolicies.filter(p => String(p.id) === String(params[0]));
    }
    return [...memPolicies];
  }

  if (upperSql.includes('FROM REMEDIATION_POLICIES')) {
    if (params.length >= 1) {
      const p = String(params[0]);
      const r = memRemediationPolicies.find(x => x.action_type === p || x.id === p);
      return r ? [r] : [];
    }
    return [...memRemediationPolicies];
  }

  if (upperSql.includes('FROM REMEDIATION_LOGS')) {
    // Historical unowned logs are never visible to any customer workspace.
    if (upperSql.includes('WHERE TENANT_ID = ?')) {
      return memRemediationLogs.filter(x => String(x.tenant_id) === String(params[0]))
        .slice(0, Number(params[1]) || 100);
    }
    return [];
  }

  if (upperSql.includes('FROM SYSTEM_SETTINGS')) {
    const key = params[0];
    const val = memSettings.get(key);
    return val ? [{ setting_value: JSON.stringify(val) }] : [];
  }

  if (upperSql.includes('FROM REVOKED_TOKENS')) {
    const t = params[0];
    return memRevokedTokens.has(t) ? [{ token_or_jti: t }] : [];
  }

  if (upperSql.includes('SCHEMA_MIGRATIONS')) {
    if (upperSql.includes('SELECT')) {
      return Array.from(memAppliedMigrations).map(v => ({ version: v }));
    }
    if (upperSql.includes('INSERT')) {
      const v = String(params[0] || '');
      memAppliedMigrations.add(v);
      return { affectedRows: 1 };
    }
  }

  if (upperSql.includes('GET_LOCK')) {
    return [{ locked: 1 }];
  }

  if (upperSql.includes('RELEASE_LOCK')) {
    return [{ released: 1 }];
  }

  if (upperSql.includes('FROM TICKETS')) {
    if (upperSql.includes('WHERE TENANT_ID = ?')) {
      return memTickets.filter(x => String(x.tenant_id) === String(params[0]));
    }
    if (upperSql.includes('WHERE ID = ?') || upperSql.includes('ID = ?')) {
      const targetId = String(params[0]);
      const found = memTickets.find(x => String(x.id) === targetId);
      return found ? [found] : [];
    }
    return [...memTickets];
  }

  if (upperSql.includes('FROM USED_BOOTSTRAP_TOKENS')) {
    const hash = params[0];
    if (memBootstrapTokens.has(hash)) {
      return [{ id: 1, token_hash: hash }];
    }
    return [];
  }

  if (upperSql.includes('FROM MSI_PACKAGES')) {
    if (upperSql.includes('BOOTSTRAP_TOKEN_HASH') || upperSql.includes('BOOTSTRAP_TOKEN')) {
      const p = params[0];
      const p2 = params[1] || p;
      const found = memMsiPackages.find(x => x.bootstrap_token_hash === p || x.bootstrap_token === p || x.bootstrap_token_hash === p2 || x.bootstrap_token === p2);
      if (found) {
        if (upperSql.includes('USED = 1') && !found.used) return [];
        return [found];
      }
      return [];
    }
    if (upperSql.includes('WHERE ID = ?') || upperSql.includes('ID = ?') || upperSql.includes('WHERE ID =')) {
      const targetId = String(params[0]);
      const found = memMsiPackages.find(x => String(x.id) === targetId);
      return found ? [found] : [];
    }
    return [...memMsiPackages];
  }

  if (upperSql.includes('FROM COMMAND_QUEUE')) {
    if (upperSql.includes('WHERE')) {
      if (upperSql.includes('DEVICE_ID')) {
        const devId = String(params[0] || '').toLowerCase();
        let list = memCommands.filter(c => 
          (String(c.device_id).toLowerCase() === devId || (c.hostname && String(c.hostname).toLowerCase() === devId)) &&
          (!upperSql.includes("STATUS = 'PENDING'") || c.status.toUpperCase() === 'PENDING')
        );
        if (upperSql.includes('LIMIT')) {
          const lim = Number(params[1]) || 50;
          list = list.slice(0, lim);
        }
        return list;
      }
      if (upperSql.includes('ID = ?') || upperSql.includes('ID=')) {
        const cmdId = String(params[0] || '');
        const c = memCommands.find(x => String(x.id) === cmdId);
        return c ? [c] : [];
      }
    }
    return [...memCommands];
  }

  if (upperSql.includes('FROM DEVICE_PROCESSES')) {
    const devId = String(params[0] || '');
    return memProcesses.filter(p => p.device_id === devId);
  }

  if (upperSql.startsWith('DELETE FROM DEVICE_PROCESSES')) {
    const devId = String(params[0] || '');
    const beforeLen = memProcesses.length;
    for (let i = memProcesses.length - 1; i >= 0; i--) {
      if (memProcesses[i].device_id === devId) {
        memProcesses.splice(i, 1);
      }
    }
    return { affectedRows: beforeLen - memProcesses.length };
  }

  if (upperSql.includes('FROM TELEMETRY_HISTORY')) {
    if (upperSql.includes('WHERE')) {
      const devId = String(params[0] || '').toLowerCase();
      let list = memTelemetry.filter(t => String(t.device_id).toLowerCase() === devId);
      if (upperSql.includes('LIMIT')) {
        const lim = Number(params[1]) || 50;
        list = list.slice(-lim);
      }
      return list;
    }
    return [...memTelemetry];
  }

  if (upperSql.includes('INFORMATION_SCHEMA.PARTITIONS')) {
    return [];
  }

  if (upperSql.startsWith('ALTER TABLE')) {
    return { affectedRows: 0 };
  }

  if (upperSql.startsWith('DELETE FROM TELEMETRY_HISTORY')) {
    const days = Number(params[0]) || 30;
    const cutoff = Date.now() - (days * 86400000);
    const initLen = memTelemetry.length;
    for (let i = memTelemetry.length - 1; i >= 0; i--) {
      const t = new Date(memTelemetry[i].recorded_at || 0).getTime();
      if (t < cutoff) memTelemetry.splice(i, 1);
    }
    return { affectedRows: Math.max(0, initLen - memTelemetry.length) };
  }

  if (upperSql.startsWith('DELETE FROM AUDIT_LOGS')) {
    const days = Number(params[0]) || 730;
    const cutoff = Date.now() - (days * 86400000);
    const initLen = memAuditLogs.length;
    for (let i = memAuditLogs.length - 1; i >= 0; i--) {
      const t = new Date(memAuditLogs[i].created_at || 0).getTime();
      if (t < cutoff) memAuditLogs.splice(i, 1);
    }
    return { affectedRows: Math.max(0, initLen - memAuditLogs.length) };
  }

  if (upperSql.startsWith('DELETE FROM ALERTS')) {
    const days = Number(params[0]) || 90;
    const cutoff = Date.now() - (days * 86400000);
    const initLen = memAlerts.length;
    for (let i = memAlerts.length - 1; i >= 0; i--) {
      const a = memAlerts[i];
      if (a.status === 'resolved') {
        const t = new Date(a.resolved_at || a.created_at || 0).getTime();
        if (t < cutoff) memAlerts.splice(i, 1);
      }
    }
    return { affectedRows: Math.max(0, initLen - memAlerts.length) };
  }

  if (upperSql.startsWith('DELETE FROM COMMAND_QUEUE')) {
    const days = Number(params[0]) || 30;
    const cutoff = Date.now() - (days * 86400000);
    const initLen = memCommands.length;
    for (let i = memCommands.length - 1; i >= 0; i--) {
      const c = memCommands[i];
      const s = String(c.status || '').toUpperCase();
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED'].includes(s)) {
        const t = new Date(c.completed_at || c.dispatched_at || 0).getTime();
        if (t < cutoff) memCommands.splice(i, 1);
      }
    }
    return { affectedRows: Math.max(0, initLen - memCommands.length) };
  }

  // Match production's compare-and-swap semantics in offline tests. A
  // duplicated poll or result must never receive a fabricated success.
  if (/^UPDATE COMMAND_QUEUE\s+SET STATUS\b/.test(upperSql)) {
    if (upperSql.includes("WHERE ID = ? AND DEVICE_ID = ? AND STATUS = 'PENDING'")) {
      const command = memCommands.find(c => String(c.id) === String(params[0]) &&
        String(c.device_id) === String(params[1]) &&
        String(c.status).toUpperCase() === 'PENDING');
      if (!command) return { affectedRows: 0 };
      command.status = 'in_progress';
      command.picked_up_at = new Date();
      return { affectedRows: 1 };
    }
    if (upperSql.includes("WHERE ID = ? AND DEVICE_ID = ? AND STATUS = 'IN_PROGRESS'")) {
      const command = memCommands.find(c => String(c.id) === String(params[4]) &&
        String(c.device_id) === String(params[5]) &&
        String(c.status).toUpperCase() === 'IN_PROGRESS');
      if (!command) return { affectedRows: 0 };
      command.status = String(params[0]).toLowerCase();
      command.stdout = params[1];
      command.stderr = params[2];
      command.exit_code = params[3];
      command.completed_at = new Date();
      return { affectedRows: 1 };
    }
  }

  if (upperSql.startsWith('INSERT')) {
    return { insertId: ++monotonicInsertId, affectedRows: 1 };
  }

  // Offline fixtures must not fabricate acceptance of an invitation that
  // does not exist. Production always uses real MySQL atomic affectedRows.
  if (upperSql.startsWith('UPDATE USER_WORKSPACE_MEMBERSHIPS')) {
    return { affectedRows: 0 };
  }
  if (upperSql.startsWith('UPDATE') || upperSql.startsWith('DELETE')) {
    return { affectedRows: 1 };
  }

  return [];
}

// ---------------- TENANTS ----------------
export async function getTenants() {
  const rows = await executeQuery('SELECT * FROM tenants ORDER BY created_at ASC');
  return rows;
}

export async function getTenantById(id) {
  const rows = await executeQuery('SELECT * FROM tenants WHERE id = ? LIMIT 1', [id]);
  return rows[0] || null;
}

// ---------------- EXPLICIT WORKSPACE MEMBERSHIPS ----------------
// Workspace tenant identifiers are never accepted as authority by themselves.
// The current account must have a matching active, tenant-approved membership.
export async function getActiveWorkspaceMembership(userId, tenantId) {
  if (!userId || !tenantId) return null;
  const rows = await executeQuery(
    "SELECT m.user_id, m.tenant_id, m.role, m.status, " +
    "t.name AS tenant_name, t.slug AS tenant_slug " +
    "FROM user_workspace_memberships m INNER JOIN tenants t ON t.id = m.tenant_id " +
    "WHERE m.user_id = ? AND m.tenant_id = ? " +
    "AND UPPER(m.status) = 'ACTIVE' AND UPPER(t.status) = 'ACTIVE' LIMIT 1",
    [userId, tenantId]
  );
  return rows[0] || null;
}

export async function listUserWorkspaces(userId) {
  if (!userId) return [];
  const owner = await getUserById(userId);
  if (!owner || owner.active === false || String(owner.status || 'ACTIVE').toUpperCase() !== 'ACTIVE') return [];
  const rows = await executeQuery(
    "SELECT m.user_id, m.tenant_id, m.role, m.status, " +
    "t.name AS tenant_name, t.slug AS tenant_slug " +
    "FROM user_workspace_memberships m INNER JOIN tenants t ON t.id = m.tenant_id " +
    "WHERE m.user_id = ? AND UPPER(m.status) = 'ACTIVE' " +
    "AND UPPER(t.status) = 'ACTIVE' ORDER BY t.name",
    [userId]
  );
  // Primary tenant is an identity property of the current user, even if
  // its descriptive backfill row was not yet written for newer accounts.
  const primary = await getTenantById(owner.tenant_id);
  const activePrimary = primary && String(primary.status || 'active').toUpperCase() === 'ACTIVE';
  const workspaces = new Map();
  if (activePrimary) workspaces.set(String(owner.tenant_id), {
    tenant_id: owner.tenant_id, name: primary.name, slug: primary.slug,
    role: owner.role, primary: true
  });
  for (const row of rows) {
    if (String(row.tenant_id) === String(owner.tenant_id)) continue;
    workspaces.set(String(row.tenant_id), {
      tenant_id: row.tenant_id, name: row.tenant_name,
      slug: row.tenant_slug, role: row.role, primary: false
    });
  }
  return [...workspaces.values()];
}

// Invitation consent: a target account must explicitly accept before
// switching into a secondary workspace. Existing updated_at serves as the
// invitation-issued timestamp; MySQL enforces a seven-day expiry atomically.
export async function grantWorkspaceMembership(userId, tenantId, role, grantedBy) {
  if (!userId || !tenantId || !['SUPER_ADMIN','OPERATOR','MONITORING'].includes(role)) {
    throw new Error('Invalid workspace invitation');
  }
  // Race-safe: an ACTIVE membership is never replaced by an INVITED grant.
  await executeQuery(
    "INSERT INTO user_workspace_memberships " +
    "(user_id, tenant_id, role, status, granted_by) VALUES (?, ?, ?, 'INVITED', ?) " +
    "ON DUPLICATE KEY UPDATE " +
    "role=IF(status='ACTIVE', role, VALUES(role)), " +
    "granted_by=IF(status='ACTIVE', granted_by, VALUES(granted_by)), " +
    "updated_at=IF(status='ACTIVE', updated_at, NOW(3)), " +
    "status=IF(status='ACTIVE', status, 'INVITED')",
    [userId, tenantId, role, grantedBy || null]
  );
  const rows = await executeQuery(
    "SELECT user_id, tenant_id, role, status, " +
    "DATE_ADD(updated_at, INTERVAL 7 DAY) AS expires_at " +
    "FROM user_workspace_memberships WHERE user_id = ? AND tenant_id = ? LIMIT 1",
    [userId, tenantId]
  );
  return rows[0] || null;
}

export async function listWorkspaceInvitations(userId) {
  if (!userId) return [];
  const rows = await executeQuery(
    "SELECT m.tenant_id, m.role, m.status, " +
    "t.name AS tenant_name, t.slug AS tenant_slug, " +
    "DATE_ADD(m.updated_at, INTERVAL 7 DAY) AS expires_at " +
    "FROM user_workspace_memberships m " +
    "INNER JOIN tenants t ON t.id = m.tenant_id " +
    "INNER JOIN users u ON u.id = m.user_id " +
    "WHERE m.user_id = ? AND m.status = 'INVITED' " +
    "AND m.updated_at > DATE_SUB(NOW(3), INTERVAL 7 DAY) " +
    "AND UPPER(t.status) = 'ACTIVE' AND u.active = 1 " +
    "AND UPPER(u.status) = 'ACTIVE' ORDER BY m.updated_at DESC",
    [userId]
  );
  return rows;
}

export async function respondWorkspaceInvitation(userId, tenantId, decision) {
  if (!userId || !tenantId || !['accept', 'decline'].includes(decision)) {
    throw new Error('Invalid workspace invitation response');
  }
  const desired = decision === 'accept' ? 'ACTIVE' : 'DECLINED';
  // One conditional MySQL UPDATE is both the consent record and activation.
  // A competing revoke/expiry/accept changes affectedRows to 0.
  const result = await executeQuery(
    "UPDATE user_workspace_memberships m " +
    "INNER JOIN tenants t ON t.id = m.tenant_id " +
    "INNER JOIN users u ON u.id = m.user_id " +
    "SET m.status = ?, m.updated_at = NOW(3) " +
    "WHERE m.user_id = ? AND m.tenant_id = ? " +
    "AND m.status = 'INVITED' " +
    "AND m.updated_at > DATE_SUB(NOW(3), INTERVAL 7 DAY) " +
    "AND UPPER(t.status) = 'ACTIVE' AND u.active = 1 " +
    "AND UPPER(u.status) = 'ACTIVE'",
    [desired, userId, tenantId]
  );
  return Number(result?.affectedRows || 0) === 1;
}

export async function getWorkspaceMembership(userId, tenantId) {
  if (!userId || !tenantId) return null;
  const rows = await executeQuery(
    "SELECT user_id, tenant_id, role, status FROM user_workspace_memberships " +
    "WHERE user_id = ? AND tenant_id = ? LIMIT 1", [userId, tenantId]
  );
  return rows[0] || null;
}

export async function revokeWorkspaceMembership(userId, tenantId) {
  if (!userId || !tenantId) throw new Error('Invalid workspace membership revoke');
  const result = await executeQuery(
    "UPDATE user_workspace_memberships SET status='REVOKED', updated_at=NOW(3) " +
    "WHERE user_id = ? AND tenant_id = ? AND status IN ('ACTIVE', 'INVITED')",
    [userId, tenantId]
  );
  return Number(result?.affectedRows || 0) === 1;
}

// ---------------- COMPANIES ----------------
export async function getCompanies(tenantId = null) {
  const rows = tenantId
    ? await executeQuery('SELECT * FROM companies WHERE tenant_id = ? ORDER BY id ASC', [tenantId])
    : await executeQuery('SELECT * FROM companies ORDER BY id ASC');
  return rows.map(r => ({
    ...r,
    users: r.users_count || 1,
    agents: r.agents_count || 0
  }));
}

export async function getCompanyById(id) {
  const rows = await executeQuery('SELECT * FROM companies WHERE id = ? LIMIT 1', [id]);
  if (!rows[0]) return null;
  const c = rows[0];
  return { ...c, users: c.users_count || 1, agents: c.agents_count || 0 };
}

export async function getCompanyByName(name) {
  const rows = await executeQuery('SELECT * FROM companies WHERE name = ? LIMIT 1', [name]);
  if (!rows[0]) return null;
  const c = rows[0];
  return { ...c, users: c.users_count || 1, agents: c.agents_count || 0 };
}

export async function createCompany(comp) {
  const sql = `
    INSERT INTO companies (name, tenant_id, users_count, agents_count, created_at)
    VALUES (?, ?, ?, ?, NOW(3))
  `;
  const res = await executeQuery(sql, [
    comp.name,
    comp.tenant_id || '00000000-0000-0000-0000-000000000001',
    comp.users || comp.users_count || 1,
    comp.agents || comp.agents_count || 0
  ]);
  return { id: res.insertId, ...comp };
}

export async function updateCompany(id, updates) {
  const fields = [];
  const params = [];
  if (updates.name !== undefined) { fields.push('name = ?'); params.push(updates.name); }
  if (updates.users_count !== undefined) { fields.push('users_count = ?'); params.push(updates.users_count); }
  if (updates.agents_count !== undefined) { fields.push('agents_count = ?'); params.push(updates.agents_count); }
  if (fields.length === 0) return false;
  params.push(id);
  await executeQuery(`UPDATE companies SET ${fields.join(', ')}, updated_at = NOW(3) WHERE id = ?`, params);
  return true;
}

// ---------------- USERS ----------------
export async function getUsers(tenantId = null) {
  const rows = tenantId
    ? await executeQuery('SELECT * FROM users WHERE tenant_id = ? ORDER BY id ASC', [tenantId])
    : await executeQuery('SELECT * FROM users ORDER BY id ASC');
  return rows.map(u => ({
    ...u,
    active: Boolean(u.active)
  }));
}

export async function getUserById(id) {
  const rows = await executeQuery('SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
  if (!rows[0]) return null;
  return { ...rows[0], active: Boolean(rows[0].active) };
}

export async function getUserByUsername(username) {
  if (!username) return null;
  const rows = await executeQuery('SELECT * FROM users WHERE username = ? LIMIT 1', [String(username).trim()]);
  if (!rows[0]) return null;
  return { ...rows[0], active: Boolean(rows[0].active) };
}

export async function getUserByEmail(email) {
  if (!email) return null;
  const rows = await executeQuery('SELECT * FROM users WHERE email = ? LIMIT 1', [String(email).trim()]);
  if (!rows[0]) return null;
  return { ...rows[0], active: Boolean(rows[0].active) };
}

export async function getUserByUsernameOrEmail(identifier) {
  if (!identifier) return null;
  const cleanId = String(identifier).trim();
  const rows = await executeQuery(
    'SELECT * FROM users WHERE username = ? OR email = ? LIMIT 1',
    [cleanId, cleanId]
  );
  if (!rows[0]) return null;
  return { ...rows[0], active: Boolean(rows[0].active) };
}

export async function createUser(user) {
  const sql = `
    INSERT INTO users (tenant_id, company_id, username, email, password_hash, role, active, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
  `;
  const res = await executeQuery(sql, [
    user.tenant_id || '00000000-0000-0000-0000-000000000001',
    user.company_id || 1,
    user.username,
    user.email,
    user.password_hash,
    user.role || 'OPERATOR',
    user.active !== false ? 1 : 0,
    user.status || 'ACTIVE'
  ]);
  const newUser = { id: res.insertId || Date.now(), active: user.active !== false, ...user };
  memUsers.push(newUser);
  return newUser;
}

export async function updateUser(id, updates) {
  const fields = [];
  const params = [];
  if (updates.username !== undefined) { fields.push('username = ?'); params.push(updates.username); }
  if (updates.email !== undefined) { fields.push('email = ?'); params.push(updates.email); }
  if (updates.password_hash !== undefined) { fields.push('password_hash = ?'); params.push(updates.password_hash); }
  if (updates.role !== undefined) { fields.push('role = ?'); params.push(updates.role); }
  if (updates.active !== undefined) { fields.push('active = ?'); params.push(updates.active ? 1 : 0); }
  if (updates.status !== undefined) { fields.push('status = ?'); params.push(updates.status); }
  if (updates.company_id !== undefined) { fields.push('company_id = ?'); params.push(updates.company_id); }
  if (updates.last_login !== undefined) { fields.push('last_login = NOW(3)'); }
  if (fields.length === 0) return false;
  params.push(id);
  await executeQuery(`UPDATE users SET ${fields.join(', ')}, updated_at = NOW(3) WHERE id = ?`, params);
  return true;
}

export async function deleteUser(id) {
  await executeQuery('DELETE FROM users WHERE id = ?', [id]);
  return true;
}

// ---------------- DEVICES / AGENTS ----------------
// High-performance O(1) in-memory cache Map for device hot lookups
// Eliminates redundant DB round-trips for high-frequency agent polling (15-30s intervals)
const deviceLookupCache = new Map();
const DEVICE_CACHE_TTL_MS = 25000; // 25 seconds TTL

export function invalidateDeviceCache(deviceOrId) {
  if (!deviceOrId) {
    deviceLookupCache.clear();
    return;
  }
  if (typeof deviceOrId === 'string') {
    deviceLookupCache.delete(`id:${deviceOrId}`);
    deviceLookupCache.delete(`host:${deviceOrId.toLowerCase()}`);
    deviceLookupCache.delete(`uid:${deviceOrId.toLowerCase()}`);
  } else if (typeof deviceOrId === 'object') {
    if (deviceOrId.id) deviceLookupCache.delete(`id:${deviceOrId.id}`);
    if (deviceOrId.hostname) deviceLookupCache.delete(`host:${deviceOrId.hostname.toLowerCase()}`);
    if (deviceOrId.device_uid) deviceLookupCache.delete(`uid:${deviceOrId.device_uid.toLowerCase()}`);
    if (deviceOrId.device_token_hash) deviceLookupCache.delete(`hash:${deviceOrId.device_token_hash}`);
    if (deviceOrId.auth_token_hash) deviceLookupCache.delete(`hash:${deviceOrId.auth_token_hash}`);
  }
}

export async function getDevices(filters = {}) {
  const cacheKey = 'cache:devices:list';
  if (!filters || Object.keys(filters).length === 0) {
    const cached = await cacheGet(cacheKey);
    if (cached) return cached;
  }

  let sql = 'SELECT * FROM devices';
  const conditions = [];
  const params = [];

  if (filters.status) {
    const s = String(filters.status).toLowerCase();
    if (s === 'active' || s === 'online') {
      conditions.push("(status = 'online' OR status = 'ACTIVE')");
    } else if (s === 'offline') {
      conditions.push("(status = 'offline' OR status = 'OFFLINE')");
    } else {
      conditions.push('status = ?');
      params.push(filters.status);
    }
  }
  if (filters.tenant_id) {
    conditions.push('tenant_id = ?');
    params.push(filters.tenant_id);
  }
  if (filters.company_id) {
    conditions.push('company_id = ?');
    params.push(filters.company_id);
  }
  if (filters.os_type) {
    const ost = String(filters.os_type).toUpperCase();
    if (ost === 'WINDOWS') conditions.push("os_version LIKE '%Windows%'");
    else if (ost === 'MACOS') conditions.push("os_version LIKE '%macOS%'");
    else if (ost === 'LINUX') conditions.push("os_version LIKE '%Linux%'");
  }
  if (conditions.length > 0) {
    sql += ` WHERE ${conditions.join(' AND ')}`;
  }
  sql += ' ORDER BY last_seen_at DESC';

  const rows = await executeQuery(sql, params);
  const formatted = rows.map(formatDeviceRecord);

  if (!filters || Object.keys(filters).length === 0) {
    await cacheSet(cacheKey, formatted, 20);
  }
  return formatted;
}

function formatDeviceRecord(row) {
  if (!row) return null;
  return {
    ...row,
    os: row.os_version,
    ip: row.ip_address,
    last_seen: row.last_seen_at ? new Date(row.last_seen_at).toISOString() : null,
    agent_token_revoked: Boolean(row.agent_token_revoked),
    ...deviceMetricView(row)
  };
}

export async function getDeviceById(id) {
  if (!id) return null;
  const key = `id:${id}`;

  const production = process.env.NODE_ENV !== 'test';  const cached = deviceLookupCache.get(key);
  if (!production && cached && Date.now() < cached.expiresAt) return cached.record;

  const rows = await executeQuery('SELECT * FROM devices WHERE id = ? LIMIT 1', [String(id)]);
  let rec = formatDeviceRecord(rows[0]);
  if (!rec && !production) {
    const memMatch = memDevices.find(d => String(d.id) === String(id));
    if (memMatch) rec = formatDeviceRecord(memMatch);
  }
  if (rec && !production) {
    const expiresAt = Date.now() + DEVICE_CACHE_TTL_MS;
    deviceLookupCache.set(key, { record: rec, expiresAt });
    if (rec.hostname) deviceLookupCache.set(`host:${rec.hostname.toLowerCase()}`, { record: rec, expiresAt });
    if (rec.device_uid) deviceLookupCache.set(`uid:${rec.device_uid.toLowerCase()}`, { record: rec, expiresAt });
    if (rec.device_token_hash) deviceLookupCache.set(`hash:${rec.device_token_hash}`, { record: rec, expiresAt });
  }
  return rec;
}

// Serializes enrolment and registration across all Node instances. MySQL
// advisory locks belong to a dedicated connection and are released even when
// the callback fails. Locks cover BOTH global hostname and UID because legacy
// devices currently lack tenant-scoped unique identifiers.
const localIdentityLocks = new Map();
// Admit one registration/enrollment per Node process at a time so MySQL's
// pool retains free connections for the callback's preflight/write queries.
// GET_LOCK is session-scoped; holding all pool connections while waiting
// for other API queries could deadlock under a burst of enrollments.
let mysqlIdentityAdmission = Promise.resolve();
async function withMysqlIdentityAdmission(fn) {
  const prior = mysqlIdentityAdmission;
  let release;
  mysqlIdentityAdmission = new Promise(resolve => { release = resolve; });
  await prior;
  try { return await fn(); }
  finally { release(); }
}
export async function withDeviceIdentityLock(hostname, deviceUid, fn) {
  if (typeof fn !== 'function') throw new TypeError('Identity lock callback required');
  const host = String(hostname || '').trim().toLowerCase();
  const uid = String(deviceUid || '').trim().toLowerCase();
  if (!host || !uid) throw new Error('Hostname and device UID required for locking');
  const keys = [...new Set([
    'itk:' + crypto.createHash('sha256').update('host:' + host).digest('hex').slice(0, 56),
    'itk:' + crypto.createHash('sha256').update('uid:' + uid).digest('hex').slice(0, 56)
  ])].sort();

  if (isMysqlConnected() && pool && typeof pool.getConnection === 'function') {
    const admittedPool=pool;
    return databaseTasks.track(withMysqlIdentityAdmission(async () => {
      const current=()=>pool===admittedPool&&isMysqlConnected()&&!isConnecting;
      if(databaseStopping||!current())throw Error('DEVICE_LOCK_POOL_CHANGED');
      activeIdentitySessions++;
      try{
        const connection=await admittedPool.getConnection();
        return await withDeviceAdvisoryLocks(connection,keys,fn,current);
      }finally{activeIdentitySessions--}
    }));
  }
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Refusing device identity operation without MySQL advisory locks');
  }

  // Deterministic in-process serialization for test/development fallback.
  // Claims are installed synchronously before the first await, so overlapping
  // calls cannot both pass preflight before one changes the fallback DB.
  const pending = keys.map(key => localIdentityLocks.get(key) || Promise.resolve());
  let unlock;
  const current = new Promise(resolve => { unlock = resolve; });
  for (const key of keys) localIdentityLocks.set(key, current);
  await Promise.all(pending);
  try {
    return await fn();
  } finally {
    for (const key of keys) {
      if (localIdentityLocks.get(key) === current) localIdentityLocks.delete(key);
    }
    unlock();
  }
}

/**
 * Enrollment security needs ALL rows matching a hostname or device UID,
 * not the first cached global match. Different workspaces may currently
 * contain duplicate hostnames; refuse ambiguous ownership before minting
 * or rotating credentials.
 */
export async function getEnrollmentIdentityMatches(hostname, deviceUid) {
  const h = String(hostname || '').trim();
  const uid = String(deviceUid || '').trim();
  if (!h || !uid) return [];
  if (isMysqlConnected()) {
    const rows = await executeQuery(
      'SELECT id, tenant_id, company_id, hostname, device_uid FROM devices WHERE LOWER(hostname) = LOWER(?) OR LOWER(device_uid) = LOWER(?)',
      [h, uid]
    );
    return rows.map(formatDeviceRecord);
  }
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Cannot check enrollment ownership without MySQL.');
  }
  // Test/development fallback uses all matching devices, not .find().
  return memDevices.filter(d =>
    String(d.hostname || '').toLowerCase() === h.toLowerCase() ||
    String(d.device_uid || '').toLowerCase() === uid.toLowerCase()
  ).map(formatDeviceRecord);
}

export async function getDeviceByHostname(hostname) {
  if (!hostname) return null;
  const hTrim = String(hostname).trim();
  const key = `host:${hTrim.toLowerCase()}`;

  const production = process.env.NODE_ENV !== 'test';  const cached = deviceLookupCache.get(key);
  if (!production && cached && Date.now() < cached.expiresAt) return cached.record;

  const rows = await executeQuery('SELECT * FROM devices WHERE hostname = ? LIMIT 1', [hTrim]);
  let rec = formatDeviceRecord(rows[0]);
  if (!rec && !production) {
    const memMatch = memDevices.find(d => d.hostname && d.hostname.toLowerCase() === hTrim.toLowerCase());
    if (memMatch) rec = formatDeviceRecord(memMatch);
  }
  if (rec && !production) {
    const expiresAt = Date.now() + DEVICE_CACHE_TTL_MS;
    deviceLookupCache.set(key, { record: rec, expiresAt });
    if (rec.id) deviceLookupCache.set(`id:${rec.id}`, { record: rec, expiresAt });
    if (rec.device_uid) deviceLookupCache.set(`uid:${rec.device_uid.toLowerCase()}`, { record: rec, expiresAt });
    if (rec.device_token_hash) deviceLookupCache.set(`hash:${rec.device_token_hash}`, { record: rec, expiresAt });
  }
  return rec;
}

export async function getDeviceByUid(deviceUid) {
  if (!deviceUid) return null;
  const uTrim = String(deviceUid).trim();
  const key = `uid:${uTrim.toLowerCase()}`;

  const production = process.env.NODE_ENV !== 'test';  const cached = deviceLookupCache.get(key);
  if (!production && cached && Date.now() < cached.expiresAt) return cached.record;

  const rows = await executeQuery('SELECT * FROM devices WHERE device_uid = ? LIMIT 1', [uTrim]);
  let rec = formatDeviceRecord(rows[0]);
  if (!rec && !production) {
    const memMatch = memDevices.find(d => d.device_uid && d.device_uid.toLowerCase() === uTrim.toLowerCase());
    if (memMatch) rec = formatDeviceRecord(memMatch);
  }
  if (rec && !production) {
    const expiresAt = Date.now() + DEVICE_CACHE_TTL_MS;
    deviceLookupCache.set(key, { record: rec, expiresAt });
    if (rec.id) deviceLookupCache.set(`id:${rec.id}`, { record: rec, expiresAt });
    if (rec.hostname) deviceLookupCache.set(`host:${rec.hostname.toLowerCase()}`, { record: rec, expiresAt });
    if (rec.device_token_hash) deviceLookupCache.set(`hash:${rec.device_token_hash}`, { record: rec, expiresAt });
  }
  return rec;
}

// Resolve cache visibility from a fresh authoritative row, never a stale
// formatted device or Redis value. Ambiguous credentials are not authoritative.
export async function getActiveDeviceAppUsageCacheKey(deviceId, tenantId) {
  if (typeof deviceId !== 'string' || !deviceId || typeof tenantId !== 'string' || !tenantId) return null;
  if (!isMysqlConnected() || !pool?.query) throw new Error('APP_USAGE_DATABASE_UNAVAILABLE');
  const [rows] = await pool.query(
    'SELECT d.id, d.tenant_id, d.device_token_hash, d.agent_token_revoked, ' +
    '(SELECT COUNT(*) FROM devices x WHERE x.device_token_hash = d.device_token_hash) AS hash_matches ' +
    'FROM devices d WHERE d.id = ? AND d.tenant_id = ? LIMIT 2',
    [deviceId, tenantId]);
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0].id !== deviceId ||
      rows[0].tenant_id !== tenantId || Number(rows[0].hash_matches) !== 1) return null;
  const row = rows[0];
  return appUsageCredentialCacheKey({tenantId,deviceId,tokenHash:row.device_token_hash,revoked:row.agent_token_revoked});
}

export async function getDeviceByTokenHash(hash) {
  if (!hash) return null;
  const production = process.env.NODE_ENV !== 'test';
  if (production && (typeof hash !== 'string' || hash.length !== 64 || !/^[a-f0-9]{64}$/.test(hash))) return null;
  const key = `hash:${hash}`;
  // Revocation on other API workers must invalidate authentication immediately.
  if (!production) {
    const cached = deviceLookupCache.get(key);
    if (cached && Date.now() < cached.expiresAt) return cached.record;
  }

  // Only the current enrolled credential is authoritative outside tests.
  // A stale legacy hash must never become valid again after token rotation.
  // LIMIT 2 detects ambiguous rows without exposing an arbitrary owner.
  if (production) {
    const rows = await executeQuery(
      'SELECT * FROM devices WHERE device_token_hash = ? LIMIT 2',
      [hash]
    );
    if (rows.length !== 1 || rows[0].device_token_hash !== hash) return null;
    return formatDeviceRecord(rows[0]);
  }
  const rows = await executeQuery(
    'SELECT * FROM devices WHERE device_token_hash = ? OR auth_token_hash = ? LIMIT 1',
    [hash, hash]
  );
  let rec = formatDeviceRecord(rows[0]);
  if (!rec && !production) {
    const memMatch = memDevices.find(d => d.device_token_hash === hash || d.auth_token_hash === hash);
    if (memMatch) rec = formatDeviceRecord(memMatch);
  }
  if (rec && !production) {
    const expiresAt = Date.now() + DEVICE_CACHE_TTL_MS;
    deviceLookupCache.set(key, { record: rec, expiresAt });
    if (rec.id) deviceLookupCache.set(`id:${rec.id}`, { record: rec, expiresAt });
    if (rec.hostname) deviceLookupCache.set(`host:${rec.hostname.toLowerCase()}`, { record: rec, expiresAt });
    if (rec.device_uid) deviceLookupCache.set(`uid:${rec.device_uid.toLowerCase()}`, { record: rec, expiresAt });
  }
  return rec;
}

export async function syncDeviceToDb(dev) {
  try {
    let devId = dev.id ? String(dev.id) : null;
    if (!devId && dev.hostname) {
      const existing = await getDeviceByHostname(dev.hostname);
      if (existing && existing.id) devId = existing.id;
    }
    if (!devId) {
      devId = dev.device_uid || crypto.randomUUID();
    }
    dev.id = devId;

    const sql = `
      INSERT INTO devices (
        id, tenant_id, company_id, hostname, device_uid, os_version, arch, ip_address, 
        status, cpu_model, total_ram_gb, disk_total_gb, disk_free_gb, 
        cpu_usage, memory_usage, disk_free, battery,
        bitlocker_status, antivirus_name, antivirus_status, firewall_status, 
        security_score, agent_version, device_token_hash, device_token_prefix,
        agent_token_revoked, last_seen_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
      ON DUPLICATE KEY UPDATE
        hostname = VALUES(hostname),
        device_uid = COALESCE(VALUES(device_uid), device_uid),
        os_version = VALUES(os_version),
        ip_address = VALUES(ip_address),
        status = VALUES(status),
        cpu_model = COALESCE(VALUES(cpu_model), cpu_model),
        total_ram_gb = COALESCE(VALUES(total_ram_gb), total_ram_gb),
        disk_total_gb = COALESCE(VALUES(disk_total_gb), disk_total_gb),
        disk_free_gb = COALESCE(VALUES(disk_free_gb), disk_free_gb),
        cpu_usage = COALESCE(VALUES(cpu_usage), cpu_usage),
        memory_usage = COALESCE(VALUES(memory_usage), memory_usage),
        disk_free = COALESCE(VALUES(disk_free), disk_free),
        battery = COALESCE(VALUES(battery), battery),
        bitlocker_status = COALESCE(VALUES(bitlocker_status), bitlocker_status),
        antivirus_name = COALESCE(VALUES(antivirus_name), antivirus_name),
        antivirus_status = COALESCE(VALUES(antivirus_status), antivirus_status),
        firewall_status = COALESCE(VALUES(firewall_status), firewall_status),
        security_score = COALESCE(VALUES(security_score), security_score),
        agent_version = VALUES(agent_version),
        device_token_hash = COALESCE(VALUES(device_token_hash), device_token_hash),
        device_token_prefix = COALESCE(VALUES(device_token_prefix), device_token_prefix),
        agent_token_revoked = VALUES(agent_token_revoked),
        last_seen_at = NOW(3);
    `;
    await executeQuery(sql, [
      devId,
      dev.tenant_id || '00000000-0000-0000-0000-000000000001',
      dev.company_id || 1,
      dev.hostname,
      dev.device_uid || dev.deviceUid || null,
      dev.os_version || dev.os || 'Windows 11 Pro',
      dev.arch || 'x64',
      dev.ip_address || dev.ip || '127.0.0.1',
      dev.status || 'online',
      dev.cpu_model || null,
      dev.total_ram_gb ?? null,
      dev.disk_total_gb ?? null,
      dev.disk_free_gb ?? null,
      dev.cpu_usage ?? null,
      dev.memory_usage ?? null,
      dev.disk_free ?? null,
      dev.battery ?? null,
      dev.bitlocker_status ?? null,
      dev.antivirus_name ?? null,
      dev.antivirus_status ?? null,
      dev.firewall_status ?? null,
      dev.security_score ?? null,
      dev.agent_version || getAgentVersion(),
      dev.device_token_hash || null,
      dev.device_token_prefix || null,
      dev.agent_token_revoked ? 1 : 0
    ]);

    // Update in-memory fallback list
    const existingIdx = memDevices.findIndex(d => d.id === devId || d.hostname === dev.hostname || (dev.device_uid && d.device_uid === dev.device_uid));
    if (existingIdx >= 0) {
      memDevices[existingIdx] = { ...memDevices[existingIdx], ...dev };
    } else {
      memDevices.push({ ...dev, id: devId });
    }

    // Explicit cache invalidation
    invalidateDeviceCache(dev);
    await cacheDel('cache:devices:list');
    return true;
  } catch (err) {
    console.error('syncDeviceToDb error:', err.message);
    return false;
  }
}

export async function updateDevice(id, updates) {
  const memIdx = memDevices.findIndex(d => String(d.id) === String(id));
  if (memIdx >= 0) {
    memDevices[memIdx] = { ...memDevices[memIdx], ...updates };
  }
  const fields = [];
  const params = [];
  for (const [key, val] of Object.entries(updates)) {
    if (key === 'id') continue;
    fields.push(`\`${key}\` = ?`);
    params.push(val);
  }
  if (fields.length > 0) {
    params.push(String(id));
    await executeQuery(`UPDATE devices SET ${fields.join(', ')}, last_seen_at = NOW(3) WHERE id = ?`, params);
  }
  invalidateDeviceCache(id);
  if (memIdx >= 0) invalidateDeviceCache(memDevices[memIdx]);
  await cacheDel('cache:devices:list');
  return true;
}

// Administrative revocation is durable and audited in the same transaction.
// No demo fallback, no credential issuance, and no synthetic check-in update.
export async function revokeDeviceCredential({ principal, deviceId, reasonCode, ipAddress }) {
  if (!principal?.id || !principal?.tenant_id || principal.role !== 'SUPER_ADMIN' ||
      !isCredentialDeviceId(deviceId) ||
      !['COMPROMISED','DEVICE_LOST','DECOMMISSIONED','ADMINISTRATIVE_HOLD'].includes(reasonCode)) {
    throw new Error('DEVICE_REVOCATION_INVALID');
  }
  if (!isMysqlConnected() || !pool?.getConnection) throw new Error('DEVICE_REVOCATION_MYSQL_REQUIRED');
  const conn = guardTransactionConnection(await pool.getConnection());
  let committed = false;
  let discard = false;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT id, tenant_id, agent_token_revoked FROM devices WHERE id = ? AND tenant_id = ? FOR UPDATE',
      [deviceId, principal.tenant_id]
    );
    if (!Array.isArray(rows) || rows.length !== 1 || String(rows[0].tenant_id) !== String(principal.tenant_id) ||
        String(rows[0].id).toLowerCase() !== deviceId.toLowerCase()) {
      await conn.rollback();
      committed = true;
      return { status: 'not_found' };
    }
    if ([true, 1, '1'].includes(rows[0].agent_token_revoked)) {
      await conn.commit();
      committed = true;
      return { status: 'already_revoked' };
    }
    if (![false,0,'0'].includes(rows[0].agent_token_revoked)) throw new Error('DEVICE_REVOCATION_STATE_UNVERIFIED');
    const [changed] = await conn.query(
      'UPDATE devices SET agent_token_revoked = 1 WHERE id = ? AND tenant_id = ?',
      [deviceId, principal.tenant_id]
    );
    if (changed.affectedRows !== 1) throw new Error('DEVICE_REVOCATION_WRITE_FAILED');
    // Claim and dispatch acquire this same device row first. Retire only
    // commands with no evidence of delivery or execution. Never fabricate
    // a terminal execution outcome for an already claimed/uncertain row.
    const [quarantine] = await conn.query(
      "UPDATE command_queue SET status = 'CANCELLED' WHERE device_id = ? AND status = 'PENDING' " +
      "AND picked_up_at IS NULL AND executed_at IS NULL AND completed_at IS NULL",
      [rows[0].id]
    );
    const cancelled = quarantine?.affectedRows;
    if (!Number.isSafeInteger(cancelled) || cancelled < 0) throw new Error('DEVICE_REVOCATION_QUARANTINE_UNCONFIRMED');
    const [audit] = await conn.query(
      'INSERT INTO audit_logs (id, tenant_id, actor_id, actor_email, actor, action, target_resource, details, ip_address, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))',
      [crypto.randomUUID(), principal.tenant_id, principal.id, principal.email || null,
       principal.username || principal.id, 'DEVICE_CREDENTIAL_REVOKED', 'Device:' + deviceId,
       JSON.stringify({device_id:deviceId,reason_code:reasonCode,cancelled_pending_commands:cancelled}), ipAddress || '127.0.0.1']
    );
    if (audit.affectedRows !== 1) throw new Error('DEVICE_REVOCATION_AUDIT_FAILED');
    await conn.commit();
    committed = true;
    invalidateDeviceCache();
    await cacheDel('cache:devices:list');
    return { status: 'revoked', cancelled_pending_commands: cancelled };
  } finally {
    if (!committed) {
      try { await conn.rollback(); }
      catch (_) { discard = true; if (typeof conn.destroy === 'function') conn.destroy(); }
    }
    if (!discard) conn.release();
  }
}

// Separate, explicit reconciliation for devices revoked before quarantine
// was deployed. This never changes a credential or claims endpoint execution.
export async function reconcileRevokedDevicePendingCommands({principal,deviceId,action,ipAddress}) {
  if (!principal?.id || !principal?.tenant_id || principal.role !== 'SUPER_ADMIN' ||
      !isCredentialDeviceId(deviceId) ||
      action !== 'CANCEL_NEVER_CLAIMED_PENDING') throw new Error('DEVICE_RECONCILIATION_INVALID');
  if (!isMysqlConnected() || !pool?.getConnection) throw new Error('DEVICE_RECONCILIATION_MYSQL_REQUIRED');
  const conn=guardTransactionConnection(await pool.getConnection());
  let settled=false,discard=false;
  try {
    await conn.beginTransaction();
    const [rows]=await conn.query(
      'SELECT id,tenant_id,agent_token_revoked FROM devices WHERE id=? AND tenant_id=? FOR UPDATE',
      [deviceId,principal.tenant_id]);
    const owner=Array.isArray(rows)&&rows.length===1?rows[0]:null;
    if (!owner || String(owner.id).toLowerCase()!==deviceId.toLowerCase() ||
        String(owner.tenant_id)!==String(principal.tenant_id)) {
      await conn.rollback(); settled=true; return {status:'not_found'};
    }
    if (![true,1,'1'].includes(owner.agent_token_revoked)) {
      await conn.rollback(); settled=true; return {status:'not_revoked'};
    }
    const [changed]=await conn.query(
      "UPDATE command_queue SET status='CANCELLED' WHERE device_id=? AND status='PENDING' "+
      "AND picked_up_at IS NULL AND executed_at IS NULL AND completed_at IS NULL",[owner.id]);
    const cancelled=changed?.affectedRows;
    if (!Number.isSafeInteger(cancelled)||cancelled<0) throw new Error('DEVICE_RECONCILIATION_UNCONFIRMED');
    // Count uncertain work while holding the same lock as claim/dispatch.
    const [counts]=await conn.query(
      "SELECT COUNT(*) AS outstanding FROM command_queue WHERE device_id=? "+
      "AND (status IS NULL OR UPPER(status) NOT IN ('COMPLETED','FAILED','CANCELLED','EXPIRED'))",[owner.id]);
    const count=counts?.[0]?.outstanding;
    const outstanding=credentialDbCount(count);
    if (counts?.length!==1||outstanding===null) throw new Error('DEVICE_RECONCILIATION_UNCONFIRMED');
    if (cancelled>0) {
      const [audit]=await conn.query(
        'INSERT INTO audit_logs (id,tenant_id,actor_id,actor_email,actor,action,target_resource,details,ip_address,created_at) VALUES (?,?,?,?,?,?,?,?,?,NOW(3))',
        [crypto.randomUUID(),principal.tenant_id,principal.id,principal.email||null,
         principal.username||principal.id,'REVOKED_DEVICE_PENDING_COMMANDS_RECONCILED','Device:'+owner.id,
         JSON.stringify({device_id:owner.id,cancelled_pending_commands:cancelled,remaining_outstanding_commands:outstanding}),
         ipAddress||'127.0.0.1']);
      if(audit?.affectedRows!==1) throw new Error('DEVICE_RECONCILIATION_AUDIT_FAILED');
    }
    await conn.commit(); settled=true;
    return {status:'reconciled',cancelled_pending_commands:cancelled,remaining_outstanding_commands:outstanding,replacement_allowed:false};
  } finally {
    if(!settled) {
      try{await conn.rollback();}
      catch(_){discard=true;if(typeof conn.destroy==='function')conn.destroy();}
    }
    if(!discard)conn.release();
  }
}

// A single persistent tenant-scoped snapshot; no cache/demo fallback and
// no write, audit mutation, raw token or hash in the returned object.
export async function getDeviceCredentialRecoveryPreflight({ principal, deviceId }) {
  if (!principal?.id || !principal?.tenant_id || principal.role !== 'SUPER_ADMIN' ||
      !isCredentialDeviceId(deviceId)) {
    throw new Error('DEVICE_RECOVERY_PREFLIGHT_INVALID');
  }
  if (!isMysqlConnected() || !pool?.query) throw new Error('DEVICE_RECOVERY_MYSQL_REQUIRED');
  const [rows] = await pool.query(
    "SELECT d.id, d.tenant_id, d.device_token_hash, d.auth_token_hash, d.agent_token_revoked, " +
    "(SELECT COUNT(*) FROM devices x WHERE x.device_token_hash = d.device_token_hash) AS current_hash_matches, " +
    "(SELECT COUNT(*) FROM command_queue c WHERE c.device_id = d.id AND " +
    "(c.status IS NULL OR UPPER(c.status) NOT IN ('COMPLETED','FAILED','CANCELLED','EXPIRED'))) AS outstanding_commands " +
    "FROM devices d WHERE d.id = ? AND d.tenant_id = ? LIMIT 2",
    [deviceId, principal.tenant_id]);
  if (!Array.isArray(rows) || rows.length !== 1 ||
      String(rows[0].tenant_id) !== String(principal.tenant_id) ||
      String(rows[0].id).toLowerCase() !== deviceId.toLowerCase()) return null;
  return { device_id: rows[0].id, ...classifyDeviceCredentialRecovery(rows[0]) };
}

export async function deleteDevice(id) {
  const memIdx = memDevices.findIndex(d => String(d.id) === String(id));
  if (memIdx >= 0) {
    const dev = memDevices[memIdx];
    memDevices.splice(memIdx, 1);
    invalidateDeviceCache(dev);
  }
  await executeQuery('DELETE FROM devices WHERE id = ?', [String(id)]);
  invalidateDeviceCache(id);
  await cacheDel('cache:devices:list');
  return true;
}

// N29: keyed telemetry requests are ONE atomic MySQL transaction.
// MySQL's tenant/device/batch unique key serializes parallel workers and
// an immutable receipt makes ACK-loss replay a read-only operation.
export async function ingestTelemetryBatchOnce(batch, credential = undefined) {
  const { tenant_id: tenantId, device_id: deviceId, batch_id: batchId,
    request_hash: hash, device_updates: updates = {},
    metrics: measured, processes = [], events = [], alerts = [], app_usage: appUsage } = batch || {};
  if (!tenantId || !deviceId ||
      !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,63}$/.test(String(batchId || '')) ||
      !/^[0-9a-f]{64}$/.test(String(hash || ''))) throw new Error('TELEMETRY_BATCH_INVALID');
  if (!isMysqlConnected() || !pool?.getConnection) throw new Error('TELEMETRY_BATCH_MYSQL_REQUIRED');
  const observedPool=pool;
  const conn = guardTransactionConnection(await observedPool.getConnection());
  let commitAttempted=false;
  let committed = false;
  let discard = false;
  try {
    await conn.beginTransaction();
    // Device first, batch second: serialize new batches and ACK replays
    // with revocation before any receipt or evidence write.
    const [owners] = await conn.query(
      'SELECT id, tenant_id, device_token_hash, agent_token_revoked FROM devices WHERE id = ? AND tenant_id = ? FOR UPDATE',
      [deviceId, tenantId]
    );
    const owner = Array.isArray(owners) && owners.length === 1 ? owners[0] : null;
    if (!owner || String(owner.id) !== String(deviceId) ||
        String(owner.tenant_id) !== String(tenantId)) throw new Error('TELEMETRY_DEVICE_OWNER_MISMATCH');
    if (!(process.env.NODE_ENV === 'test' && credential === undefined)) {
      if (typeof credential?.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(credential.tokenHash) ||
          owner.device_token_hash !== credential.tokenHash ||
          ![false, 0, '0'].includes(owner.agent_token_revoked)) {
        throw new Error('TELEMETRY_CREDENTIAL_CHANGED');
      }
    }
    const nonce = crypto.randomBytes(16).toString('hex');
    await conn.query(
      'INSERT INTO telemetry_batches (tenant_id, device_id, batch_id, request_hash, insert_nonce, accepted_count) ' +
      'VALUES (?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE batch_id = batch_id',
      [tenantId, deviceId, batchId, hash, nonce, events.length]
    );
    // No affectedRows inference: mysql2 CLIENT_FOUND_ROWS reports 1 for no-op.
    const [claims] = await conn.query(
      'SELECT request_hash, insert_nonce, accepted_count, recorded_at FROM telemetry_batches ' +
      'WHERE tenant_id = ? AND device_id = ? AND batch_id = ? FOR UPDATE',
      [tenantId, deviceId, batchId]
    );
    const claim = claims[0];
    if (claims.length !== 1 || claim.request_hash !== hash ||
        Number(claim.accepted_count) !== events.length) throw new Error('TELEMETRY_BATCH_ID_CONFLICT');
    if (claim.insert_nonce !== nonce) {
      commitAttempted=true;await conn.commit();
      committed = true;
      return { duplicate: true, accepted: Number(claim.accepted_count),
        recorded_at: claim.recorded_at, batch_id: batchId };
    }

    if (appUsage !== undefined) {
      const payload = JSON.stringify(appUsage);
      if (!Array.isArray(appUsage) || appUsage.length > 100 ||
          appUsage.some(item => !item || typeof item !== 'object' || Array.isArray(item)) ||
          typeof payload !== 'string' || Buffer.byteLength(payload,'utf8') > 65536) {
        throw new Error('TELEMETRY_APP_USAGE_INVALID');
      }
      if (typeof owner.device_token_hash !== 'string' || !/^[a-f0-9]{64}$/.test(owner.device_token_hash) ||
          ![false,0,'0'].includes(owner.agent_token_revoked)) throw new Error('TELEMETRY_CREDENTIAL_CHANGED');
      const fingerprint=crypto.createHash('sha256').update('aaditech:app-usage:v1:'+owner.device_token_hash).digest('hex');
      await conn.query(
        'INSERT INTO device_app_usage_snapshots (device_id,tenant_id,credential_fingerprint,payload_json,recorded_at) ' +
        'VALUES (?,?,?,?,?) ON DUPLICATE KEY UPDATE tenant_id=VALUES(tenant_id), ' +
        'credential_fingerprint=VALUES(credential_fingerprint),payload_json=VALUES(payload_json),recorded_at=VALUES(recorded_at)',
        [deviceId,tenantId,fingerprint,payload,claim.recorded_at]);
    }

    const safeColumns = new Set(['status','os_version','ip_address','cpu_usage',
      'memory_usage','disk_free','disk_free_gb','disk_total_gb','telemetry_reported_at',
      'bitlocker_status','antivirus_status','firewall_status','antivirus_name',
      'security_score','posture_reported_at']);
    const fields = [], values = [];
    for (const [name, value] of Object.entries(updates)) {
      if (!safeColumns.has(name)) throw new Error('TELEMETRY_DEVICE_FIELD_INVALID');
      fields.push(name + ' = ?');
      values.push(value);
    }
    fields.push('last_seen_at = NOW(3)');
    await conn.query('UPDATE devices SET ' + fields.join(', ') + ' WHERE id = ? AND tenant_id = ?',
      [...values, deviceId, tenantId]);

    if (measured && [measured.cpu,measured.ram,measured.disk,measured.latency]
      .some(v => v !== null && v !== undefined)) {
      await conn.query(
        'INSERT INTO telemetry_history (device_id,cpu_pct,ram_pct,disk_free_gb,net_latency_ms,recorded_at) ' +
        'VALUES (?,?,?,?,?,NOW(3))',
        [deviceId,measured.cpu,measured.ram,measured.disk,
          measured.latency == null ? null : Math.round(measured.latency)]
      );
    }
    if (Array.isArray(processes) && processes.length) {
      await conn.query('DELETE FROM device_processes WHERE device_id = ?', [deviceId]);
      const rows = processes.slice(0,100).map(pr => [
        deviceId,pr.pid || 0,pr.name || 'Unknown',parseFloat(pr.cpu_pct || 0),
        parseFloat(pr.ram_mb || 0),pr.path || null,pr.user_account || null,new Date()
      ]);
      await conn.query(
        'INSERT INTO device_processes (device_id,pid,name,cpu_pct,ram_mb,path,user_account,updated_at) VALUES ?',
        [rows]
      );
    }

    for (const ev of events) {
      const kind = ev.kind || 'telemetry', payload = ev.payload || {};
      const key = ev.client_msg_id;
      if (key !== undefined && key !== null) {
        if (typeof key !== 'string' ||
            !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(key)) {
          throw new Error('EVENT_CLIENT_MSG_ID_INVALID');
        }
        const digest = crypto.createHash('sha256')
          .update(JSON.stringify([kind,1,payload])).digest('hex');
        await conn.query(
          'INSERT INTO events (tenant_id,device_id,client_msg_id,event_hash,event_insert_nonce,' +
          'hostname,kind,sanitized,payload,captured_at) VALUES (?,?,?,?,?,?,?,1,?,NOW(3)) ' +
          'ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID(id)',
          [tenantId,deviceId,key,digest,crypto.randomBytes(16).toString('hex'),
            batch.hostname,kind,JSON.stringify(payload)]
        );
        const [prior] = await conn.query(
          'SELECT event_hash FROM events WHERE tenant_id=? AND device_id=? AND client_msg_id=? LIMIT 1',
          [tenantId,deviceId,key]
        );
        if (prior.length !== 1 || prior[0].event_hash !== digest) {
          throw new Error('EVENT_IDEMPOTENCY_CONFLICT');
        }
      } else {
        await conn.query(
          'INSERT INTO events (tenant_id,device_id,hostname,kind,sanitized,payload,captured_at) ' +
          'VALUES (?,?,?,?,1,?,NOW(3))',
          [tenantId,deviceId,batch.hostname,kind,JSON.stringify(payload)]
        );
      }
    }
    for (const alt of alerts) {
      if (alt?.tenant_id !== tenantId || String(alt?.device_id) !== String(deviceId)) {
        throw new Error('TELEMETRY_ALERT_OWNER_MISMATCH');
      }
      const [created] = await conn.query(
        'INSERT INTO alerts (tenant_id,device_id,agent_id,hostname,rule,rule_name,severity,message,status,created_at) ' +
        'VALUES (?,?,NULL,?,?,?,?,?, ?,NOW(3))',
        [tenantId,deviceId,alt.hostname,alt.rule,alt.rule,
          alt.severity || 'warning',alt.message,'open']
      );
      for (const job of alt.notifications || []) {
        if (!['email','webhook'].includes(job?.channel) ||
            !/^[0-9a-f]{64}$/.test(String(job.destination_hash || '')) ||
            !job.event || typeof job.event !== 'object' || Array.isArray(job.event)) {
          throw new Error('INVALID_NOTIFICATION_CHANNEL');
        }
        await conn.query(
          'INSERT IGNORE INTO notification_outbox (tenant_id,alert_id,channel,destination_hash,payload_json) ' +
          'VALUES (?,?,?,?,?)',
          [tenantId,created.insertId,job.channel,job.destination_hash,JSON.stringify(job.event)]
        );
      }
    }
    commitAttempted=true;await conn.commit();
    committed = true;
    invalidateDeviceCache(deviceId);
    await cacheDel('cache:devices:list');
    return { duplicate: false, accepted: events.length,
      recorded_at: claim.recorded_at, batch_id: batchId };
  } catch (err) {
    if(commitAttempted&&!committed){
      // Destroy the uncertain session before a fresh locking read; no write retry.
      discard=true;
      try{conn.destroy()}catch{throw Error('TELEMETRY_COMMIT_UNCONFIRMED')}
      const receipt=await recoverCommittedTelemetryReceipt({
        expected:{tenantId,deviceId,batchId,hash,accepted:events.length,tokenHash:credential?.tokenHash},
        acquire:async()=>guardTransactionConnection(await observedPool.getConnection()),
        isCurrent:()=>pool===observedPool&&isMysqlConnected()&&!databaseStopping
      });
      if(receipt){invalidateDeviceCache(deviceId);await cacheDel('cache:devices:list');return receipt}
      throw Error('TELEMETRY_COMMIT_UNCONFIRMED');
    }
    if (!committed) {
      try { await conn.rollback(); }
      catch (_) { discard = true; if (typeof conn.destroy === 'function') conn.destroy(); }
    }
    throw err;
  } finally { if (!discard) conn.release(); }
}

export async function getCurrentAppUsageSnapshot(deviceId, tenantId) {
  if (!deviceId || !tenantId) return null;
  if (!isMysqlConnected() || !pool?.query) throw new Error('APP_USAGE_DATABASE_UNAVAILABLE');
  const [rows]=await pool.query(
    "SELECT s.device_id,s.tenant_id,s.payload_json,s.recorded_at FROM device_app_usage_snapshots s " +
    "INNER JOIN devices d ON d.id=s.device_id AND d.tenant_id=s.tenant_id " +
    "WHERE s.device_id=? AND s.tenant_id=? AND d.agent_token_revoked=0 " +
    "AND (SELECT COUNT(*) FROM devices x WHERE x.device_token_hash=d.device_token_hash)=1 " +
    "AND BINARY s.credential_fingerprint=BINARY SHA2(CONCAT('aaditech:app-usage:v1:',d.device_token_hash),256) " +
    "AND s.recorded_at BETWEEN DATE_SUB(NOW(3),INTERVAL 15 MINUTE) AND NOW(3) LIMIT 2",
    [String(deviceId),String(tenantId)]);
  if (!Array.isArray(rows) || rows.length!==1 || String(rows[0].device_id)!==String(deviceId) ||
      String(rows[0].tenant_id)!==String(tenantId)) return null;
  const row=rows[0];
  let payload;
  try {payload=typeof row.payload_json==='string'?JSON.parse(row.payload_json):row.payload_json;} catch (_) {return null;}
  const recorded=new Date(row.recorded_at);
  if (!Array.isArray(payload) || payload.length>100 || payload.some(x=>!x||typeof x!=='object'||Array.isArray(x)) ||
      !row.recorded_at || !Number.isFinite(recorded.getTime())) return null;
  return {app_usage:payload,recorded_at:recorded.toISOString()};
}

// N30: sealed request receipts are tiny, security-relevant tombstones.
// Never TTL-prune a tenant which still exists (even if its device is offline
// for years). Automatic telemetry history retention does not touch this table.
// Only a deleted tenant with ZERO remaining enrolled devices can be eligible
// for explicit, bounded operator cleanup after >=180 days. Dry-run by default.
export async function maintainTelemetryBatchReceipts({
  dryRun = true, minAgeDays = 180, limit = 100, confirm = null
} = {}) {
  if (!isMysqlConnected() || !pool?.query) throw new Error('TELEMETRY_BATCH_MYSQL_REQUIRED');
  if (!Number.isSafeInteger(minAgeDays) || minAgeDays < 180 || minAgeDays > 3650 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new Error('TELEMETRY_BATCH_MAINTENANCE_BOUNDS');
  }
  if (dryRun !== true && dryRun !== false) throw new Error('TELEMETRY_BATCH_MAINTENANCE_BOUNDS');
  if (!dryRun && confirm !== 'PURGE_DECOMMISSIONED_BATCH_RECEIPTS') {
    throw new Error('TELEMETRY_BATCH_MAINTENANCE_CONFIRMATION_REQUIRED');
  }
  const eligibility =
    'recorded_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL ? DAY) ' +
    'AND NOT EXISTS (SELECT 1 FROM tenants t WHERE t.id = telemetry_batches.tenant_id) ' +
    // Even if tenant metadata is gone, do not delete when ANY device is still
    // registered under that tenant: a live agent could still be retrying.
    'AND NOT EXISTS (SELECT 1 FROM devices d WHERE d.tenant_id = telemetry_batches.tenant_id)';
  const [countRows] = await pool.query(
    'SELECT COUNT(*) AS n FROM telemetry_batches WHERE ' + eligibility,
    [minAgeDays]
  );
  const eligible = Number(countRows?.[0]?.n || 0);
  let deleted = 0;
  if (!dryRun) {
    // One atomic single-table DELETE rechecks BOTH ownership predicates.
    // Never select IDs and later delete without verifying tenant state again.
    const [res] = await pool.query(
      'DELETE FROM telemetry_batches WHERE ' + eligibility +
      ' ORDER BY recorded_at ASC LIMIT ?',
      [minAgeDays, limit]
    );
    deleted = Number(res?.affectedRows || 0);
  }
  return {
    status: dryRun ? 'DRY_RUN' : 'PURGED_DECOMMISSIONED_ONLY',
    min_age_days: minAgeDays, max_rows: limit,
    eligible, deleted, active_receipts_preserved: true,
    auto_pruning_enabled: false
  };
}

// ---------------- TELEMETRY (BATCHED & RESILIENT) ----------------
const telemetryQueue = [];
let telemetryFlushTimer = null;
const TELEMETRY_FLUSH_INTERVAL_MS = 1500;
const TELEMETRY_MAX_QUEUE_SIZE = 100;

function normalizeMetricPoint(deviceId, m = {}) {
  const p = extractMeasurements(m);
  return {
    device_id: String(deviceId || m?.device_id || 'unknown'),
    cpu_pct: p.cpu, ram_pct: p.ram, disk_free_gb: p.disk,
    net_latency_ms: p.latency === null ? null : Math.round(p.latency),
    // Server-owned ingestion time, never client-supplied timestamp.
    recorded_at: new Date()
  };
}

let flushInFlight=null;
export function flushTelemetryQueue(){
  if(flushInFlight)return flushInFlight;
  const work=databaseTasks.track(flushTelemetryBatch());
  flushInFlight=work;
  void work.then(()=>{if(flushInFlight===work)flushInFlight=null},()=>{if(flushInFlight===work)flushInFlight=null});
  return work;
}
async function flushTelemetryBatch() {
  if (telemetryQueue.length === 0) return 0;
  requireLegacyTelemetryTestProfile(process.env.NODE_ENV);
  const batch = telemetryQueue.splice(0, telemetryQueue.length);
  if (batch.length === 0) return 0;

  if (isMysqlConnected() && pool) {
    try {
      const rows = batch.map(b => [
        b.device_id,
        b.cpu_pct,
        b.ram_pct,
        b.disk_free_gb,
        b.net_latency_ms,
        b.recorded_at
      ]);
      const sql = `
        INSERT INTO telemetry_history (
          device_id, cpu_pct, ram_pct, disk_free_gb, net_latency_ms, recorded_at
        ) VALUES ?
      `;
      await pool.query(sql, [rows]);
    } catch (err) {
      telemetryQueue.unshift(...batch);
      if (process.env.NODE_ENV !== 'test') {
        console.error('Fatal: Failed to flush batched telemetry in production:', err.message);
        throw err;
      }
      console.error('Error executing batched telemetry insert:', err.message);
      return 0;
    }
  }
  return batch.length;
}

export function startTelemetryFlushWorker(intervalMs = TELEMETRY_FLUSH_INTERVAL_MS) {
  if(databaseStopping)return null;
  if (telemetryFlushTimer) return telemetryFlushTimer;
  telemetryFlushTimer = setInterval(() => {
    flushTelemetryQueue().catch(err => console.error('Telemetry batch flush error:', err.message));
  }, intervalMs);
  if (telemetryFlushTimer.unref) telemetryFlushTimer.unref();
  return telemetryFlushTimer;
}

export async function insertTelemetryBatch(records) {
  if (!Array.isArray(records) || records.length === 0) return 0;
  if(process.env.NODE_ENV!=='test'&&!isMysqlConnected())throw Error('TELEMETRY_DATABASE_UNAVAILABLE');
  const normalized = [];
  for (const item of records) {
    const pt = normalizeMetricPoint(item.device_id || item.deviceId, item.metrics || item);
    normalized.push(pt);
    if(process.env.NODE_ENV==='test')memTelemetry.push(pt);
  }

  if (isMysqlConnected() && pool) {
    try {
      const rows = normalized.map(b => [
        b.device_id,
        b.cpu_pct,
        b.ram_pct,
        b.disk_free_gb,
        b.net_latency_ms,
        b.recorded_at
      ]);
      const sql = `
        INSERT INTO telemetry_history (
          device_id, cpu_pct, ram_pct, disk_free_gb, net_latency_ms, recorded_at
        ) VALUES ?
      `;
      const [result]=await pool.query(sql, [rows]);
      if(process.env.NODE_ENV!=='test')requireConfirmedTelemetryInsert(result,normalized.length);
    } catch (err) {
      if (process.env.NODE_ENV !== 'test') {
        console.error('insertTelemetryBatch error in production:', err.code || 'TELEMETRY_INSERT_UNCONFIRMED');
        throw err;
      }
      console.error('insertTelemetryBatch error:', err.message);
      return 0;
    }
  }
  return normalized.length;
}

export async function insertTelemetryRecord(deviceId, metrics) {
  requireLegacyTelemetryTestProfile(process.env.NODE_ENV);
  if (!metrics) return false;

  // Support direct array batch insertion
  if (Array.isArray(metrics)) {
    const records = metrics.map(m => ({ ...m, device_id: deviceId }));
    const count = await insertTelemetryBatch(records);
    return count > 0;
  }

  const point = normalizeMetricPoint(deviceId, metrics);
  memTelemetry.push(point);
  telemetryQueue.push(point);

  // If buffer reaches limit, flush immediately
  if (telemetryQueue.length >= TELEMETRY_MAX_QUEUE_SIZE) {
    await flushTelemetryQueue();
  }
  return true;
}

export async function getTelemetryHistory(deviceId, limit = 50) {
  // Ensure any queued telemetry is flushed to DB before reading
  await flushTelemetryQueue();

  const rows = await executeQuery(
    'SELECT * FROM telemetry_history WHERE device_id = ? ORDER BY recorded_at DESC LIMIT ?',
    [String(deviceId), limit]
  );
  return rows;
}

// ---------------- PROCESSES (ATOMIC TRANSACTION) ----------------
export function getMemProcesses() {
  return memProcesses;
}

export async function syncDeviceProcesses(deviceId, processes) {
  if (!Array.isArray(processes) || processes.length === 0) return false;
  const devIdStr = String(deviceId);

  const updateMemoryProcesses = () => {
    const existingFiltered = memProcesses.filter(p => p.device_id !== devIdStr);
    memProcesses.length = 0;
    memProcesses.push(...existingFiltered);
    for (const p of processes.slice(0, 100)) {
      memProcesses.push({
        device_id: devIdStr,
        pid: p.pid || 0,
        name: p.name || 'Unknown',
        cpu_pct: parseFloat(p.cpu_pct || 0),
        ram_mb: parseFloat(p.ram_mb || 0),
        path: p.path || null,
        user_account: p.user_account || null,
        updated_at: new Date()
      });
    }
  };

  // Single atomic transaction on MySQL connection pool
  if (isMysqlConnected() && pool) {
    let conn = null;
    try {
      conn = guardTransactionConnection(await pool.getConnection());
      await conn.beginTransaction();

      await conn.query('DELETE FROM device_processes WHERE device_id = ?', [devIdStr]);

      const values = processes.slice(0, 100).map(p => [
        devIdStr,
        p.pid || 0,
        p.name || 'Unknown',
        parseFloat(p.cpu_pct || 0),
        parseFloat(p.ram_mb || 0),
        p.path || null,
        p.user_account || null,
        new Date() // Eighth value matches updated_at column; real MySQL INSERT must succeed.
      ]);

      if (values.length > 0) {
        const insertSql = `
          INSERT INTO device_processes (device_id, pid, name, cpu_pct, ram_mb, path, user_account, updated_at)
          VALUES ?
        `;
        await conn.query(insertSql, [values]);
      }

      await conn.commit();
      updateMemoryProcesses();
      return true;
    } catch (err) {
      if (conn) {
        try {
          await conn.rollback();
        } catch (rbErr) {
          console.error('syncDeviceProcesses rollback error:', rbErr.message);
        }
      }
      console.error('syncDeviceProcesses transaction error:', err.message);
      return false;
    } finally {
      if (conn) {
        conn.release();
      }
    }
  }

  // In-memory fallback tracking
  updateMemoryProcesses();
  return true;
}

// Tenant-scoped, latest historical collector evidence; no process inference.
export async function getSoftwareInventoryRows(tenantId, limit, offset) {
  if (typeof tenantId !== 'string' || !tenantId.trim() || tenantId.length > 36 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 501 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) {
    throw Error('INVALID_SOFTWARE_INVENTORY_SCOPE');
  }
  if (!isMysqlConnected() || !pool?.query) {
    if (process.env.NODE_ENV !== 'test') throw Error('SOFTWARE_INVENTORY_DATABASE_UNAVAILABLE');
    const devices = await getDevices({tenant_id:tenantId});
    return devices.slice(offset,offset+limit).map(d=>({device_id:String(d.id),tenant_id:d.tenant_id,hostname:d.hostname,agent_token_revoked:d.agent_token_revoked??0,event_id:null}));
  }
  const observedPool=pool;
  const [rows]=await observedPool.query(SOFTWARE_INVENTORY_SQL,[tenantId,limit,offset]);
  if(pool!==observedPool||!isMysqlConnected()||!Array.isArray(rows))throw Error('SOFTWARE_INVENTORY_UNCONFIRMED');
  return rows;
}

// Historical license activation evidence; no secret or process inference.
export async function getLicenseEvidenceRows(tenantId,limit,offset) {
  if(typeof tenantId!=='string'||!tenantId.trim()||tenantId.length>36||!Number.isSafeInteger(limit)||limit<1||limit>501||!Number.isSafeInteger(offset)||offset<0||offset>1000000)throw Error('INVALID_LICENSE_SCOPE');
  if(!isMysqlConnected()||!pool?.query){
    if(process.env.NODE_ENV!=='test')throw Error('LICENSE_EVIDENCE_DATABASE_UNAVAILABLE');
    const devices=await getDevices({tenant_id:tenantId});
    return devices.slice(offset,offset+limit).map(d=>({device_id:String(d.id),tenant_id:d.tenant_id,hostname:d.hostname,agent_token_revoked:d.agent_token_revoked??0,event_id:null}));
  }
  const observedPool=pool;
  const [rows]=await observedPool.query(LICENSE_EVIDENCE_SQL,[tenantId,limit,offset]);
  if(pool!==observedPool||!isMysqlConnected()||!Array.isArray(rows))throw Error('LICENSE_EVIDENCE_UNCONFIRMED');
  return rows;
}

// Page of tenant-scoped historical collector reports. Never serve a deployed memory fallback.
export async function getFleetEvidenceRows(tenant,limit,offset) {
  if(typeof tenant!=='string'||!tenant.trim()||tenant.length>36||!Number.isSafeInteger(limit)||limit<1||limit>51||!Number.isSafeInteger(offset)||offset<0||offset>1000000)throw Error('INVALID_FLEET_SCOPE');
  if(!isMysqlConnected()||!pool?.query){
    if(process.env.NODE_ENV!=='test')throw Error('FLEET_DATABASE_UNAVAILABLE');
    return (await getDevices({tenant_id:tenant})).slice(offset,offset+limit).map(d=>({device_id:String(d.id),tenant_id:d.tenant_id,hostname:d.hostname,last_seen_at:d.last_seen_at??null,agent_token_revoked:d.agent_token_revoked??0}));
  }
  const observed=pool;
  const [rows]=await observed.query(FLEET_EVIDENCE_SQL,[tenant,limit,offset]);
  if(observed!==pool||!isMysqlConnected()||!Array.isArray(rows))throw Error('FLEET_UNCONFIRMED');
  return rows;
}

export async function getDeviceProcesses(deviceId) {
  const rows = await executeQuery(
    'SELECT * FROM device_processes WHERE device_id = ? ORDER BY cpu_pct DESC LIMIT 100',
    [String(deviceId)]
  );
  if (process.env.NODE_ENV !== 'test') {
    // Persistent DB is the only production authority; never export a stale
    // in-process snapshot after MySQL has no corresponding rows.
    return Array.isArray(rows) ? rows : [];
  }
  if (rows && rows.length > 0) return rows;
  return memProcesses.filter(p => p.device_id === String(deviceId));
}

// ---------------- COMMANDS ----------------
// The database is the authority for remote command dispatch. Never mark an
// uncommitted command accepted or retain a shadow queue in production.
export async function queueCommandInDb(cmd, credential = undefined) {
  try {
    const cmdId = cmd.id ? String(cmd.id) : crypto.randomUUID();
    cmd.id = cmdId;
    const payload = typeof cmd.payload === 'string'
      ? JSON.parse(cmd.payload || '{}') : (cmd.payload || {});
    const memCmd = {
      id: cmdId,
      device_id: String(cmd.device_id || cmd.agent_id),
      agent_id: String(cmd.device_id || cmd.agent_id),
      hostname: cmd.hostname || null,
      command_type: cmd.kind || cmd.command_type,
      kind: cmd.kind || cmd.command_type,
      payload,
      hmac_signature: cmd.hmac_signature || null,
      signed_content: cmd.signed_content || null,
      status: (cmd.status || 'pending').toLowerCase(),
      dispatched_by: cmd.dispatched_by || 'ADMIN',
      dispatched_at: new Date()
    };
    const sql = `
      INSERT INTO command_queue (
        id, device_id, hostname, command_type, payload, hmac_signature, signed_content, status, dispatched_by, dispatched_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
    `;
    const result = await executeCredentialBoundCommandWrite(memCmd.device_id, credential, sql, [
      cmdId, memCmd.device_id, memCmd.hostname,
      memCmd.command_type, JSON.stringify(payload),
      memCmd.hmac_signature, memCmd.signed_content,
      memCmd.status.toUpperCase(), memCmd.dispatched_by
    ]);
    if (result?.affectedRows !== 1) throw new Error('COMMAND_QUEUE_INSERT_NOT_COMMITTED');
    if (process.env.NODE_ENV === 'test') memCommands.push(memCmd);
    return true;
  } catch (err) {
    // No client-supplied command payload, script name, or SQL credentials in logs.
    console.error('queueCommandInDb failed:', err.code || 'COMMAND_QUEUE_INSERT_FAILED');
    if (process.env.NODE_ENV !== 'test' || credential !== undefined) throw err;
    return false;
  }
}

export async function getCommands(filters = {}) {
  // command_queue has no tenant_id. Anchor portal queries to the owning
  // device row instead of trusting missing tenant labels on queue records.
  const tenantScoped = Boolean(filters.tenant_id);
  let sql = tenantScoped
    ? 'SELECT cq.* FROM command_queue cq INNER JOIN devices d ON d.id = cq.device_id'
    : 'SELECT * FROM command_queue';
  const pfx = tenantScoped ? 'cq.' : '';
  const conditions = [];
  const params = [];
  if (tenantScoped) {
    conditions.push('d.tenant_id = ?');
    params.push(filters.tenant_id);
  }
  if (filters.status) {
    conditions.push(pfx + 'status = ?');
    params.push(String(filters.status).toUpperCase());
  }
  if (filters.device_id) {
    conditions.push(pfx + 'device_id = ?');
    params.push(String(filters.device_id));
  }
  if (filters.hostname) {
    conditions.push(pfx + 'hostname = ?');
    params.push(String(filters.hostname));
  }
  if (conditions.length > 0) {
    sql += ` WHERE ${conditions.join(' AND ')}`;
  }
  sql += tenantScoped ? ' ORDER BY cq.dispatched_at DESC' : ' ORDER BY dispatched_at DESC';

  const rows = await executeQuery(sql, params);
  // Empty production SQL results are authoritative; no in-memory fallback.
  if (rows && (rows.length > 0 || process.env.NODE_ENV !== 'test')) {
    return rows.map(r => ({
      ...r,
      agent_id: r.device_id,
      kind: r.command_type,
      payload: typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload || {}),
      result: { output: r.stdout || '', stderr: r.stderr || '', exit_code: r.exit_code }
    }));
  }

  let filtered = [...memCommands];
  if (filters.status) {
    filtered = filtered.filter(c => c.status.toLowerCase() === String(filters.status).toLowerCase());
  }
  if (filters.device_id) {
    filtered = filtered.filter(c => String(c.device_id) === String(filters.device_id));
  }
  if (filters.hostname) {
    filtered = filtered.filter(c => c.hostname && c.hostname.toLowerCase() === String(filters.hostname).toLowerCase());
  }
  if (filters.tenant_id) {
    const allowed = new Set(memDevices.filter(d =>
      String(d.tenant_id) === String(filters.tenant_id)).map(d => String(d.id)));
    filtered = filtered.filter(c => allowed.has(String(c.device_id)));
  }
  return filtered;
}

export async function getCommandById(id) {
  const c = process.env.NODE_ENV !== 'test' ? null :
    memCommands.find(x => String(x.id) === String(id));
  if (c) {
    return {
      ...c,
      agent_id: c.device_id,
      kind: c.command_type,
      payload: typeof c.payload === 'string' ? JSON.parse(c.payload || '{}') : (c.payload || {}),
      result: c.result || { output: c.stdout || '', stderr: c.stderr || '', exit_code: c.exit_code || 0 }
    };
  }
  const rows = await executeQuery('SELECT * FROM command_queue WHERE id = ? LIMIT 1', [String(id)]);
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    ...r,
    agent_id: r.device_id,
    kind: r.command_type,
    payload: typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload || {}),
    result: { output: r.stdout || '', stderr: r.stderr || '', exit_code: r.exit_code }
  };
}

export async function getPendingCommandsForDevice(deviceId, limit = 50) {
  const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 50, 500));
  const rows = await executeQuery(
    "SELECT * FROM command_queue WHERE device_id = ? AND status = 'PENDING' ORDER BY dispatched_at ASC LIMIT ?",
    [String(deviceId), safeLimit]
  );
  if (rows && rows.length > 0) {
    return rows.map(r => ({
      ...r,
      agent_id: r.device_id,
      kind: r.command_type,
      payload: typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload || {})
    }));
  }
  if (process.env.NODE_ENV !== 'test') return [];
  const memResults = memCommands.filter(c => 
    (String(c.device_id).toLowerCase() === String(deviceId).toLowerCase() || 
     (c.hostname && String(c.hostname).toLowerCase() === String(deviceId).toLowerCase())) &&
    (c.status === 'pending' || c.status === 'PENDING')
  ).slice(0, safeLimit);
  return memResults.map(r => ({
    ...r,
    agent_id: r.device_id,
    kind: r.command_type,
    payload: typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload || {})
  }));
}

// Atomic compare-and-swap: concurrent agent polls may observe the same
// pending command, but only ONE can claim it for an enrolled device.
// No automatic expiry/replay: destructive operations need human review when
// the result is lost; the endpoint agent's local dedup is defense in depth.
// Serialize command mutations with administrative revocation using the
// same persistent device row lock. Authentication before entering the
// database is not sufficient: the credential may have changed meanwhile.
// Only explicit historical test fixtures may omit the credential argument.
async function executeCredentialBoundCommandWrite(owner, credential, sql, params) {
  if (process.env.NODE_ENV === 'test' && credential === undefined) return executeQuery(sql, params);
  if (!owner || typeof credential?.tenantId !== 'string' || !credential.tenantId ||
      typeof credential?.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(credential.tokenHash)) {
    throw new Error('COMMAND_CREDENTIAL_CHANGED');
  }
  if (!isMysqlConnected() || !pool?.getConnection) throw new Error('COMMAND_CREDENTIAL_DATABASE_UNAVAILABLE');
  const conn = guardTransactionConnection(await pool.getConnection());
  let committed = false;
  let discard = false;
  try {
    await conn.beginTransaction();
    const [rows] = await conn.query(
      'SELECT id, tenant_id, device_token_hash, agent_token_revoked FROM devices WHERE id = ? AND tenant_id = ? FOR UPDATE',
      [String(owner), credential.tenantId]);
    const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!row || String(row.id) !== String(owner) || row.tenant_id !== credential.tenantId ||
        row.device_token_hash !== credential.tokenHash ||
        ![false, 0, '0'].includes(row.agent_token_revoked)) {
      throw new Error('COMMAND_CREDENTIAL_CHANGED');
    }
    const [updated] = await conn.query(sql, params);
    await conn.commit();
    committed = true;
    return updated;
  } finally {
    if (!committed) {
      try { await conn.rollback(); }
      catch (_) { discard = true; if (typeof conn.destroy === 'function') conn.destroy(); }
    }
    if (!discard) conn.release();
  }
}

// Heartbeat is a liveness mutation, not proof of successful recovery.
export async function recordCredentialBoundHeartbeat(deviceId, credential) {
  if (!credential) throw new Error('COMMAND_CREDENTIAL_CHANGED');
  await executeCredentialBoundCommandWrite(deviceId, credential,
    "UPDATE devices SET status = 'online', last_seen_at = NOW(3) WHERE id = ? AND tenant_id = ?",
    [String(deviceId), credential.tenantId]);
  invalidateDeviceCache(deviceId);
  await cacheDel('cache:devices:list');
}

export async function markCommandPickedUp(id, deviceId = null, credential = undefined) {
  const c = process.env.NODE_ENV !== 'test' ? null :
    memCommands.find(x => String(x.id) === String(id));
  const owner = deviceId || c?.device_id;
  if (!owner) return false;
  const updated = await executeCredentialBoundCommandWrite(owner, credential,
    "UPDATE command_queue SET status = 'IN_PROGRESS', picked_up_at = NOW(3) " +
    "WHERE id = ? AND device_id = ? AND status = 'PENDING'",
    [String(id), String(owner)]
  );
  if (updated?.affectedRows !== 1) return false;
  if (c) {
    c.status = 'in_progress';
    c.picked_up_at = new Date();
  }
  return true;
}

// Only the enrolled owning agent can commit a result, once, after a successful
// claim. Duplicate, pre-poll, or stale reports MUST NOT overwrite final history.
export async function completeCommandInDb(cmdId, status, stdout, stderr, exitCode, deviceId = null, credential = undefined) {
  if (!['completed', 'failed'].includes(status)) return false;
  const c = process.env.NODE_ENV !== 'test' ? null :
    memCommands.find(x => String(x.id) === String(cmdId));
  const owner = deviceId || c?.device_id;
  if (!owner) return false;
  try {
    const sql = `
      UPDATE command_queue
      SET status = ?, stdout = ?, stderr = ?, exit_code = ?, executed_at = NOW(3), completed_at = NOW(3)
      WHERE id = ? AND device_id = ? AND status = 'IN_PROGRESS'
    `;
    const updated = await executeCredentialBoundCommandWrite(owner, credential, sql, [
      status.toUpperCase(), stdout, stderr, exitCode, String(cmdId), String(owner)
    ]);
    if (updated?.affectedRows !== 1) return false;
    if (c) {
      c.status = status;
      c.stdout = stdout || '';
      c.stderr = stderr || '';
      c.exit_code = exitCode !== undefined ? exitCode : 0;
      c.completed_at = new Date();
      c.result = { output: c.stdout, stderr: c.stderr, exit_code: c.exit_code };
    }
    return true;
  } catch (err) {
    console.error('completeCommandInDb failed:', err.code || 'COMMAND_RESULT_WRITE_FAILED');
    if (process.env.NODE_ENV !== 'test' || credential !== undefined) throw err;
    return false;
  }
}

// Read-only exact receipt for a previously committed terminal command. A
// collation-insensitive SQL string comparison would allow changed output;
// compare the persisted UTF-8-decoded values byte-for-byte in JavaScript.
// Never acknowledge from a non-test process's demonstration datastore.
export async function getExactCommandResultReceipt(cmdId, deviceId, status, stdout, stderr, exitCode) {
  if (!cmdId || !deviceId || !['completed', 'failed'].includes(status)) return null;
  let rows;
  if (isMysqlConnected()) {
    [rows] = await pool.query(
      'SELECT id, device_id, status, stdout, stderr, exit_code, completed_at FROM command_queue WHERE id = ? AND device_id = ? LIMIT 1',
      [String(cmdId), String(deviceId)]
    );
  } else if (process.env.NODE_ENV === 'test') {
    rows = memCommands.filter(c => String(c.id) === String(cmdId) &&
      String(c.device_id) === String(deviceId));
  } else {
    throw new Error('COMMAND_RESULT_RECEIPT_DATABASE_UNAVAILABLE');
  }
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const row = rows[0];
  if (String(row.id) !== String(cmdId) || String(row.device_id) !== String(deviceId) ||
      String(row.status).toLowerCase() !== status ||
      typeof row.stdout !== 'string' || row.stdout !== stdout ||
      typeof row.stderr !== 'string' || row.stderr !== stderr ||
      row.exit_code == null || Number(row.exit_code) !== exitCode ||
      !row.completed_at) return null;
  const completed = new Date(row.completed_at);
  if (!Number.isFinite(completed.getTime())) return null;
  return { id: String(row.id), status, completed_at: completed.toISOString() };
}

// ---------------- ALERTS ----------------
export async function getAlerts(filters = {}) {
  let sql = 'SELECT * FROM alerts';
  const conditions = [];
  const params = [];
  if (filters.status) {
    conditions.push('status = ?');
    params.push(filters.status);
  }
  if (filters.severity) {
    conditions.push('severity = ?');
    params.push(filters.severity);
  }
  if (filters.tenant_id) {
    conditions.push('tenant_id = ?');
    params.push(filters.tenant_id);
  }
  if (conditions.length > 0) {
    sql += ` WHERE ${conditions.join(' AND ')}`;
  }
  sql += ' ORDER BY created_at DESC';

  const rows = await executeQuery(sql, params);
  return rows.map(r => ({
    ...r,
    agent_id: r.device_id,
    rule: r.rule_name
  }));
}

export async function getAlertById(id) {
  const rows = await executeQuery('SELECT * FROM alerts WHERE id = ? LIMIT 1', [id]);
  if (!rows[0]) return null;
  const r = rows[0];
  return { ...r, agent_id: r.device_id, rule: r.rule_name };
}

export async function createAlert(alt, notifications = []) {
  if (process.env.NODE_ENV !== 'test' && !alt?.tenant_id) {
    throw new Error('TENANT_REQUIRED');
  }
  const sql = `
    INSERT INTO alerts (tenant_id, device_id, agent_id, hostname, rule, rule_name, severity, message, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
  `;
  const values = [
    alt.tenant_id || '00000000-0000-0000-0000-000000000001',
    String(alt.device_id || alt.agent_id || ''),
    alt.agent_id || null, alt.hostname || 'Unknown',
    alt.rule || alt.rule_name || 'System Alert',
    alt.rule_name || alt.rule || 'System Alert',
    alt.severity || 'warning', alt.message || '', alt.status || 'open'
  ];
  const jobs = Array.isArray(notifications) ? notifications : [];
  for (const job of jobs) {
    if (!['webhook', 'email'].includes(job?.channel) ||
        !job?.event || typeof job.event !== 'object' || Array.isArray(job.event) ||
        !/^[0-9a-f]{64}$/.test(String(job.destination_hash || ''))) {
      throw new Error('INVALID_NOTIFICATION_CHANNEL');
    }
  }
  let res;
  if (process.env.NODE_ENV !== 'test' && jobs.length) {
    if (!isMysqlConnected() || !pool?.getConnection) throw new Error('OUTBOX_DATABASE_UNAVAILABLE');
    const conn = guardTransactionConnection(await pool.getConnection());
    try {
      await conn.beginTransaction();
      [res] = await conn.query(sql, values);
      for (const job of jobs) {
        await conn.query(
          'INSERT IGNORE INTO notification_outbox (tenant_id, alert_id, channel, destination_hash, payload_json) VALUES (?, ?, ?, ?, ?)',
          [values[0], res.insertId, job.channel, job.destination_hash, JSON.stringify(job.event)]
        );
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  } else {
    // Retain development fixture behavior, but still exercise enqueue SQL.
    res = await executeQuery(sql, values);
    for (const job of jobs) {
      await executeQuery(
        'INSERT IGNORE INTO notification_outbox (tenant_id, alert_id, channel, destination_hash, payload_json) VALUES (?, ?, ?, ?, ?)',
        [values[0], res.insertId, job.channel, job.destination_hash, JSON.stringify(job.event)]
      );
    }
  }
  const alertObj = {
    id: res.insertId,
    tenant_id: alt.tenant_id || '00000000-0000-0000-0000-000000000001',
    device_id: String(alt.device_id || alt.agent_id || ''),
    agent_id: alt.agent_id || null,
    hostname: alt.hostname || 'Unknown',
    rule: alt.rule || alt.rule_name || 'System Alert',
    rule_name: alt.rule_name || alt.rule || 'System Alert',
    severity: alt.severity || 'warning',
    message: alt.message || '',
    status: alt.status || 'open',
    created_at: new Date()
  };
  memAlerts.push(alertObj);
  return alertObj;
}

// Durable multi-worker queue: atomic MySQL claim and lease-token guarded writes.
// Concurrent PM2 workers cannot claim the same PENDING row at the same time.
export async function claimNotificationOutbox(batchSize = 20) {
  const limit = Math.min(50, Math.max(1, Math.floor(Number(batchSize) || 20)));
  const lease = crypto.randomUUID();
  await executeQuery(
    "UPDATE notification_outbox SET status = 'DEAD', lease_token = NULL, lease_expires_at = NULL, last_error = 'LEASE_EXPIRED' " +
    "WHERE status = 'PROCESSING' AND attempts >= 5 AND lease_expires_at <= UTC_TIMESTAMP(3)"
  );
  const claimed = await executeQuery(
    "UPDATE notification_outbox SET status = 'PROCESSING', lease_token = ?, attempts = attempts + 1, " +
    "lease_expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 300 SECOND) " +
    "WHERE attempts < 5 AND ((status = 'PENDING' AND available_at <= UTC_TIMESTAMP(3)) " +
    "OR (status = 'PROCESSING' AND lease_expires_at <= UTC_TIMESTAMP(3))) " +
    "ORDER BY id ASC LIMIT ?",
    [lease, limit]
  );
  if (!claimed?.affectedRows) return [];
  return executeQuery(
    "SELECT * FROM notification_outbox WHERE lease_token = ? AND status = 'PROCESSING' AND lease_expires_at > UTC_TIMESTAMP(3) ORDER BY id ASC",
    [lease]
  );
}

// Renew only the exact current, unexpired claim immediately before delivery.
export async function renewNotificationOutboxLease(row) {
  const params=outboxLeaseParameters(row);
  if(!isMysqlConnected())throw Error('OUTBOX_DATABASE_UNAVAILABLE');
  const result=await executeQuery(
    "UPDATE notification_outbox SET lease_expires_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL 300 SECOND) " +
    "WHERE id = ? AND tenant_id = ? AND lease_token = ? AND attempts = ? AND channel = ? " +
    "AND status = 'PROCESSING' AND lease_expires_at > UTC_TIMESTAMP(3)",params);
  return confirmedLeaseRenewal(result);
}

export async function finishNotificationOutbox(id, lease, status) {
  if (!['DELIVERED', 'SKIPPED'].includes(status) || !id || !lease) {
    throw new Error('INVALID_OUTBOX_COMPLETION');
  }
  const result = await executeQuery(
    "UPDATE notification_outbox SET status = ?, lease_token = NULL, lease_expires_at = NULL, last_error = NULL " +
    "WHERE id = ? AND lease_token = ? AND status = 'PROCESSING' AND lease_expires_at > UTC_TIMESTAMP(3)",
    [status, id, lease]
  );
  return result?.affectedRows === 1;
}

export async function retryNotificationOutbox(row, code = 'DELIVERY_FAILED') {
  if (!row?.id || !row?.lease_token) throw new Error('OUTBOX_LEASE_REQUIRED');
  const attempts = row.attempts;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 5) throw new Error('INVALID_OUTBOX_ATTEMPTS');
  const safe = typeof code === 'string' && code.length <= 64 && /^[A-Z0-9_]+$/.test(code) && !/\s/.test(code) ? code : 'DELIVERY_FAILED';
  const delay = Math.min(3600, 15 * (2 ** Math.min(10, attempts - 1)));
  const updated = await executeQuery(
    "UPDATE notification_outbox SET status = ?, lease_token = NULL, lease_expires_at = NULL, " +
    "available_at = DATE_ADD(UTC_TIMESTAMP(3), INTERVAL ? SECOND), last_error = ? " +
    "WHERE id = ? AND lease_token = ? AND status = 'PROCESSING' AND lease_expires_at > UTC_TIMESTAMP(3)",
    [attempts >= 5 ? 'DEAD' : 'PENDING', delay, safe, row.id, row.lease_token]
  );
  return updated?.affectedRows === 1;
}

export async function getTenantOutboxStatus(tenantId) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  const rows = await executeQuery(
    'SELECT channel, status, COUNT(*) AS total FROM notification_outbox ' +
    'WHERE tenant_id = ? GROUP BY channel, status',
    [tenantId]
  );
  return rows.map(row => ({ channel: row.channel, status: row.status, total: Number(row.total) }));
}

export async function pruneNotificationOutbox() {
  const deleted = await executeQuery(
    "DELETE FROM notification_outbox WHERE status IN ('DELIVERED','SKIPPED','DEAD') " +
    "AND updated_at < DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 30 DAY)"
  );
  return deleted?.affectedRows || 0;
}

export async function updateAlert(id, updates) {
  const idx = memAlerts.findIndex(a => a.id === id || String(a.id) === String(id));
  if (idx >= 0) {
    memAlerts[idx] = { ...memAlerts[idx], ...updates };
  }
  const fields = [];
  const params = [];
  if (updates.status) { fields.push('status = ?'); params.push(updates.status); }
  if (updates.message) { fields.push('message = ?'); params.push(updates.message); }
  if (updates.status === 'resolved') { fields.push('resolved_at = NOW(3)'); }
  if (fields.length === 0) return false;
  params.push(id);
  await executeQuery(`UPDATE alerts SET ${fields.join(', ')} WHERE id = ?`, params);
  return true;
}

export async function resolveAlert(id) {
  const idx = memAlerts.findIndex(a => a.id === id || String(a.id) === String(id));
  if (idx >= 0) {
    memAlerts[idx].status = 'resolved';
    memAlerts[idx].resolved_at = new Date();
  }
  await executeQuery("UPDATE alerts SET status = 'resolved', resolved_at = NOW(3) WHERE id = ?", [id]);
  return true;
}

// ---------------- ALERT RULES ----------------
let alertRulesCache = null;
let alertRulesCacheExpires = 0;

export function invalidateAlertRulesCache() {
  alertRulesCache = null;
  alertRulesCacheExpires = 0;
}

export async function getAlertRules() {
  const now = Date.now();
  // Only explicit test fixtures may reuse local rule state. Deployed replicas
  // read the authoritative SQL rules on every call.
  if (process.env.NODE_ENV === 'test' && alertRulesCache && now < alertRulesCacheExpires) {
    return alertRulesCache;
  }
  const rows = await executeQuery('SELECT * FROM alert_rules ORDER BY created_at ASC');
  const rules = rows.map(r => ({
    ...r,
    enabled: r.enabled === true || r.enabled === 1,
    condition: r.condition_json ? (typeof r.condition_json === 'string' ? JSON.parse(r.condition_json) : r.condition_json) : { threshold_gb: r.threshold, memory_pct: r.threshold, cpu_pct: r.threshold }
  }));
  if (process.env.NODE_ENV === 'test') {
    alertRulesCache = rules;
    alertRulesCacheExpires = now + 30000;
  }
  return rules;
}

export async function getAlertRuleById(id) {
  const rows = await executeQuery('SELECT * FROM alert_rules WHERE id = ? LIMIT 1', [id]);
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    ...r,
    enabled: r.enabled === true || r.enabled === 1,
    condition: r.condition_json ? (typeof r.condition_json === 'string' ? JSON.parse(r.condition_json) : r.condition_json) : { threshold: r.threshold }
  };
}

export async function getAlertRuleByName(name) {
  const rows = await executeQuery('SELECT * FROM alert_rules WHERE name = ? LIMIT 1', [name]);
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    ...r,
    enabled: r.enabled === true || r.enabled === 1,
    condition: r.condition_json ? (typeof r.condition_json === 'string' ? JSON.parse(r.condition_json) : r.condition_json) : { threshold: r.threshold }
  };
}

export async function createAlertRule(rule) {
  if (rule.enabled !== undefined && typeof rule.enabled !== 'boolean') throw new Error('INVALID_ALERT_RULE_ENABLED');
  const ruleId = rule.id || `rule-${crypto.randomUUID()}`;
  const sql = `
    INSERT INTO alert_rules (id, tenant_id, name, description, metric, condition_op, threshold, duration_mins, severity, enabled, condition_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
  `;
  await executeQuery(sql, [
    ruleId,
    rule.tenant_id || '00000000-0000-0000-0000-000000000001',
    rule.name,
    rule.description || '',
    rule.metric || 'cpu',
    rule.condition_op || '>=',
    rule.threshold ?? 80,
    rule.duration_mins || 5,
    rule.severity || 'warning',
    rule.enabled !== false ? 1 : 0,
    JSON.stringify(rule.condition || {})
  ]);
  if (!isMysqlConnected() && process.env.NODE_ENV === 'test') {
    // Test-only data store must mirror MySQL writes so tenant ownership can
    // be checked in subsequent read/update/delete requests.
    memAlertRules.push({ ...rule, id: ruleId,
      tenant_id: rule.tenant_id || '00000000-0000-0000-0000-000000000001',
      enabled: rule.enabled !== false });
  }
  invalidateAlertRulesCache();
  return { id: ruleId, ...rule };
}

export async function updateAlertRule(id, updates) {
  if (updates.enabled !== undefined && typeof updates.enabled !== 'boolean') throw new Error('INVALID_ALERT_RULE_ENABLED');
  const fields = [];
  const params = [];
  if (updates.name !== undefined) { fields.push('name = ?'); params.push(updates.name); }
  if (updates.description !== undefined) { fields.push('description = ?'); params.push(updates.description); }
  if (updates.metric !== undefined) { fields.push('metric = ?'); params.push(updates.metric); }
  if (updates.condition_op !== undefined) { fields.push('condition_op = ?'); params.push(updates.condition_op); }
  if (updates.threshold !== undefined) { fields.push('threshold = ?'); params.push(updates.threshold); }
  if (updates.duration_mins !== undefined) { fields.push('duration_mins = ?'); params.push(updates.duration_mins); }
  if (updates.severity !== undefined) { fields.push('severity = ?'); params.push(updates.severity); }
  if (updates.enabled !== undefined) { fields.push('enabled = ?'); params.push(updates.enabled ? 1 : 0); }
  if (updates.condition !== undefined) { fields.push('condition_json = ?'); params.push(JSON.stringify(updates.condition)); }
  if (fields.length === 0) return false;
  params.push(id);
  await executeQuery(`UPDATE alert_rules SET ${fields.join(', ')} WHERE id = ?`, params);
  if (!isMysqlConnected() && process.env.NODE_ENV === 'test') {
    const fixture = memAlertRules.find(r => String(r.id) === String(id));
    if (fixture) Object.assign(fixture, updates);
  }
  invalidateAlertRulesCache();
  return true;
}

export async function deleteAlertRule(id) {
  await executeQuery('DELETE FROM alert_rules WHERE id = ?', [id]);
  if (!isMysqlConnected() && process.env.NODE_ENV === 'test') {
    const idx = memAlertRules.findIndex(r => String(r.id) === String(id));
    if (idx >= 0) memAlertRules.splice(idx, 1);
  }
  invalidateAlertRulesCache();
  return true;
}

// ---------------- GROUPS ----------------
export async function getGroups(tenantId = null) {
  return tenantId
    ? executeQuery('SELECT * FROM groups WHERE tenant_id = ? ORDER BY created_at ASC', [tenantId])
    : executeQuery('SELECT * FROM groups ORDER BY created_at ASC');
}

export async function getGroupById(id) {
  const rows = await executeQuery('SELECT * FROM groups WHERE id = ? LIMIT 1', [id]);
  return rows[0] || null;
}

export async function createGroup(grp) {
  const grpId = grp.id || `grp-${crypto.randomUUID()}`;
  const sql = `
    INSERT INTO groups (id, tenant_id, name, description, member_count, policy_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NOW(3))
  `;
  await executeQuery(sql, [
    grpId,
    grp.tenant_id || '00000000-0000-0000-0000-000000000001',
    grp.name,
    grp.description || '',
    grp.member_count || 0,
    grp.policy_id || null
  ]);
  return { id: grpId, ...grp };
}

export async function updateGroup(id, updates) {
  const fields = [];
  const params = [];
  if (updates.name !== undefined) { fields.push('name = ?'); params.push(updates.name); }
  if (updates.description !== undefined) { fields.push('description = ?'); params.push(updates.description); }
  if (updates.member_count !== undefined) { fields.push('member_count = ?'); params.push(updates.member_count); }
  if (updates.policy_id !== undefined) { fields.push('policy_id = ?'); params.push(updates.policy_id); }
  if (fields.length === 0) return false;
  params.push(id);
  await executeQuery(`UPDATE groups SET ${fields.join(', ')}, updated_at = NOW(3) WHERE id = ?`, params);
  return true;
}

export async function deleteGroup(id) {
  await executeQuery('DELETE FROM groups WHERE id = ?', [id]);
  return true;
}

// ---------------- POLICIES ----------------
export async function getPolicies(tenantId = null) {
  const rows = tenantId
    ? await executeQuery('SELECT * FROM policies WHERE tenant_id = ? ORDER BY created_at ASC', [tenantId])
    : await executeQuery('SELECT * FROM policies ORDER BY created_at ASC');
  return rows.map(r => ({
    ...r,
    auto_update: Boolean(r.auto_update),
    maintenance_mode: Boolean(r.maintenance_mode)
  }));
}

export async function getPolicyById(id) {
  const rows = await executeQuery('SELECT * FROM policies WHERE id = ? LIMIT 1', [id]);
  if (!rows[0]) return null;
  return {
    ...rows[0],
    auto_update: Boolean(rows[0].auto_update),
    maintenance_mode: Boolean(rows[0].maintenance_mode)
  };
}

export async function createPolicy(pol) {
  const polId = pol.id || `pol-${crypto.randomUUID()}`;
  const sql = `
    INSERT INTO policies (id, tenant_id, name, checkin_interval_sec, auto_update, maintenance_mode, data_retention_days, config, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
  `;
  await executeQuery(sql, [
    polId,
    pol.tenant_id || '00000000-0000-0000-0000-000000000001',
    pol.name,
    pol.checkin_interval_sec || 30,
    pol.auto_update !== false ? 1 : 0,
    pol.maintenance_mode ? 1 : 0,
    pol.data_retention_days || 90,
    JSON.stringify(pol.config || {})
  ]);
  return { id: polId, ...pol };
}

export async function updatePolicy(id, updates) {
  const fields = [];
  const params = [];
  if (updates.name !== undefined) { fields.push('name = ?'); params.push(updates.name); }
  if (updates.checkin_interval_sec !== undefined) { fields.push('checkin_interval_sec = ?'); params.push(updates.checkin_interval_sec); }
  if (updates.auto_update !== undefined) { fields.push('auto_update = ?'); params.push(updates.auto_update ? 1 : 0); }
  if (updates.maintenance_mode !== undefined) { fields.push('maintenance_mode = ?'); params.push(updates.maintenance_mode ? 1 : 0); }
  if (updates.data_retention_days !== undefined) { fields.push('data_retention_days = ?'); params.push(updates.data_retention_days); }
  if (updates.config !== undefined) { fields.push('config = ?'); params.push(JSON.stringify(updates.config)); }
  if (fields.length === 0) return false;
  params.push(id);
  await executeQuery(`UPDATE policies SET ${fields.join(', ')}, updated_at = NOW(3) WHERE id = ?`, params);
  return true;
}

export async function deletePolicy(id) {
  await executeQuery('DELETE FROM policies WHERE id = ?', [id]);
  return true;
}

// ---------------- MSI PACKAGES & BOOTSTRAP TOKENS ----------------
export async function getMsiPackages(tenantId) {
  // A package inventory may contain historical plaintext bootstrap credentials.
  // Require an explicit tenant and project ONLY non-sensitive columns, even
  // when an older production DB still has a populated bootstrap_token field.
  if (typeof tenantId !== 'string' || !tenantId.trim()) {
    throw new Error('Tenant scope is required to list MSI packages');
  }
  const rows = await executeQuery(
    'SELECT id, tenant_id, package_name, version, token_expires_at, used, ' +
    'created_by, download_url, file_hash_sha256, downloads_count, created_at ' +
    'FROM msi_packages WHERE tenant_id = ? ORDER BY created_at DESC',
    [tenantId]
  );
  return rows.map(r => ({
    id: r.id, tenant_id: r.tenant_id, package_name: r.package_name,
    version: r.version, token_expires_at: r.token_expires_at,
    used: Boolean(r.used), created_by: r.created_by,
    download_url: r.download_url, file_hash_sha256: r.file_hash_sha256,
    downloads_count: r.downloads_count, created_at: r.created_at
  }));
}

export async function getMsiPackageById(id, tenantId) {
  if (typeof tenantId !== 'string' || !tenantId.trim()) {
    throw new Error('Tenant scope is required to access an MSI package');
  }
  const rows = await executeQuery(
    'SELECT id, tenant_id, package_name, version, file_path, used, file_hash_sha256 ' +
    'FROM msi_packages WHERE id = ? AND tenant_id = ? LIMIT 1',
    [id, tenantId]
  );
  if (!rows[0]) return null;
  return { ...rows[0], used: Boolean(rows[0].used) };
}

export async function getMsiPackageByTokenHash(hash) {
  const rows = await executeQuery(
    'SELECT * FROM msi_packages WHERE bootstrap_token_hash = ? LIMIT 1',
    [hash]
  );
  if (!rows[0]) return null;
  return { ...rows[0], used: Boolean(rows[0].used) };
}

export async function createMsiPackage(pkg) {
  const pkgId = pkg.id || crypto.randomUUID();
  pkg.id = pkgId;
  const pkgRecord = {
    id: pkgId,
    tenant_id: pkg.tenant_id || '00000000-0000-0000-0000-000000000001',
    package_name: pkg.package_name,
    version: pkg.version || '1.0.0',
    bootstrap_token: null, // Never persist plaintext enrollment tokens.
    bootstrap_token_hash: pkg.bootstrap_token_hash || null,
    token_expires_at: pkg.token_expires_at ? new Date(pkg.token_expires_at) : new Date(Date.now() + 86400000),
    used: pkg.used ? 1 : 0,
    created_by: pkg.created_by || 'ADMIN',
    file_path: pkg.file_path || null,
    download_url: pkg.download_url || null,
    file_hash_sha256: pkg.file_hash_sha256 || null,
    downloads_count: pkg.downloads_count || 0,
    created_at: new Date()
  };
  memMsiPackages.push(pkgRecord);

  const sql = `
    INSERT INTO msi_packages (
      id, tenant_id, package_name, version, bootstrap_token, bootstrap_token_hash,
      token_expires_at, used, created_by, file_path, download_url, file_hash_sha256,
      downloads_count, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
  `;
  await executeQuery(sql, [
    pkgId,
    pkg.tenant_id || '00000000-0000-0000-0000-000000000001',
    pkg.package_name,
    pkg.version || '1.0.0',
    null, // Legacy column retained for schema compatibility; plaintext is not stored.
    pkg.bootstrap_token_hash || null,
    pkg.token_expires_at ? new Date(pkg.token_expires_at) : new Date(Date.now() + 86400000),
    pkg.used ? 1 : 0,
    pkg.created_by || 'ADMIN',
    pkg.file_path || null,
    pkg.download_url || null,
    pkg.file_hash_sha256 || null,
    pkg.downloads_count || 0
  ]);
  return pkg;
}

export async function markMsiPackageUsed(id, hostname = null) {
  const p = memMsiPackages.find(x => x.id === id);
  if (p) {
    p.used = 1;
    p.used_at = new Date();
    p.used_by_device = hostname;
  }
  await executeQuery(
    'UPDATE msi_packages SET used = 1, used_at = NOW(3), used_by_device = ? WHERE id = ?',
    [hostname, id]
  );
  return true;
}

export async function incrementMsiDownloads(id) {
  const p = memMsiPackages.find(x => x.id === id);
  if (p) {
    p.downloads_count = (p.downloads_count || 0) + 1;
  }
  await executeQuery(
    'UPDATE msi_packages SET downloads_count = downloads_count + 1 WHERE id = ?',
    [id]
  );
  return true;
}

export async function isBootstrapTokenUsed(tokenOrHash) {
  const hash = tokenOrHash.length === 64 ? tokenOrHash : crypto.createHash('sha256').update(String(tokenOrHash).trim()).digest('hex');

  if (memBootstrapTokens.has(hash) || memBootstrapTokens.has(tokenOrHash)) {
    return true;
  }

  // Check used_bootstrap_tokens table
  const usedRows = await executeQuery(
    'SELECT id FROM used_bootstrap_tokens WHERE token_hash = ? LIMIT 1',
    [hash]
  );
  if (usedRows && usedRows.length > 0) return true;

  // Check msi_packages table
  const pkgRows = await executeQuery(
    'SELECT id FROM msi_packages WHERE (bootstrap_token = ? OR bootstrap_token_hash = ?) AND used = 1 LIMIT 1',
    [tokenOrHash, hash]
  );
  return Boolean(pkgRows && pkgRows.length > 0);
}

export async function markBootstrapTokenUsed(token, tokenHash, hostname, tenantId) {
  const expected = token
    ? crypto.createHash('sha256').update(String(token).trim()).digest('hex')
    : '';
  const hash = tokenHash || expected;
  // A caller must not be able to mark an unrelated hash as used while
  // redeeming a different bearer credential. Require canonical SHA-256.
  if (!/^[a-f0-9]{64}$/.test(String(hash)) || (expected && hash !== expected)) return false;

  if (memBootstrapTokens.has(hash) || (token && memBootstrapTokens.has(token))) {
    return false;
  }

  const memPkg = memMsiPackages.find(p => p.bootstrap_token === token || p.bootstrap_token_hash === hash);
  if (memPkg && memPkg.used) {
    return false;
  }

  try {
    await executeQuery(
      'INSERT INTO used_bootstrap_tokens (token_hash, token, device_hostname, tenant_id, used_at) VALUES (?, ?, ?, ?, NOW(3))',
      // Used-token history needs the hash, not the original bearer secret.
      [hash, null, hostname || null, tenantId || null]
    );
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY' || String(err.message).includes('Duplicate entry')) {
      return false;
    }
    throw err;
  }

  memBootstrapTokens.add(hash);

  // Clear the original plaintext secret as soon as the one-use credential
  // is redeemed. Historical used-token checks still work by hash.
  await executeQuery(
    'UPDATE msi_packages SET used = 1, used_at = NOW(3), used_by_device = ?, bootstrap_token = NULL WHERE bootstrap_token = ? OR bootstrap_token_hash = ?',
    [hostname, token, hash]
  );
  if (memPkg) {
    memPkg.used = 1;
    memPkg.used_at = new Date();
    memPkg.used_by_device = hostname;
    memPkg.bootstrap_token = null;
  }
  return true;
}

// ---------------- TICKETS ----------------
// New local helpdesk API uses a single observed pool and fails closed on rotation.
function localTicketStore(){
  if(process.env.NODE_ENV==='test'&&!isMysqlConnected())return createTicketStore(createTestTicketQuery(memTickets,memTicketNotes));
  const observed=pool;
  return createTicketStore(async(sql,args)=>{
    if(databaseStopping||!isMysqlConnected()||!observed?.query||pool!==observed)throw Error('TICKET_DATABASE_UNCONFIRMED');
    const [result]=await observed.query(sql,args);
    if(databaseStopping||!isMysqlConnected()||pool!==observed)throw Error('TICKET_DATABASE_UNCONFIRMED');
    return result;
  });
}
export async function getLocalTicketPage(tenant,page){return localTicketStore().page(tenant,page)}
export async function getLocalTicket(tenant,id){return localTicketStore().detail(tenant,id)}
export async function getLocalTicketNotes(tenant,id,page){return localTicketStore().notes(tenant,id,page)}
export async function addLocalTicketNote(tenant,id,actor,input){return localTicketStore().addNote(tenant,id,actor,input)}
export async function createLocalTicket(tenant,input,project){return localTicketStore().create(tenant,input,project)}
export async function changeLocalTicketStatus(tenant,id,input){return localTicketStore().transition(tenant,id,input)}

export async function getTickets(tenantId = null) {
  const rows = tenantId
    ? await executeQuery('SELECT * FROM tickets WHERE tenant_id = ? ORDER BY created_at DESC', [tenantId])
    : await executeQuery('SELECT * FROM tickets ORDER BY created_at DESC');
  return rows;
}

export async function getTicketById(id) {
  const rows = await executeQuery('SELECT * FROM tickets WHERE id = ? LIMIT 1', [id]);
  return rows[0] || null;
}

export async function createTicket(ticket) {
  const ticketId = ticket.id || `${ticket.project || 'ITSUP'}-${crypto.randomUUID()}`;
  ticket.id = ticketId;
  memTickets.push({
    id: ticketId,
    tenant_id: ticket.tenant_id || '00000000-0000-0000-0000-000000000001',
    system: ticket.system || 'Jira',
    title: ticket.title,
    status: ticket.status || 'Open',
    severity: ticket.severity || 'Medium',
    agent: ticket.agent || null,
    created_at: new Date()
  });
  const sql = `
    INSERT INTO tickets (id, tenant_id, system, title, status, severity, agent, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NOW(3))
  `;
  await executeQuery(sql, [
    ticketId,
    ticket.tenant_id || '00000000-0000-0000-0000-000000000001',
    ticket.system || 'Jira',
    ticket.title,
    ticket.status || 'Open',
    ticket.severity || 'Medium',
    ticket.agent || null
  ]);
  return ticket;
}

export async function updateTicket(id, updates) {
  const fields = [];
  const params = [];
  if (updates.status) { fields.push('status = ?'); params.push(updates.status); }
  if (updates.severity) { fields.push('severity = ?'); params.push(updates.severity); }
  if (updates.title) { fields.push('title = ?'); params.push(updates.title); }
  if (fields.length === 0) return false;
  params.push(id);
  await executeQuery(`UPDATE tickets SET ${fields.join(', ')}, updated_at = NOW(3) WHERE id = ?`, params);
  return true;
}

// ---------------- REMEDIATION POLICIES & LOGS ----------------
export async function getRemediationPolicies() {
  const rows = await executeQuery('SELECT * FROM remediation_policies ORDER BY id ASC');
  return rows.map(r => ({ ...r, enabled: Boolean(r.enabled) }));
}

export async function getRemediationPolicyById(id) {
  const rows = await executeQuery('SELECT * FROM remediation_policies WHERE id = ? LIMIT 1', [id]);
  if (!rows[0]) return null;
  return { ...rows[0], enabled: Boolean(rows[0].enabled) };
}

export async function getRemediationPolicyByActionType(actionType) {
  if (!actionType) return null;
  const rows = await executeQuery('SELECT * FROM remediation_policies WHERE action_type = ? LIMIT 1', [String(actionType)]);
  if (!rows[0]) return null;
  return { ...rows[0], enabled: Boolean(rows[0].enabled) };
}

// Per-tenant overrides never alter the shared operator-provided policy catalog.
export async function getTenantRemediationPolicies(tenantId) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  const [templates, overrides] = await Promise.all([
    getRemediationPolicies(),
    getSetting('tenant:' + tenantId + ':remediationPolicyOverrides', {})
  ]);
  return templates.map(template => ({
    ...template,
    enabled: typeof overrides?.[template.id] === 'boolean'
      ? overrides[template.id] : template.enabled
  }));
}

export async function getTenantRemediationPolicyByActionType(tenantId, actionType) {
  const policies = await getTenantRemediationPolicies(tenantId);
  return policies.find(policy => policy.action_type === actionType) || null;
}

export async function getTenantRemediationPolicyById(tenantId, policyId) {
  const policies = await getTenantRemediationPolicies(tenantId);
  return policies.find(policy => policy.id === policyId) || null;
}

export async function setTenantRemediationPolicyEnabled(tenantId, policyId, enabled) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  const template = await getRemediationPolicyById(policyId);
  if (!template) return null;
  const key = 'tenant:' + tenantId + ':remediationPolicyOverrides';
  const overrides = await getSetting(key, {});
  await setSetting(key, { ...(overrides || {}), [template.id]: enabled === true });
  return { ...template, enabled: enabled === true };
}

export async function createRemediationPolicy(pol) {
  const polId = pol.id || `rem-${crypto.randomUUID()}`;
  pol.id = polId;
  const sql = `
    INSERT INTO remediation_policies (id, name, description, enabled, trigger_condition, action_type, executions_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `;
  await executeQuery(sql, [
    polId,
    pol.name,
    pol.description || '',
    pol.enabled !== false ? 1 : 0,
    pol.trigger_condition || '',
    pol.action_type,
    pol.executions_count || 0
  ]);
  return pol;
}

export async function updateRemediationPolicy(id, updates) {
  const fields = [];
  const params = [];
  if (updates.name !== undefined) { fields.push('name = ?'); params.push(updates.name); }
  if (updates.description !== undefined) { fields.push('description = ?'); params.push(updates.description); }
  if (updates.enabled !== undefined) { fields.push('enabled = ?'); params.push(updates.enabled ? 1 : 0); }
  if (updates.trigger_condition !== undefined) { fields.push('trigger_condition = ?'); params.push(updates.trigger_condition); }
  if (updates.action_type !== undefined) { fields.push('action_type = ?'); params.push(updates.action_type); }
  if (updates.executions_count !== undefined) { fields.push('executions_count = ?'); params.push(updates.executions_count); }
  if (fields.length === 0) return false;
  params.push(id);
  await executeQuery(`UPDATE remediation_policies SET ${fields.join(', ')} WHERE id = ?`, params);
  return true;
}

export async function logRemediation(entry) {
  if (!entry?.tenant_id) throw new Error('TENANT_REQUIRED');
  const sql = `
    INSERT INTO remediation_logs (tenant_id, hostname, policy_name, action, status, executed_at)
    VALUES (?, ?, ?, ?, ?, NOW(3))
  `;
  const res = await executeQuery(sql, [
    entry.tenant_id, entry.hostname, entry.policy_name, entry.action,
    entry.status || 'pending'
  ]);
  const record = { id: res?.insertId || Date.now(), ...entry, executed_at: new Date() };
  // Legacy rows with no tenant remain quarantined; only new rows are owned.
  memRemediationLogs.push(record);
  return record;
}

export async function getRemediationLogs(limit = 100, tenantId) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  return executeQuery(
    'SELECT * FROM remediation_logs WHERE tenant_id = ? ORDER BY executed_at DESC LIMIT ?',
    [tenantId, limit]
  );
}

// ---------------- EVENTS ----------------
// Event ownership is persisted at ingest using authenticated device ID.
// Hostname joins are forbidden for tenant-facing reads; hostnames repeat.
export async function addEvent(event) {
  if (process.env.NODE_ENV !== 'test' &&
      (!event?.tenant_id || !event?.device_id)) {
    throw new Error('EVENT_DEVICE_TENANT_REQUIRED');
  }
  const payload = event.payload || {};
  const sanitized = event.sanitized !== false ? 1 : 0;
  const key = event.client_msg_id;
  if (key !== undefined && key !== null) {
    // Only authenticated tenant and device scope an event. A hostname is
    // never an authority or safe uniqueness key.
    if (!event.tenant_id || !event.device_id) {
      throw new Error('EVENT_DEVICE_TENANT_REQUIRED');
    }
    if (typeof key !== 'string' ||
        !/^[A-Za-z0-9][A-Za-z0-9:._-]{0,159}$/.test(key)) {
      throw new Error('EVENT_CLIENT_MSG_ID_INVALID');
    }
    const digest = crypto.createHash('sha256')
      .update(JSON.stringify([event.kind, sanitized, payload])).digest('hex');
    // FOUND_ROWS makes affectedRows=1 even on a duplicate no-op in mysql2.
    // Generate a per-attempt nonce and store it only for the actual winner.
    // A unique index serializes retries across all API worker processes.
    const insertNonce = crypto.randomBytes(16).toString('hex');
    await executeQuery(
      `INSERT INTO events
       (tenant_id, device_id, client_msg_id, event_hash, event_insert_nonce, hostname, kind, sanitized, payload, captured_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
       ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)`,
      [event.tenant_id, event.device_id, key, digest, insertNonce,
       event.hostname, event.kind, sanitized, JSON.stringify(payload)]
    );
    // A separate SELECT verifies the committed row and unambiguously
    // identifies the insert winner, regardless of CLIENT_FOUND_ROWS flags.
    const rows = await executeQuery(
      'SELECT id, event_hash, event_insert_nonce FROM events WHERE tenant_id = ? AND device_id = ? AND client_msg_id = ? LIMIT 1',
      [event.tenant_id, event.device_id, key]
    );
    if (rows.length !== 1 || rows[0].event_hash !== digest) {
      throw new Error('EVENT_IDEMPOTENCY_CONFLICT');
    }
    const duplicate = rows[0].event_insert_nonce !== insertNonce;
    const recorded = { id: rows[0].id, ...event, event_hash: digest, duplicate };
    if (!duplicate) memEvents.push(recorded);
    return recorded;
  }
  // Historical agents send no key. SQL UNIQUE allows multiple NULL entries.
  const sql = `
    INSERT INTO events (tenant_id, device_id, hostname, kind, sanitized, payload, captured_at)
    VALUES (?, ?, ?, ?, ?, ?, NOW(3))
  `;
  const res = await executeQuery(sql, [
    event.tenant_id || null, event.device_id || null, event.hostname,
    event.kind, sanitized, JSON.stringify(payload)
  ]);
  const newEvt = { id: res.insertId, ...event, captured_at: new Date() };
  memEvents.push(newEvt);
  return newEvt;
}

export async function getEvents(hostname = null, limit = 100, kind = null, tenantId = null, deviceId = null) {
  // Legacy NULL-owned rows are quarantined from tenant-facing queries.
  let sql = 'SELECT * FROM events';
  const conditions = [];
  const params = [];
  if (tenantId) {
    conditions.push('tenant_id = ?');
    params.push(tenantId);
    if (deviceId) {
      conditions.push('device_id = ?');
      params.push(String(deviceId));
    }
  }
  if (hostname) {
    conditions.push('hostname = ?');
    params.push(String(hostname).trim());
  }
  if (kind) {
    conditions.push('kind = ?');
    params.push(String(kind).trim());
  }
  if (conditions.length) sql += ' WHERE ' + conditions.join(' AND ');
  sql += ' ORDER BY captured_at DESC LIMIT ?';
  params.push(limit);
  const rows = await executeQuery(sql, params);
  return rows.map(r => ({
    ...r,
    sanitized: Boolean(r.sanitized),
    payload: typeof r.payload === 'string' ? JSON.parse(r.payload || '{}') : (r.payload || {})
  }));
}

// ---------------- AUDIT LOGS ----------------
export async function logAuditToDb(entry) {
  const id = entry.id || crypto.randomUUID();
  try {
    const sql = `
      INSERT INTO audit_logs (
        id, tenant_id, actor_id, actor_email, actor, action, target_resource, details, ip_address, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(3))
    `;
    await executeQuery(sql, [
      id,
      entry.tenant_id || '00000000-0000-0000-0000-000000000001',
      entry.actor_id || null,
      entry.actor_email || null,
      entry.actor || entry.actor_email || 'SYSTEM',
      entry.action,
      entry.target_resource,
      JSON.stringify(entry.details || {}),
      entry.ip_address || entry.client_ip || '127.0.0.1'
    ]);
  } catch (err) {
    console.error('logAuditToDb error:', err.message);
  }
  // Bounded memory store for audit logs
  memAuditLogs.push({
    id,
    tenant_id: entry.tenant_id || '00000000-0000-0000-0000-000000000001',
    actor_id: entry.actor_id || null,
    actor_email: entry.actor_email || null,
    actor: entry.actor || entry.actor_email || 'SYSTEM',
    action: entry.action,
    target_resource: entry.target_resource,
    details: entry.details || {},
    client_ip: entry.ip_address || entry.client_ip || '127.0.0.1',
    created_at: new Date()
  });
  return true;
}

export async function getAuditLogs(limit = 100, tenantId = null) {
  if (tenantId) {
    const rows = await executeQuery(
      'SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?',
      [String(tenantId), limit]
    );
    return rows.map(r => ({
      ...r,
      details: typeof r.details === 'string' ? JSON.parse(r.details || '{}') : (r.details || {}),
      client_ip: r.ip_address
    }));
  }

  const rows = await executeQuery(
    'SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?',
    [limit]
  );
  return rows.map(r => ({
    ...r,
    details: typeof r.details === 'string' ? JSON.parse(r.details || '{}') : (r.details || {}),
    client_ip: r.ip_address
  }));
}

// ---------------- SYSTEM SETTINGS (Retention, Branding, TicketConfig, Webhook) ----------------
export async function getSetting(key, defaultValue = null) {
  try {
    const rows = await executeQuery('SELECT setting_value FROM system_settings WHERE setting_key = ? LIMIT 1', [key]);
    if (!rows[0]) return defaultValue;
    const val = rows[0].setting_value;
    return typeof val === 'string' ? JSON.parse(val) : val;
  } catch (err) {
    return defaultValue;
  }
}

export async function setSetting(key, value) {
  memSettings.set(key, value);
  const sql = `
    INSERT INTO system_settings (setting_key, setting_value, updated_at)
    VALUES (?, ?, NOW(3))
    ON DUPLICATE KEY UPDATE
      setting_value = VALUES(setting_value),
      updated_at = NOW(3)
  `;
  await executeQuery(sql, [key, JSON.stringify(value)]);
  return true;
}

// Tenant-specific default company lives in its own keyed settings record.
// Never mutate the cluster-wide branding/default-company setting on behalf
// of a tenant; a company ID must belong to the current workspace.
export async function getTenantDefaultCompany(tenantId) {
  if (typeof tenantId !== 'string' || !tenantId) throw new Error('Tenant required');
  const companies = await getCompanies(tenantId);
  const preferred = await getSetting(`tenant:${tenantId}:default_company`, null);
  const chosen = companies.find(c => String(c.id) === String(preferred)) || companies[0];
  return chosen || null;
}

export async function setTenantDefaultCompany(tenantId, companyId) {
  if (typeof tenantId !== 'string' || !tenantId) throw new Error('Tenant required');
  const companies = await getCompanies(tenantId);
  const selected = companies.find(c => String(c.id) === String(companyId));
  if (!selected) return null;
  await setSetting(`tenant:${tenantId}:default_company`, selected.id);
  return selected;
}

export async function getRetentionSettings() {
  const defaults = {
    raw_telemetry_days: 30,
    aggregated_metrics_days: 365,
    audit_logs_days: 730,
    resolved_alerts_days: 90,
    completed_commands_days: 30,
    slack_webhook_url: process.env.SLACK_WEBHOOK_URL || '',
    teams_webhook_url: process.env.TEAMS_WEBHOOK_URL || '',
    email_notifications_enabled: true,
    notification_email: 'sec-alerts@aaditech.com'
  };
  const saved = await getSetting('retentionSettings', defaults);
  return { ...defaults, ...saved };
}

export async function updateRetentionSettings(updates) {
  const current = await getRetentionSettings();
  const merged = { ...current, ...updates };
  await setSetting('retentionSettings', merged);
  return merged;
}

// ---------------- DATA RETENTION ENGINE ----------------
let lastRetentionRun = null;
let retentionSchedulerTimer = null;
let retentionInitialTimer=null;

export function getLastRetentionRun() {
  return lastRetentionRun;
}

export async function runDataRetentionPurge() {
  const startTime = Date.now();
  const retention = await getRetentionSettings();

  const rawTelemetryDays = Math.max(1, parseInt(retention.raw_telemetry_days, 10) || 30);
  const auditLogsDays = Math.max(1, parseInt(retention.audit_logs_days, 10) || 730);
  const resolvedAlertsDays = Math.max(1, parseInt(retention.resolved_alerts_days, 10) || 90);
  const completedCommandsDays = Math.max(1, parseInt(retention.completed_commands_days, 10) || 30);

  const purged = {
    telemetry_history: 0,
    // Batch receipts are permanent replay keys for ALL existing tenants.
    // Neither this hourly scheduler nor history-retention settings prune them.
    telemetry_batch_receipts: 0,
    batch_receipts_auto_pruning_disabled: true,
    audit_logs: 0,
    alerts: 0,
    command_queue: 0,
    events: 0,
    total: 0,
    dropped_partitions: []
  };

  try {
    // 1. Maintain telemetry range partitions: create forward partitions & drop expired partitions
    try {
      const partResults = await maintainTelemetryPartitions(rawTelemetryDays);
      if (partResults && Array.isArray(partResults.dropped) && partResults.dropped.length > 0) {
        purged.dropped_partitions.push(...partResults.dropped);
      }
    } catch (_) {}

    // 2. Fallback check for DB-level partitions on telemetry_history to drop expired partitions
    try {
      const partitionRows = await executeQuery(`
        SELECT PARTITION_NAME, PARTITION_DESCRIPTION 
        FROM INFORMATION_SCHEMA.PARTITIONS 
        WHERE TABLE_SCHEMA = DATABASE() 
          AND TABLE_NAME = 'telemetry_history' 
          AND PARTITION_NAME IS NOT NULL 
          AND PARTITION_NAME != 'p_future'
      `);

      if (Array.isArray(partitionRows) && partitionRows.length > 0) {
        const cutoffDate = new Date(Date.now() - (rawTelemetryDays * 86400000));
        const cutoffToDays = Math.floor(cutoffDate.getTime() / 86400000) + 719528;
        for (const part of partitionRows) {
          const partVal = parseInt(part.PARTITION_DESCRIPTION, 10);
          if (!isNaN(partVal) && partVal < cutoffToDays && !purged.dropped_partitions.includes(part.PARTITION_NAME)) {
            try {
              await executeQuery(`ALTER TABLE telemetry_history DROP PARTITION ${part.PARTITION_NAME}`);
              purged.dropped_partitions.push(part.PARTITION_NAME);
            } catch (pErr) {
              console.warn(`Could not drop partition ${part.PARTITION_NAME}:`, pErr.message);
            }
          }
        }
      }
    } catch (_) {
      // Partition query not supported or table unpartitioned; proceed to standard delete
    }

    // Standard bulk deletion on indexed timestamp columns
    const resTelem = await executeQuery(
      'DELETE FROM telemetry_history WHERE recorded_at < NOW() - INTERVAL ? DAY',
      [rawTelemetryDays]
    );
    purged.telemetry_history = (resTelem && resTelem.affectedRows) || 0;

    const resAudit = await executeQuery(
      'DELETE FROM audit_logs WHERE created_at < NOW() - INTERVAL ? DAY',
      [auditLogsDays]
    );
    purged.audit_logs = (resAudit && resAudit.affectedRows) || 0;

    const resAlerts = await executeQuery(
      "DELETE FROM alerts WHERE status = 'resolved' AND (resolved_at < NOW() - INTERVAL ? DAY OR (resolved_at IS NULL AND created_at < NOW() - INTERVAL ? DAY))",
      [resolvedAlertsDays, resolvedAlertsDays]
    );
    purged.alerts = (resAlerts && resAlerts.affectedRows) || 0;

    const resCmds = await executeQuery(
      "DELETE FROM command_queue WHERE status IN ('COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED') AND (completed_at < NOW() - INTERVAL ? DAY OR (completed_at IS NULL AND dispatched_at < NOW() - INTERVAL ? DAY))",
      [completedCommandsDays, completedCommandsDays]
    );
    purged.command_queue = (resCmds && resCmds.affectedRows) || 0;

    // In-memory prune for degraded mode and memory bounding
    const now = Date.now();
    const telemCutoff = now - (rawTelemetryDays * 86400000);
    const auditCutoff = now - (auditLogsDays * 86400000);
    const alertCutoff = now - (resolvedAlertsDays * 86400000);
    const cmdCutoff = now - (completedCommandsDays * 86400000);

    const initialTelemLen = memTelemetry.length;
    for (let i = memTelemetry.length - 1; i >= 0; i--) {
      const t = new Date(memTelemetry[i].recorded_at || 0).getTime();
      if (t < telemCutoff) memTelemetry.splice(i, 1);
    }
    purged.telemetry_history += Math.max(0, initialTelemLen - memTelemetry.length);

    const initialAuditLen = memAuditLogs.length;
    for (let i = memAuditLogs.length - 1; i >= 0; i--) {
      const t = new Date(memAuditLogs[i].created_at || 0).getTime();
      if (t < auditCutoff) memAuditLogs.splice(i, 1);
    }
    purged.audit_logs += Math.max(0, initialAuditLen - memAuditLogs.length);

    const initialAlertLen = memAlerts.length;
    for (let i = memAlerts.length - 1; i >= 0; i--) {
      const a = memAlerts[i];
      if (a.status === 'resolved') {
        const t = new Date(a.resolved_at || a.created_at || 0).getTime();
        if (t < alertCutoff) memAlerts.splice(i, 1);
      }
    }
    purged.alerts += Math.max(0, initialAlertLen - memAlerts.length);

    const initialCmdLen = memCommands.length;
    for (let i = memCommands.length - 1; i >= 0; i--) {
      const c = memCommands[i];
      const s = String(c.status || '').toUpperCase();
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'EXPIRED'].includes(s)) {
        const t = new Date(c.completed_at || c.dispatched_at || 0).getTime();
        if (t < cmdCutoff) memCommands.splice(i, 1);
      }
    }
    purged.command_queue += Math.max(0, initialCmdLen - memCommands.length);

    const initialEvtLen = memEvents.length;
    for (let i = memEvents.length - 1; i >= 0; i--) {
      const t = new Date(memEvents[i].captured_at || 0).getTime();
      if (t < telemCutoff) {
        memEvents.splice(i, 1);
      }
    }
    purged.events += Math.max(0, initialEvtLen - memEvents.length);

    purged.total = purged.telemetry_history + purged.audit_logs + purged.alerts + purged.command_queue + purged.events;
  } catch (err) {
    console.error('runDataRetentionPurge error:', err.message);
  }

  const durationMs = Date.now() - startTime;
  lastRetentionRun = {
    timestamp: new Date().toISOString(),
    duration_ms: durationMs,
    purged_rows: purged,
    settings_applied: {
      raw_telemetry_days: rawTelemetryDays,
      audit_logs_days: auditLogsDays,
      resolved_alerts_days: resolvedAlertsDays,
      completed_commands_days: completedCommandsDays
    },
    status: 'SUCCESS'
  };

  try {
    await logAuditToDb({
      actor: 'SYSTEM_CRON',
      action: 'DATA_RETENTION_PURGE_COMPLETED',
      target_resource: 'Database',
      details: lastRetentionRun
    });
  } catch (_) {}

  return lastRetentionRun;
}

export function initRetentionScheduler(intervalMs = 3600000) {
  if(databaseStopping)return null;
  if(retentionSchedulerTimer)clearInterval(retentionSchedulerTimer);
  if(retentionInitialTimer)clearTimeout(retentionInitialTimer);
  let running=false;
  const tick=()=>{
    if(databaseStopping||running)return;
    running=true;
    databaseTasks.track(runDataRetentionPurge()).catch(e=>console.error('Retention purge failed:',e.code||'UNAVAILABLE')).finally(()=>{running=false});
  };
  retentionInitialTimer=setTimeout(tick,4000);
  retentionSchedulerTimer=setInterval(tick,intervalMs);
  return retentionSchedulerTimer;
}
export async function stopDatabaseBackgroundWork(){
 databaseStopping=true;stopDbHealthCheck();
 clearInterval(telemetryFlushTimer);telemetryFlushTimer=null;
 clearTimeout(retentionInitialTimer);retentionInitialTimer=null;
 clearInterval(retentionSchedulerTimer);retentionSchedulerTimer=null;
 await databaseTasks.drain();
}
export async function drainDatabaseWork(){
 if(!databaseStopping)throw Error('DATABASE_SHUTDOWN_NOT_STARTED');
 await databaseTasks.drain();
 while(telemetryQueue.length){
  if(!isMysqlConnected()||!await flushTelemetryQueue())throw Error('TELEMETRY_DRAIN_UNCONFIRMED');
 }
 await databaseTasks.drain();
}
export async function closeDatabaseResources(){
 if(!databaseStopping||telemetryQueue.length||flushInFlight)throw Error('DATABASE_DRAIN_UNCONFIRMED');
 await databaseTasks.drain();
 const active=pool;pool=null;isConnected=false;
 try{if(active)await active.end()}finally{cacheLifecycle.stop()}
}

// Tenant-specific integration settings must never inherit another tenant's
// global integration endpoints, URLs, secrets or project configuration.
export async function getTenantTicketConfig(tenantId) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  const defaults = { system: 'none', url: '', project: 'ITSUP', auto_create_on_critical: false };
  const stored = await getSetting(`tenant:${tenantId}:ticketConfig`, null);
  // Historical API keys are deleted by migration 008; never return them to
  // any authenticated workspace user even before the migration completes.
  const { api_key: _legacyKey, ...safe } = stored || {};
  return { ...defaults, ...safe };
}

export async function updateTenantTicketConfig(tenantId, updates) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  if (updates?.api_key !== undefined) throw new Error('BROWSER_CREDENTIALS_NOT_ALLOWED');
  const current = await getTenantTicketConfig(tenantId);
  const merged = { ...current, ...updates };
  await setSetting(`tenant:${tenantId}:ticketConfig`, merged);
  return merged;
}

export async function getTenantBranding(tenantId) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  // Empty fields deliberately inherit the operator-owned visual defaults
  // until the tenant super-admin customizes them.
  const defaults = { company_name: '', logo_text: '', color: '' };
  const stored = await getSetting(`tenant:${tenantId}:branding`, null);
  return { ...defaults, ...(stored || {}) };
}

export async function updateTenantBranding(tenantId, updates) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  const merged = { ...(await getTenantBranding(tenantId)), ...updates };
  await setSetting(`tenant:${tenantId}:branding`, merged);
  return merged;
}

export async function getTicketConfig() {
  const defaults = {
    system: 'jira',
    url: 'https://aaditech.atlassian.net',
    project: 'ITSUP',
    auto_create_on_critical: true
  };
  const saved = await getSetting('ticketConfig', defaults);
  return { ...defaults, ...saved };
}

export async function updateTicketConfig(updates) {
  const current = await getTicketConfig();
  const merged = { ...current, ...updates };
  await setSetting('ticketConfig', merged);
  return merged;
}

export async function getBranding() {
  const defaults = {
    company_name: 'Aaditech Enterprise',
    server_host: process.env.SERVER_HOST || 'localhost',
    branding: { color: '#38bdf8', logo_text: 'IT-Toolkit' },
    build_mode: 'manual',
    github_repo: '',
    // GitHub credentials are private environment-only; never persisted.
    rollout_target: '',
    default_company_id: 1,
    // A fresh MySQL database must require explicit operator authorization.
    setup_complete: false
  };
  const saved = await getSetting('branding', defaults);
  const { github_token: _deprecatedPat, ...safe } = saved || {};
  return { ...defaults, ...safe };
}

export async function updateBranding(updates) {
  const current = await getBranding();
  const { github_token: _deprecatedPat, ...safeUpdates } = updates || {};
  const merged = { ...current, ...safeUpdates };
  await setSetting('branding', merged);
  return merged;
}

// Tenant email is separately consented per workspace. SMTP secrets are not persisted.
export async function getTenantEmailConfig(tenantId) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  const defaults = { enabled: false, recipient: '' };
  const stored = await getSetting('tenant:' + tenantId + ':emailConfig', null);
  return { ...defaults, ...(stored || {}) };
}

export async function updateTenantEmailConfig(tenantId, updates) {
  const current = await getTenantEmailConfig(tenantId);
  const merged = { ...current, ...updates };
  await setSetting('tenant:' + tenantId + ':emailConfig', merged);
  return merged;
}

// Stage N15: webhook destinations are explicitly scoped to a single tenant.
// Do not copy global webhookConfig or retention endpoints into these settings.
export async function getTenantWebhookConfig(tenantId) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  const defaults = { enabled: false, url: '', type: 'generic' };
  const saved = await getSetting('tenant:' + tenantId + ':webhookConfig', null);
  return { ...defaults, ...(saved || {}) };
}

export async function updateTenantWebhookConfig(tenantId, updates) {
  const current = await getTenantWebhookConfig(tenantId);
  const merged = { ...current, ...updates };
  await setSetting('tenant:' + tenantId + ':webhookConfig', merged);
  return merged;
}

export async function getWebhookConfig() {
  const defaults = {
    enabled: false,
    url: '',
    type: 'generic',
    token: ''
  };
  const saved = await getSetting('webhookConfig', defaults);
  return { ...defaults, ...saved };
}

export async function updateWebhookConfig(updates) {
  const current = await getWebhookConfig();
  const merged = { ...current, ...updates };
  await setSetting('webhookConfig', merged);
  return merged;
}

// ---------------- TOKEN REVOCATION ----------------
export async function revokeTokenInDb(tokenOrJti) {
  if (!tokenOrJti) return false;
  memRevokedTokens.add(tokenOrJti);
  await executeQuery(
    'INSERT IGNORE INTO revoked_tokens (token_or_jti, revoked_at) VALUES (?, NOW(3))',
    [tokenOrJti]
  );
  return true;
}

export async function isTokenRevokedInDb(tokenOrJti) {
  if (!tokenOrJti) return false;
  const rows = await executeQuery(
    'SELECT token_or_jti FROM revoked_tokens WHERE token_or_jti = ? LIMIT 1',
    [tokenOrJti]
  );
  return Boolean(rows && rows.length > 0);
}

// Tenant patch approvals must not mutate the historical global patchInventory key.
// Templates are metadata only; affected device counts are not fabricated.
export async function getTenantPatchInventory(tenantId) {
  if (!tenantId || typeof tenantId !== 'string') throw new Error('TENANT_REQUIRED');
  const defaults = [
    { id: 'kb-5034441', title: 'Windows cumulative security update', severity: 'Critical',
      status: 'PENDING_APPROVAL', affected_devices: 0 },
    { id: 'kb-5034123', title: '.NET security update', severity: 'Important',
      status: 'PENDING_APPROVAL', affected_devices: 0 }
  ];
  const saved = await getSetting('tenant:' + tenantId + ':patchInventory', null);
  return Array.isArray(saved) ? saved : defaults;
}

export async function updateTenantPatchStatus(tenantId, id, status) {
  const patches = await getTenantPatchInventory(tenantId);
  const patch = patches.find(p => p.id === id);
  if (!patch) return null;
  patch.status = status;
  await setSetting('tenant:' + tenantId + ':patchInventory', patches);
  return patch;
}

// ---------------- FEATURES & PATCHES ----------------
export async function getFeatures() {
  const defaults = [
    { name: "bitlocker", label: "BitLocker Protection", description: "Collects BitLocker encryption and key escrow status.", script: "Enterprise/agent/collectors/Get-BitLockerStatus.ps1", enabled: true, config: { enforce: true } },
    { name: "disk_health", label: "Disk Health & SMART", description: "Monitors drive SMART status and remaining capacity.", script: "Enterprise/agent/collectors/Get-DiskHealth.ps1", enabled: true, config: { threshold_gb: 20 } },
    { name: "software_inventory", label: "Software Inventory", description: "Audits installed software for compliance.", script: "Enterprise/agent/collectors/Get-SoftwareInventory.ps1", enabled: true, config: { include_system: false } },
    { name: "system_health", label: "System Health & Uptime", description: "Monitors CPU, RAM, uptime, and reboot pending status.", script: "Enterprise/agent/collectors/Get-SystemHealth.ps1", enabled: true, config: { interval_seconds: 300 } },
    { name: "windows_updates", label: "Windows Update Status", description: "Tracks OS update compliance and pending patches.", script: "Enterprise/agent/collectors/Get-WindowsUpdateStatus.ps1", enabled: true, config: { auto_install_critical: true } },
    { name: "hardware_inventory", label: "Hardware Inventory", description: "Collects CPU, RAM, motherboard and battery wear telemetry.", script: "Enterprise/agent/collectors/Get-HardwareInventory.ps1", enabled: true, config: {} },
    { name: "license_info", label: "License Audit", description: "Audits Windows and Office key product IDs (admin only).", script: "Enterprise/agent/collectors/Get-LicenseInfo.ps1", enabled: false, config: {} }
  ];
  const saved = await getSetting('featuresConfig', defaults);
  return saved || defaults;
}

export async function updateFeature(name, updates) {
  const features = await getFeatures();
  const idx = features.findIndex(f => f.name === name);
  if (idx !== -1) {
    if (updates.enabled !== undefined) features[idx].enabled = updates.enabled;
    if (updates.config) features[idx].config = updates.config;
    await setSetting('featuresConfig', features);
    return features[idx];
  }
  return null;
}

export async function getPatchInventory() {
  const defaults = [
    { id: "kb-5034441", title: "2026-08 Cumulative Security Update for Windows 11 (KB5034441)", severity: "Critical", status: "PENDING_APPROVAL", affected_devices: 4, release_date: "2026-08-01" },
    { id: "kb-5034123", title: "Security Update for .NET Framework 4.8.1 (KB5034123)", severity: "Important", status: "APPROVED", affected_devices: 2, release_date: "2026-07-15" }
  ];
  const saved = await getSetting('patchInventory', defaults);
  return saved || defaults;
}

export async function updatePatchStatus(id, status) {
  const patches = await getPatchInventory();
  const patch = patches.find(p => p.id === id);
  if (patch) {
    patch.status = status;
    await setSetting('patchInventory', patches);
    return patch;
  }
  return null;
}

