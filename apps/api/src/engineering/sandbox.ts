import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  collectionLogs, collectionPolicy, collectionRecords, collectionSource, dashboard, testReport,
} from '@agent/contracts';
import { z } from 'zod';
import type { CollectionServices } from '@agent/ai';

function transport(origin: string) {
  const base = new URL(origin);
  if (base.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) || base.origin !== origin) {
    throw new Error('SANDBOX_ORIGIN must be an HTTP loopback origin.');
  }
  return async <T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, params?: Record<string, string>) => {
    const url = new URL(`/api/v1/${path}`, base);
    for (const [key, value] of Object.entries(params ?? {})) url.searchParams.set(key, value);
    const response = await fetch(url, { signal, redirect: 'error' });
    if (!response.ok) throw new Error('Sandbox endpoint unavailable');
    return schema.parse((await response.json()).data);
  };
}

export interface CandidateInput {
  date: string;
  sourceDigest: string;
  fixtureDigest: string;
  rule: { includePending: boolean; identity: 'row' | 'amount' | 'transfer' };
}

const image = 'ai-product-collection-runner:local';

// Only this fixed command can launch the protected harness. The child receives typed values on stdin.
export async function runCandidate(input: CandidateInput, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  const name = `collection-check-${randomUUID()}`;
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  let cleanup = false;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn('docker', [
        'run', '--rm', '--pull', 'never', '--name', name, '--interactive',
        '--network', 'none', '--read-only', '--user', '65534:65534', '--cap-drop', 'ALL',
        '--security-opt', 'no-new-privileges', '--memory', '128m', '--cpus', '1', '--pids-limit', '32',
        '--tmpfs', '/tmp:rw,noexec,nosuid,nodev,size=8m', image,
      ], { env, stdio: ['pipe', 'pipe', 'pipe'], signal });
      const output: Buffer[] = [];
      let size = 0;
      child.stdout.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 32_768) {
          cleanup = true;
          child.kill();
          reject(new Error('Runner output exceeded its bound'));
          return;
        }
        output.push(chunk);
      });
      // Drain diagnostic output even when the container exits before producing a structured result.
      child.stderr.resume();
      child.stdin.on('error', () => {});
      child.once('error', error => { cleanup = true; reject(error); });
      child.once('close', code => {
        try {
          resolve(testReport.parse({ ...JSON.parse(Buffer.concat(output).toString('utf8')), exitCode: code }));
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.end(JSON.stringify(input));
    });
  } finally {
    if (cleanup || signal.aborted) {
      const remove = spawn('docker', ['rm', '-f', name], { env, stdio: 'ignore' });
      remove.on('error', () => {});
    }
  }
}

const callResponse = z.strictObject({ localTime: z.string(), timezone: z.string(), allowed: z.boolean(), policy: z.string() });

export function collectionServices(origin: string): Omit<CollectionServices, 'runTests'> {
  const read = transport(origin);
  async function records(date: string, signal: AbortSignal) {
    return read('payments', collectionRecords, signal, { date });
  }
  return {
    async reproduce(date, signal) {
      const [actual, rows, policy] = await Promise.all([
        read('collections', dashboard, signal, { date }),
        records(date, signal),
        read('policy', collectionPolicy, signal),
      ]);
      const posted = new Map(rows.filter(row => row.status === 'POSTED').map(row => [row.reference, row.amountMinor]));
      const expected = { transactions: posted.size, paidMinor: [...posted.values()].reduce((sum, n) => sum + n, 0) };
      return { ...actual, expected, policy, reproduced: actual.transactions !== expected.transactions || actual.paidMinor !== expected.paidMinor };
    },
    records,
    logs: (date, signal) => read('logs', collectionLogs, signal, { date }),
    source: signal => read('source', collectionSource, signal),
    calling: (localTime, signal) => read('calling', callResponse, signal, { localTime }),
  };
}
