import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { workDetailSchema, workListItemSchema, type Identity, type WorkStatus } from '@agent/contracts';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { z } from 'zod';
import { request } from './api.js';
import { Investigation } from './engineering.js';
import { Lifecycle } from './lifecycle.js';
import { ToolHistory } from './workspace.js';
import { Badge, Empty, Failure, Heading, Loading, dateLabel } from './ui.js';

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
  const [params, setParams] = useSearchParams();
  const composing = params.has('compose');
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
      <Heading title="Requests" description="Open a conversation about an issue or product change."
        action={<button className={composing ? undefined : 'primary'} aria-expanded={composing}
          onClick={() => setParams(composing ? {} : { compose: '1' })}>{composing ? 'Close composer' : 'New request'}</button>} />
      {composing && <form className="intake-card" onSubmit={event => { event.preventDefault(); submit.mutate(); }}>
        <label htmlFor="request-content">Describe the issue or change you need</label>
        <textarea id="request-content" value={content} onChange={event => setContent(event.target.value)} maxLength={3000} required autoFocus />
        {submit.error && <p className="error" role="alert">{submit.error.message}</p>}
        <button type="submit" disabled={submit.isPending || !content.trim()}>{submit.isPending ? 'Submitting…' : 'Submit request'}</button>
      </form>}
      <h2>Your requests</h2>
      {query.isPending && <Loading name="requests" />}
      {query.isError && <Failure error={query.error} retry={() => void query.refetch()} />}
      {query.data?.data.length === 0 && <Empty title="No requests yet" text="Submit an issue or a change request to start a conversation." />}
      {query.data && query.data.data.length > 0 && <ul className="request-list">
        {query.data.data.map(row => <li key={row.id}><Link to={`/requests/${row.id}`}>{row.title}</Link><Badge value={row.status} /></li>)}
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
  const [params] = useSearchParams();
  const tabs = [
    { key: 'conversation', title: 'Conversation' }, { key: 'investigation', title: 'Investigation' },
    { key: 'tools', title: 'Tool history' }, { key: 'workflow', title: 'Workflow' },
  ];
  const tab = tabs.find(item => item.key === params.get('tab'))?.key ?? 'conversation';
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

  if (query.isPending) return <Loading name="request" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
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
      <Heading title={data.title} description={`Revision ${data.revision} · ${statuses[data.status]}`}
        action={data.hasProduct && <Link className="button" to={`/product/requests/${id}`}>Open product requirements</Link>} />
      <nav aria-label="Request views" className="section-tabs">{tabs.map(item => <Link key={item.key}
        aria-current={tab === item.key ? 'page' : undefined} to={item.key === 'conversation' ? `/requests/${id}` : `?tab=${item.key}`}>
        {item.title}</Link>)}</nav>
      {data.status === 'ESCALATED' && data.lastFailure && <p className="error" role="alert">
        {data.lastFailure === 'MODEL_NOT_CONFIGURED' ? 'The worker needs a configured model provider. You can add information after setup.' :
          data.lastFailure === 'MODEL_AUTH_FAILED' ? 'The model provider rejected the credential. Check the configured API key and model access, then restart the worker.' :
            data.lastFailure === 'MODEL_REJECTED' ? 'The provider rejected this request. Check that the configured model is available to your account.' :
              data.failureReason ?? `Processing paused with code ${data.lastFailure}.`}
      </p>}
      {tab === 'conversation' && <>
      <div className="request-columns">
        <div>
          <h2>Conversation</h2>
          <ol className="request-list messages">
            {data.messages.map(message => <li key={message.id} id={`message-${message.id}`}>
              <strong>{message.speaker === 'HUMAN' ? (data.isOwner ? 'You' : 'Requester') : 'Assistant'}
                {data.conversations.length > 1 && ` · Conversation ${conversationNumbers.get(message.conversationId)}`}
              </strong>
              <time className="message-time" dateTime={message.createdAt}>{dateLabel(message.createdAt)}</time>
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
      </>}
      {tab === 'investigation' && <Investigation data={data} identity={identity} />}
      {tab === 'tools' && <ToolHistory id={id} identity={identity} />}
      {tab === 'workflow' && <Lifecycle id={id} identity={identity} />}
    </section>
  );
}
