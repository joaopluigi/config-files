import { randomBytes } from 'node:crypto';
import { fstatSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';
import { collectSessions } from './src/storage/gc.mjs';

const packageRoot = dirname(fileURLToPath(import.meta.url));
const callerCwd = process.cwd();
const serverEntrypoint = join(packageRoot, 'server.mjs');
const httpEntrypoint = join(packageRoot, 'src', 'runtime', 'http.mjs');
const appRoot = join(packageRoot, 'app');
const viteEntrypoint = join(appRoot, 'node_modules', 'vite', 'bin', 'vite.js');
const host = '127.0.0.1';
const vitePort = 5173;

export function parseSupervisorArgs(argv = [], env = process.env) {
  let worklogRoot = env.WORKLOG_DIR || '/tmp/worklogs';
  let idleDays = 30;
  let explicitRoot = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--worklog-root') {
      if (explicitRoot || index + 1 >= argv.length || !isAbsolute(argv[index + 1]))
        throw new Error('--worklog-root requires one absolute path');
      worklogRoot = argv[++index];
      explicitRoot = true;
    } else if (arg === '--idle-days') {
      if (index + 1 >= argv.length) throw new Error('--idle-days requires one value');
      const value = Number(argv[++index]);
      if (!Number.isFinite(value) || value < 0)
        throw new Error('--idle-days must be a finite non-negative number');
      idleDays = value;
    } else {
      throw new Error(`unknown supervisor argument: ${arg}`);
    }
  }
  return { worklogRoot, idleDays };
}

const children = new Set();
let shuttingDown = false;
let cancelCollector = () => {};

export function startCollector(root, idleDays, intervalMs = 60 * 60 * 1000) {
  let running = false;
  let cancelled = false;
  const run = async () => {
    if (cancelled || running) return;
    running = true;
    try {
      await collectSessions({ root, idleDays, apply: true });
    } catch (error) {
      process.stderr.write(`[worklog-supervisor] GC failed: ${error.stack || error}\n`);
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(() => void run(), intervalMs);
  timer.unref();
  return () => {
    cancelled = true;
    clearInterval(timer);
  };
}
let shutdownPromise;

function log(message) {
  process.stderr.write(`[worklog-supervisor] ${message}\n`);
}

function spawnChild(label, entrypoint, args, env, stdio, cwd = callerCwd, options = {}) {
  const child = spawn(process.execPath, [entrypoint, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio,
  });
  child.label = label;
  children.add(child);
  child.stderr?.on('data', (chunk) => {
    process.stderr.write(`[${label}] ${chunk}`);
  });
  child.once('error', (error) => {
    log(`${label} failed: ${error.stack || error}`);
    if (!shuttingDown && options.fatalOnError !== false) void shutdown(1);
  });
  child.once('exit', (code, signal) => {
    children.delete(child);
    if (!shuttingDown && options.fatalOnExit !== false) {
      log(`${label} exited unexpectedly: code=${code} signal=${signal}`);
      void shutdown(1);
    }
  });
  return child;
}

function waitForOutput(child, pattern) {
  return new Promise((resolve, reject) => {
    let output = '';
    const onData = (chunk) => {
      output += chunk;
      const match = output.match(pattern);
      if (!match) return;
      cleanup();
      resolve({ match, output });
    };
    const onExit = (code, signal) => {
      cleanup();
      reject(
        new Error(
          `${child.label} exited before readiness: code=${code} signal=${signal}; output=${output}`,
        ),
      );
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const cleanup = () => {
      child.stdout?.off('data', onData);
      child.stderr?.off('data', onData);
      child.off('exit', onExit);
      child.off('error', onError);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => child.once('exit', resolve));
}

async function shutdown(exitCode = 0) {
  if (shutdownPromise) return shutdownPromise;
  shuttingDown = true;
  shutdownPromise = (async () => {
    cancelCollector();
    cancelCollector = () => {};
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    }
    await Promise.all([...children].map(waitForExit));
    process.stdin.destroy();
    process.exitCode = exitCode;
  })();
  return shutdownPromise;
}

async function start(argv = process.argv.slice(2), env = process.env) {
  const { worklogRoot, idleDays } = parseSupervisorArgs(argv, env);
  cancelCollector = startCollector(worklogRoot, idleDays);
  const sharedEnv = {
    WORKLOG_DIR: worklogRoot,
    WORKLOG_IDLE_DAYS: String(idleDays),
    WORKLOG_MCP_TOKEN: env.WORKLOG_MCP_TOKEN || randomBytes(32).toString('hex'),
    WORKLOG_HTTP_HOST: host,
    WORKLOG_HTTP_PORT: process.env.WORKLOG_HTTP_PORT || '0',
  };

  const stdio = spawnChild('stdio', serverEntrypoint, [], sharedEnv, ['pipe', 'pipe', 'pipe']);
  stdio.stdout.on('data', (chunk) => process.stdout.write(chunk));
  stdio.stdin.on('error', () => {});
  const stdinStats = fstatSync(0);
  if (stdinStats.isFIFO() || stdinStats.isSocket()) {
    process.stdin.on('data', (chunk) => stdio.stdin.write(chunk));
    process.stdin.on('end', () => {
      stdio.stdin.end();
      void shutdown(0);
    });
  }

  const http = spawnChild('http', httpEntrypoint, [], sharedEnv, ['ignore', 'ignore', 'pipe']);
  const httpReady = await waitForOutput(
    http,
    /WORKLOG_MCP_ENDPOINT=(http:\/\/127\.0\.0\.1:\d+\/mcp) WORKLOG_MCP_TOKEN=([^\s\n]+)/,
  );
  const httpEndpoint = httpReady.match[1];
  const token = httpReady.match[2];

  const viteEnv = {
    ...sharedEnv,
    WORKLOG_MCP_PROXY_TARGET: new URL(httpEndpoint).origin,
    VITE_MCP_ENDPOINT: '/mcp',
    VITE_MCP_TOKEN: token,
  };
  const viteArgs = ['--host', host, '--port', String(vitePort), '--strictPort'];
  const viteStdio = ['ignore', 'pipe', 'pipe'];
  const startVite = (env, options) => {
    const vite = spawnChild('vite', viteEntrypoint, viteArgs, env, viteStdio, appRoot, options);
    vite.stdout.on('data', (chunk) => process.stderr.write(`[vite] ${chunk}`));
    return vite;
  };

  const vite = startVite(viteEnv, { fatalOnExit: false, fatalOnError: false });
  try {
    const viteReady = await waitForOutput(vite, /Local:\s+(http:\/\/127\.0\.0\.1:\d+\/?)/);
    const viteEndpoint = viteReady.match[1].replace(/\/$/, '');
    log(
      `WORKLOG_MCP_ENDPOINT=${httpEndpoint} WORKLOG_MCP_TOKEN=${token} WORKLOG_VITE_ENDPOINT=${viteEndpoint}`,
    );
  } catch (error) {
    log(`frontend unavailable: Vite could not start on ${host}:${vitePort}; ${error.message}`);
    log(`WORKLOG_MCP_ENDPOINT=${httpEndpoint} WORKLOG_MCP_TOKEN=${token}`);
  }
}

process.once('SIGINT', () => void shutdown(0));
process.once('SIGTERM', () => void shutdown(0));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  start().catch(async (error) => {
    log(error.stack || error);
    await shutdown(1);
  });
}
