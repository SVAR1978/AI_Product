import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { workDetailSchema, workListItemSchema, type Identity, type WorkStatus } from '@agent/contracts';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { request } from './api.js';
import { Investigation } from './engineering.js';
import { Lifecycle } from './lifecycle.js';

const statuses: Record<WorkStatus, string> = {
  GATHERING_CONTEXT: 'Gathering context',
  CLASSIFYING: 'Classifying',
  AWAITING_INFORMATION: 'Waiting for your reply',
  INVESTIGATING: 'Investigating the synthetic sandbox',
  AWAITING_PATCH_APPROVAL: 'Awaiting sandbox patch approval',
  TESTING: 'Running isolated tests',
  AWAITING_REVIEW: 'Verified candidate ready for review',
  DRAFTING_PRD: 'Drafting product requirements',
  AWAITING_PRD_APPROVAL: 'Awaiting PRD approval',
  CONFLICT_DETECTED: 'Stakeholder conflict needs a decision',
  PRODUCT_CHANGES_REQUESTED: 'PRD changes requested',
  TRACKING_DELIVERY: 'PRD approved and tickets created',
  RESOLVED: 'Resolved',
  VALIDATING: 'Awaiting validation',
  ESCALATED: 'Needs attention',
};

const categories = {
  BUG: 'Bug', NEW_FEATURE: 'New feature', ENHANCEMENT: 'Enhancement',
  CONFIGURATION_OR_OPERATIONAL_ISSUE: 'Configuration or operational issue',
  DUPLICATE: 'Potential duplicate', PENDING_INVESTIGATION: 'Pending investigation',
};

const detailResponse = z.object({ data: workDetailSchema });
const listResponse = z.object({
  data: z.array(workListItemSchema), meta: z.object({ nextCursor: z.uuid().nullable() }),
});
const submitted = z.object({ data: z.object({ id: z.uuid(), conversationId: z.uuid(), revision: z.number() }) });
const active = (status: WorkStatus) => [
  'GATHERING_CONTEXT', 'CLASSIFYING', 'INVESTIGATING', 'AWAITING_PATCH_APPROVAL', 'TESTING', 'DRAFTING_PRD', 'AWAITING_PRD_APPROVAL',
].includes(status);

function useSubmissionKey() {
  const last = useRef<{ body: string; key: string } | undefined>(undefined);
  return (body: string) => {
    if (last.current?.body !== body) last.current = { body, key: crypto.randomUUID() };
    return last.current.key;
  };
}

function post(path: string, body: string, key: string) {
  return request(path, submitted, { method: 'POST', body, headers: {
    'Content-Type': 'application/json', 'Idempotency-Key': key,
  } });
}

export function Requests({ identity }: { identity: Identity }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const keyFor = useSubmissionKey();
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ['requests', identity.id, 'list', cursor],
    queryFn: () => request('/requests' + (cursor ? `?cursor=${cursor}` : ''), listResponse),
    refetchInterval: result => result.state.data?.data.some(item => active(item.status)) ? 1600 : false,
  });
  const submit = useMutation({
    mutationFn: () => {
      const body = JSON.stringify({ content });
      return post('/requests', body, keyFor(body));
    },
    onSuccess: result => navigate(`/requests/${result.data.id}`),
  });

  return (
    <section className="intake">
      <h1>Requests</h1>
      <form className="intake-card" onSubmit={event => { event.preventDefault(); submit.mutate(); }}>
        <label htmlFor="request-content">Describe the issue or change you need</label>
        <textarea id="request-content" value={content} onChange={event => setContent(event.target.value)} maxLength={3000} required />
        {submit.error && <p className="error" role="alert">{submit.error.message}</p>}
        <button type="submit" disabled={submit.isPending || !content.trim()}>{submit.isPending ? 'Submitting…' : 'Submit request'}</button>
      </form>
      <h2>Your requests</h2>
      {query.isPending && <p role="status">Loading requests…</p>}
      {query.isError && <div><p role="alert">{query.error.message}</p><button onClick={() => void query.refetch()}>Retry</button></div>}
      {query.data?.data.length === 0 && <p className="muted">No requests yet.</p>}
      {query.data && query.data.data.length > 0 && <ul className="request-list">
        {query.data.data.map(row => <li key={row.id}><Link to={`/requests/${row.id}`}>{row.title}</Link><span>{statuses[row.status]}</span></li>)}
      </ul>}
      <div className="paging">
        {cursor && <button onClick={() => setCursor(null)}>First page</button>}
        {query.data?.meta.nextCursor && <button onClick={() => setCursor(query.data.meta.nextCursor)}>Next page</button>}
      </div>
    </section>
  );
}

export function RequestDetail({ identity }: { identity: Identity }) {
  const id = useParams().id!;
  return <RequestConversation key={id} id={id} identity={identity} />;
}

