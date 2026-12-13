import type { ReactNode } from 'react';
import { AlertCircle, FileText, LoaderCircle, LockKeyhole } from 'lucide-react';
import { Link } from 'react-router';
import { ApiError } from './api.js';

const labels: Record<string, string> = {
  GATHERING_CONTEXT: 'Gathering context', AWAITING_PRD_APPROVAL: 'PRD approval',
  AWAITING_PATCH_APPROVAL: 'Patch approval', DRAFTING_PRD: 'Drafting PRD',
  TODO: 'To do', PRD_DRAFTED: 'PRD drafted', PRD_DECISION: 'PRD decision',
  TOOL_INTENT: 'Tool requested', TOOL: 'Tool result', TEST: 'Test execution',
  INTAKE: 'Request submitted', REPLY: 'Conversation updated',
  durationMs: 'Duration (ms)', inputTokens: 'Input tokens', outputTokens: 'Output tokens', exitCode: 'Exit code',
};

export function humanize(value: string) {
  return labels[value] ?? value.toLowerCase().replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
}

export function dateLabel(value: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

export function Badge({ value }: { value: string }) {
  const tone = ['RESOLVED', 'DONE', 'VERIFIED', 'APPROVED', 'PASSED'].includes(value) ? 'green'
    : ['BLOCKED', 'ESCALATED', 'REJECTED', 'TEST_FAILED', 'FAILED'].includes(value) ? 'red'
    : value.startsWith('AWAITING') || value === 'CONFLICT_DETECTED' ? 'amber' : 'indigo';
  return <span className={`badge ${tone}`}>{humanize(value)}</span>;
}

export function Heading({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <header className="page-heading">
    <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
    {action}
  </header>;
}

export function Empty({ title, text, action }: { title: string; text: string; action?: ReactNode }) {
  return <div className="page-state"><span className="state-icon"><FileText size={20} /></span>
    <h2>{title}</h2><p>{text}</p>{action}</div>;
}

export function Loading({ name }: { name: string }) {
  return <div className="page-state" role="status"><LoaderCircle className="spinner" size={22} />
    <p>Loading {name}…</p></div>;
}

export function Denied({ message }: { message: string }) {
  return <div className="page-state" role="alert"><span className="state-icon"><LockKeyhole size={20} /></span>
    <h2>Access denied</h2><p>{message}</p><Link to="/">Back to overview</Link></div>;
}

export function Failure({ error, retry }: { error: Error; retry?: () => void }) {
  const status = error instanceof ApiError ? error.status : 0;
  if (status === 403) return <Denied message={error.message} />;
  return <div className="page-state" role="alert"><span className="state-icon danger"><AlertCircle size={20} /></span>
    <h2>{status === 404 ? 'Resource unavailable' : status === 401 ? 'Session expired' : 'Unable to load this view'}</h2>
    <p>{status === 0 && error instanceof TypeError ? 'Check your connection and try again.' : error.message}</p>
    {error instanceof ApiError && status >= 500 && error.requestId && <p>Request ID <code>{error.requestId}</code></p>}
    {status === 401 ? <a href="/login">Sign in</a> : status === 404 ? <Link to="/">Back to overview</Link>
      : retry && <button onClick={retry}>Try again</button>}
  </div>;
}

export function NextPage({ cursor, next, change }: { cursor: string | null; next: string | null; change: (value: string | null) => void }) {
  if (!cursor && !next) return null;
  return <div className="paging">
    {cursor && <button onClick={() => change(null)}>First page</button>}
    {next && <button onClick={() => change(next)}>Next page</button>}
  </div>;
}
