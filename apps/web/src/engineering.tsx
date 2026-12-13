import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type Identity, type workDetailSchema } from '@agent/contracts';
import { Link } from 'react-router';
import { z } from 'zod';
import { request } from './api.js';

const approvals = z.object({ data: z.array(z.object({
  id: z.uuid(), requestId: z.uuid(), ordinal: z.number(), title: z.string(), canDecide: z.boolean(),
})) });

export function ApprovalQueue({ identity }: { identity: Identity }) {
  const allowed = identity.role === 'ENGINEER' || identity.role === 'ADMIN';
  const query = useQuery({
    queryKey: ['engineering', identity.id], queryFn: () => request('/engineering/approvals', approvals),
    enabled: allowed, refetchInterval: 3500,
  });
  if (!allowed) return <h1>Access denied</h1>;
  return <section><h1>Patch approvals</h1>
    {query.isPending && <p role="status">Loading candidates…</p>}
    {query.isError && <p role="alert">{query.error.message} <button onClick={() => void query.refetch()}>Retry</button></p>}
    {query.data?.data.length === 0 && <p>No candidates awaiting approval.</p>}
    {query.data && query.data.data.length > 0 && <ul className="request-list">
      {query.data.data.map(item => <li key={item.id}><Link to={`/requests/${item.requestId}`}>{item.title}</Link>
        <span>Candidate {item.ordinal}{!item.canDecide && ' · Independent review required'}</span></li>)}
    </ul>}
  </section>;
}

const response = z.object({ data: z.object({ status: z.enum(['TESTING', 'ESCALATED']) }) });
type Detail = z.infer<typeof workDetailSchema>;

export function Investigation({ data, identity }: { data: Detail; identity: Identity }) {
  const cache = useQueryClient();
  const decide = useMutation({
    mutationFn: ({ patch, decision }: { patch: Detail['patches'][number]; decision: 'approve' | 'reject' }) =>
      request(`/requests/${data.id}/patches/${patch.id}/decision`, response, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: patch.revision, digest: patch.digest, decision }),
      }),
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: ['requests', identity.id] });
      void cache.invalidateQueries({ queryKey: ['engineering', identity.id] });
    },
  });
  if (!data.engineering.length && !data.patches.length) return null;
  return <section className="investigation">
    <h2>Investigation</h2>
    {data.engineering.map(item => {
      const payload = item.payload as { name?: string; code?: string; output?: unknown };
      return <details key={item.id} className="intake-card" id={`evidence-${item.id}`}>
        <summary>{payload.name ? payload.name.replaceAll('_', ' ') : 'Local review record'} · Revision {item.revision}</summary>
        <pre>{JSON.stringify(payload.output ?? payload, null, 2)}</pre>
      </details>;
    })}
    {data.patches.map(patch => <article className="intake-card" key={patch.id}>
      <h3>Candidate {patch.ordinal} · {patch.status.toLowerCase().replaceAll('_', ' ')}</h3>
      <p>{patch.hypothesis}</p>
      <p>Observed {patch.observation.transactions} payments and {patch.observation.paidMinor} minor units on {patch.date}.
        {' '}Policy expects {patch.observation.expected.transactions} payments and {patch.observation.expected.paidMinor} minor units.</p>
      <p>Count pending payments {patch.rule.includePending ? 'yes' : 'no'} · Group by {patch.rule.identity}</p>
      <div className="source-links">
        {patch.evidenceIds.filter(id => data.engineering.some(item => item.id === id)).map((id, index) => (
          <a key={id} href={`#evidence-${id}`}>Evidence {index + 1}</a>
        ))}
      </div>
      {patch.status === 'PENDING' && data.canReview && <div className="paging">
        <button disabled={decide.isPending} onClick={() => decide.mutate({ patch, decision: 'approve' })}>Approve sandbox test</button>
        <button disabled={decide.isPending} onClick={() => decide.mutate({ patch, decision: 'reject' })}>Reject</button>
      </div>}
      {patch.status === 'PENDING' && !data.canReview && <p>Waiting for an independent engineer to approve this candidate.</p>}
      {patch.report && <>
        <p>Runner exit code {patch.report.exitCode} · {patch.report.tests.filter(test => test.passed).length}/{patch.report.tests.length} candidate assertions passed.</p>
        <details><summary>Baseline and candidate assertions</summary>
          <pre>{JSON.stringify({ baseline: patch.report.baseline, candidate: patch.report.tests }, null, 2)}</pre>
        </details>
        <details><summary>Candidate diff</summary><pre>{patch.report.diff}</pre></details>
      </>}
    </article>)}
    {decide.error && <p className="error" role="alert">{decide.error.message}</p>}
  </section>;
}
