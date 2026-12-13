import { Failure, Loading } from './ui.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Identity } from '@agent/contracts';
import type { FormEvent } from 'react';
import { Link } from 'react-router';
import { z } from 'zod';
import { request } from './api.js';
import { jsonPost, label } from './knowledge.js';

const result = z.object({ data: z.unknown() });
const workflow = z.object({ data: z.object({
  id: z.uuid(), revision: z.number(), status: z.string(), isOwner: z.boolean(), canAssign: z.boolean(), canValidate: z.boolean(), canManage: z.boolean(),
  assignee: z.object({ name: z.string(), email: z.string() }).nullable(),
  followUps: z.array(z.object({ id: z.uuid(), reason: z.string(), dueAt: z.string(), status: z.string() })),
  resolutions: z.array(z.object({ id: z.uuid(), revision: z.number(), digest: z.string(), kind: z.string(),
    evidence: z.unknown(), confirmedAt: z.string().nullable(), reason: z.string().nullable() })),
  feedback: z.array(z.object({ id: z.uuid(), message: z.string(), status: z.string(), reviewReason: z.string().nullable() })),
  events: z.array(z.object({ id: z.uuid(), kind: z.string(), createdAt: z.string(), revision: z.number() })),
}) });

export function Lifecycle({ id, identity }: { id: string; identity: Identity }) {
  const cache = useQueryClient();
  const key = ['workflow', identity.id, id];
  const base = `/workflow/requests/${id}`;
  const state = useQuery({ queryKey: key, queryFn: () => request(base, workflow), refetchInterval: 2500 });
  const edit = useMutation({
    mutationFn: ({ path, body, idempotent }: { path: string; body: object; idempotent?: boolean }) => {
      const options = jsonPost(body);
      if (idempotent) options.headers = { ...options.headers, 'Idempotency-Key': crypto.randomUUID() };
      return request(base + path, result, options);
    },
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: key });
      void cache.invalidateQueries({ queryKey: ['requests', identity.id] });
      void cache.invalidateQueries({ queryKey: ['product', identity.id] });
    },
  });
  if (state.isPending) return <Loading name="workflow" />;
  if (state.error) return <Failure error={state.error} retry={() => void state.refetch()} />;
  const data = state.data.data;
  const confirmation = data.resolutions.find(item => item.revision === data.revision && !item.confirmedAt);
  function submit(path: string, handler: (fields: FormData) => object, idempotent = false) {
    return (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      edit.mutate({ path, body: { revision: data.revision, ...handler(new FormData(event.currentTarget)) }, idempotent });
    };
  }

  return <section className="investigation">
    <h2>Workflow</h2>
    <p>Assigned to {data.assignee?.name ?? 'Unassigned'}</p>
    {data.canAssign && <form className="intake-card product-form" onSubmit={submit('/assignment', fields => ({ email: fields.get('email') || null }))}>
      <label>Assignee email<input name="email" type="email" defaultValue={data.assignee?.email} /></label>
      <button disabled={edit.isPending}>Save assignment</button>
    </form>}
    {data.canManage && data.status !== 'RESOLVED' && <details className="intake-card"><summary>Schedule a requester follow-up</summary>
      <form className="product-form" onSubmit={submit('/follow-ups', fields => ({
        reason: fields.get('reason'), dueAt: new Date(String(fields.get('due'))).toISOString(),
      }), true)}>
        <label>Local date and time<input name="due" type="datetime-local" required /></label>
        <label>Reminder<textarea name="reason" required minLength={5} maxLength={1000} /></label>
        <button disabled={edit.isPending}>Schedule</button>
      </form>
    </details>}
    {data.followUps.length > 0 && <ul className="request-list messages">{data.followUps.map(item => <li key={item.id}>
      <strong>{label(item.status)}</strong> · <time dateTime={item.dueAt}>{new Date(item.dueAt).toLocaleString()}</time><p>{item.reason}</p>
    </li>)}</ul>}
    {data.canValidate && ['AWAITING_REVIEW', 'VALIDATING'].includes(data.status) && <button
      disabled={edit.isPending} onClick={() => edit.mutate({ path: '/validate', body: { revision: data.revision } })}>
      Validate resolution evidence
    </button>}
    {data.resolutions.map(item => <details key={item.id} className="intake-card">
      <summary>{label(item.kind)} · Revision {item.revision}{item.confirmedAt && ' · Confirmed'}</summary>
      {item.reason && <p>{item.reason}</p>}
      <pre>{JSON.stringify(item.evidence, null, 2)}</pre>
    </details>)}
    {data.isOwner && data.status === 'VALIDATING' && confirmation && <form className="intake-card product-form"
      onSubmit={submit('/resolve', fields => ({ reason: fields.get('reason'), resolutionId: confirmation.id, digest: confirmation.digest }))}>
      <label>Resolution confirmation<textarea name="reason" minLength={5} maxLength={1000} required /></label>
      <button disabled={edit.isPending}>Confirm resolution</button>
    </form>}
    {data.canAssign && ['RESOLVED', 'ESCALATED'].includes(data.status) && <form className="intake-card product-form"
      onSubmit={submit('/reopen', fields => ({ reason: fields.get('reason') }))}>
      <label>Reopening reason<textarea name="reason" minLength={5} maxLength={1000} required /></label>
      <button disabled={edit.isPending}>Reopen request</button>
    </form>}
    {(data.isOwner || data.assignee?.email === identity.email) && <form className="intake-card product-form"
      onSubmit={submit('/feedback', fields => ({ message: fields.get('message') }))}>
      <label>Feedback for review<textarea name="message" minLength={20} maxLength={1200} required /></label>
      <button disabled={edit.isPending}>Submit feedback</button>
    </form>}
    {data.feedback.length > 0 && <ul className="request-list messages">{data.feedback.map(item => <li key={item.id}>
      <strong>{label(item.status)}</strong><p>{item.message}</p>{item.reviewReason && <p>{item.reviewReason}</p>}
    </li>)}</ul>}
    {edit.error && <p role="alert">{edit.error.message}</p>}
    {data.events.length > 0 && <details className="intake-card"><summary>Workflow history</summary><ul>
      {data.events.map(event => <li key={event.id}>{label(event.kind)} · Revision {event.revision} · {new Date(event.createdAt).toLocaleString()}</li>)}
    </ul></details>}
    {data.followUps.some(item => item.status === 'SENT') && <Link to="/inbox">Open inbox</Link>}
  </section>;
}