function RequestConversation({ id, identity }: { id: string; identity: Identity }) {
  const [content, setContent] = useState('');
  const [newConversation, setNewConversation] = useState(false);
  const keyFor = useSubmissionKey();
  const cache = useQueryClient();
  const key = ['requests', identity.id, 'detail', id];
  const query = useQuery({
    queryKey: key,
    queryFn: () => request(`/requests/${encodeURIComponent(id)}`, detailResponse),
    refetchInterval: result => result.state.data && active(result.state.data.data.status) ? 1300 : false,
  });
  const submit = useMutation({
    mutationFn: ({ revision, conversationId }: { revision: number; conversationId: string }) => {
      const body = JSON.stringify({ content, revision });
      const target = newConversation ? `/requests/${id}/conversations` : `/conversations/${conversationId}/messages`;
      return post(target, body, keyFor(target + body));
    },
    onSuccess: () => {
      setContent('');
      setNewConversation(false);
      void cache.invalidateQueries({ queryKey: ['requests', identity.id] });
    },
    onError: () => { void cache.invalidateQueries({ queryKey: key }); },
  });

  if (query.isPending) return <p role="status">Loading request…</p>;
  if (query.isError) return <div><p role="alert">{query.error.message}</p><button onClick={() => void query.refetch()}>Retry</button></div>;
  const data = query.data.data;
  const conversation = data.messages.at(-1)?.conversationId ?? data.conversations[0]?.id;
  const conversationNumbers = new Map(data.conversations.map((item, index) => [item.id, index + 1]));
  const messageNumbers = new Map(data.messages.map((item, index) => [item.id, index + 1]));
  function reply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (conversation) submit.mutate({ revision: data.revision, conversationId: conversation });
  }

  return (
    <section className="intake">
      <Link to="/requests">All requests</Link>
      <h1>{data.title}</h1>
      {data.hasProduct && <Link to={`/product/requests/${id}`}>Open product requirements</Link>}
      <p className="muted" role="status">{statuses[data.status]}</p>
      {data.lastFailure && <p className="error" role="alert">
        {data.lastFailure === 'MODEL_NOT_CONFIGURED' ? 'The worker needs a configured model provider. You can add information after setup.' :
          data.lastFailure === 'MODEL_AUTH_FAILED' ? 'OpenAI rejected the worker credential. Update OPENAI_API_KEY and restart the worker before retrying.' :
            data.failureReason ?? `Processing paused with code ${data.lastFailure}.`}
      </p>}
      <div className="request-columns">
        <div>
          <h2>Conversation</h2>
          <ol className="request-list messages">
            {data.messages.map(message => <li key={message.id} id={`message-${message.id}`}>
              <strong>{message.speaker === 'HUMAN' ? 'You' : 'Assistant'}
                {data.conversations.length > 1 && ` · Conversation ${conversationNumbers.get(message.conversationId)}`}
              </strong>
              <p>{message.content}</p>
            </li>)}
          </ol>
          {data.isOwner && data.status !== 'RESOLVED' && <form className="intake-card" onSubmit={reply}>
            <label htmlFor="request-reply">{data.status === 'AWAITING_INFORMATION' ? 'Reply to the assistant' : 'Add information'}</label>
            <textarea id="request-reply" value={content} onChange={event => setContent(event.target.value)} maxLength={3000} required />
            <label className="check"><input type="checkbox" checked={newConversation} onChange={event => setNewConversation(event.target.checked)} /> Start a new conversation</label>
            {submit.error && <p className="error" role="alert">{submit.error.message}</p>}
            <button disabled={submit.isPending || !content.trim()} type="submit">{submit.isPending ? 'Sending…' : 'Send'}</button>
          </form>}
        </div>
        <div>
          <h2>Classification history</h2>
          {data.classifications.length === 0 && <p className="muted">No classification yet.</p>}
          {data.classifications.map(item => <article className="intake-card" key={item.id}>
            <h3>{categories[item.category]}</h3>
            <p className="muted">Revision {item.revision} · {Math.round(item.confidence * 100)}% estimated confidence</p>
            <p>{item.rationale}</p>
            <p><strong>Next action</strong> {item.nextAction}</p>
            <div className="source-links">
              {[...new Set(item.evidenceIds)].filter(id => messageNumbers.has(id)).map(id => (
                <a key={id} href={`#message-${id}`}>Message {messageNumbers.get(id)}</a>
              ))}
            </div>
            {item.unresolvedSlots.length > 0 && <p><strong>Open questions</strong> {item.unresolvedSlots.map(slot => slot.replaceAll('_', ' ')).join(', ')}</p>}
            {item.canonicalRequestId && <Link to={`/requests/${item.canonicalRequestId}`}>View related request</Link>}
          </article>)}
          <h2>Gathered context</h2>
          {data.notes.length === 0 && <p className="muted">No context recorded yet.</p>}
          {data.notes.length > 0 && <ul className="request-list messages">{data.notes.map(note => <li key={note.id}>
            <strong>{note.kind === 'FACT' ? 'Reported' : 'Assumption'}</strong>
            <p>{note.value}</p><a href={`#message-${note.sourceId}`}>Source message</a>
          </li>)}</ul>}
        </div>
      </div>
      {data.knowledge.length > 0 && <section><h2>Knowledge sources</h2><ul className="request-list messages">
        {data.knowledge.map(hit => <li key={hit.chunkId}><Link to={`/knowledge?source=${hit.versionId}`}>{hit.title} · Version {hit.version}</Link>
          <p>{hit.excerpt}</p></li>)}
      </ul></section>}
      <Investigation data={data} identity={identity} />
      <Lifecycle id={id} identity={identity} />
    </section>
  );
}
