import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { productSections, productView, type Identity, type ProductView } from '@agent/contracts';
import { useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { z } from 'zod';
import { request } from './api.js';
import { jsonPost } from './knowledge.js';
import { Badge, Empty, Failure, Heading, Loading, humanize } from './ui.js';

const collection = z.object({ data: z.array(z.object({ id: z.uuid(), title: z.string(), status: z.string() })) });
const view = z.object({ data: productView });
const mutationResponse = z.object({ data: z.unknown() });
const display = (key: string) => key.toLowerCase().replaceAll('_', ' ');
const productQuery = (id: string) => ['product', id];

export function ProductQueue({ identity, reviewOnly = false }: { identity: Identity; reviewOnly?: boolean }) {
  const query = useQuery({
    queryKey: [...productQuery(identity.id), 'list', reviewOnly],
    queryFn: () => request(reviewOnly ? '/product/requests?review=pending' : '/product/requests', collection), refetchInterval: 3500,
  });
  const rows = query.data?.data ?? [];
  return <section className={reviewOnly ? 'view-section' : undefined}>
    {reviewOnly ? <h2>Product reviews</h2> : <Heading title="Product requirements" description="Review stakeholder input, requirement conflicts, and PRD versions." />}
    {query.isPending && <Loading name="product requests" />}
    {query.isError && <Failure error={query.error} retry={() => void query.refetch()} />}
    {query.isSuccess && rows.length === 0 && <Empty title={reviewOnly ? 'No pending product reviews' : 'No product requests'}
      text={reviewOnly ? 'PRDs awaiting approval and unresolved requirement conflicts appear here.' :
        'Requests classified as product work will appear here when you have access.'} />}
    {rows.length > 0 && <ul className="request-list">{rows.map(item => <li key={item.id}>
      <Link to={`/product/requests/${item.id}${reviewOnly ? item.status === 'CONFLICT_DETECTED' ? '#requirement-conflicts' : '#prd-versions' : ''}`}>
        {item.title}</Link><Badge value={item.status} />
    </li>)}</ul>}
  </section>;
}

function post(path: string, body: Record<string, unknown>, key?: string) {
  return request(path, mutationResponse, { method: 'POST', headers: {
    'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}),
  }, body: JSON.stringify(body) });
}

function TextList({ title, items }: { title: string; items: string[] }) {
  return <section><h4>{title}</h4>
    {items.length ? <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className="muted">None recorded.</p>}
  </section>;
}

function ReviewReason({ label, submit, disabled, children }: {
  label: string; submit: (reason: string, choice: string) => void; disabled: boolean; children: ReactNode;
}) {
  const [reason, setReason] = useState('');
  function handle(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.value && reason.trim().length >= 5) submit(reason.trim(), submitter.value);
  }
  return <form className="product-form" onSubmit={handle}>
    <label>{label}<textarea value={reason} onChange={event => setReason(event.target.value)} minLength={5} maxLength={600} required /></label>
    <div className="paging"><fieldset className="product-actions" disabled={disabled || reason.trim().length < 5}>{children}</fieldset></div>
  </form>;
}

function TicketProgress({ ticket, data, identity }: {
  ticket: ProductView['versions'][number]['tickets'][number]; data: ProductView; identity: Identity;
}) {
  const cache = useQueryClient();
  const [status, setStatus] = useState(ticket.status);
  const update = useMutation({
    mutationFn: (body: object) => request(`/workflow/requests/${data.requestId}/tickets/${ticket.id}`, mutationResponse, jsonPost(body)),
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: productQuery(identity.id) });
      void cache.invalidateQueries({ queryKey: ['tickets', identity.id] });
      void cache.invalidateQueries({ queryKey: ['workflow', identity.id, data.requestId] });
    },
  });
  return <form className="product-form" onSubmit={event => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    update.mutate({ revision: ticket.revision, status: fields.get('status'), blocker: fields.get('blocker') || null,
      evidence: fields.get('evidence') || null });
  }}>
    <label>Ticket status<select name="status" value={status} onChange={event => setStatus(event.target.value as typeof status)}>
      {(['TODO', 'IN_PROGRESS', 'BLOCKED', 'DONE'] as const).map(item => <option key={item} value={item}>{display(item)}</option>)}
    </select></label>
    {status === 'BLOCKED' && <label>Blocker<textarea name="blocker" minLength={5} maxLength={600} defaultValue={ticket.blocker ?? ''} required /></label>}
    {status === 'DONE' && <label>Completion evidence<textarea name="evidence" minLength={10} maxLength={1000} defaultValue={ticket.completionEvidence ?? ''} required /></label>}
    {update.error && <p role="alert">{update.error.message}</p>}
    <button disabled={update.isPending}>Update ticket</button>
  </form>;
}

function Prd({ version, data, identity, pending, decide }: {
  version: ProductView['versions'][number]; data: ProductView; identity: Identity; pending: boolean;
  decide: (decision: string, reason: string) => void;
}) {
  const body = version.content;
  const current = version.revision === data.revision;
  const ready = current && data.status === 'AWAITING_PRD_APPROVAL' && !version.decision;
  const approved = version.decision?.approved;
  const sources = [...new Set([...body.evidenceIds, ...body.successMetrics.flatMap(metric =>
    [metric.baseline?.sourceId, metric.target?.sourceId].filter(id => id !== undefined))])];
  const excerpts = data.evidence.filter(message => sources.includes(message.id));
  const knowledge = data.knowledge.filter(hit => sources.includes(hit.chunkId));
  const label = approved ? (current ? 'Approved' : 'Previously approved') : version.decision ? 'Changes requested' : current ? 'Draft' : 'Superseded draft';
  return <details className="intake-card" open={version.version === data.versions[0]?.version}>
    <summary>Version {version.version} · {label}</summary>
    <h3>{body.title}</h3>
    {version.decision && <p><strong>{version.decision.reviewerName}</strong> · {version.decision.reason}{' '}
      <time dateTime={version.decision.createdAt}>{new Date(version.decision.createdAt).toLocaleString()}</time>
    </p>}
    <section><h4>Executive summary</h4><p>{body.executiveSummary}</p></section>
    <section><h4>Business problem</h4><p>{body.businessProblem}</p></section>
    <section><h4>Background</h4><p>{body.background}</p></section>
    <TextList title="Target users" items={body.targetUsers} />
    <TextList title="Business objectives" items={body.businessObjectives} />
    <TextList title="User stories" items={body.functionalRequirements.map(item => item.userStory)} />
    <section><h4>Functional requirements</h4><ul>{body.functionalRequirements.map(item => <li key={item.key}>
      <strong>{item.title}</strong> · {item.description}
    </li>)}</ul></section>
    <TextList title="Non-functional requirements" items={body.nonFunctionalRequirements} />
    <section><h4>Proposed solution</h4><p>{body.proposedSolution}</p></section>
    <TextList title="Alternatives" items={body.alternatives} />
    <TextList title="Dependencies" items={body.dependencies} />
    <TextList title="Constraints" items={body.constraints} />
    <TextList title="Edge cases" items={body.edgeCases} />
    <TextList title="Risks" items={body.risks} />
    <TextList title="Acceptance criteria" items={body.acceptanceCriteria.map(item => item.condition)} />
    <section><h4>Success metrics</h4><ul>{body.successMetrics.map((item, index) => <li key={index}>
      <strong>{item.name}</strong> · {item.measurement}
      <p>Baseline {item.baseline?.value ?? 'unknown'} · Target {item.target?.value ?? 'unknown'}</p>
    </li>)}</ul></section>
    <TextList title="Out of scope" items={body.outOfScope} />
    <TextList title="Unresolved questions" items={body.unresolvedQuestions} />
    <TextList title="Assumptions" items={body.assumptions} />
    {excerpts.length > 0 && <section><h4>Conversation evidence</h4><ul>
      {excerpts.map(message => <li key={message.id}>{message.content}</li>)}
    </ul></section>}
    {knowledge.length > 0 && <section><h4>Knowledge evidence</h4><ul>
      {knowledge.map(hit => <li key={hit.chunkId}><Link to={`/knowledge?source=${hit.versionId}`}>{hit.title} · Version {hit.version}</Link>
        <p>{hit.excerpt}</p></li>)}
    </ul></section>}
    <section><h4>Stakeholder statements in this version</h4>
      {version.requirements.length === 0 && <p className="muted">No separately submitted statements.</p>}
      <ul>{version.requirements.map(item => <li key={item.id}><strong>{item.authorName}</strong> · {item.statement}</li>)}</ul>
    </section>
    {ready && data.canReview && <ReviewReason label="PRD decision reason" disabled={pending}
      submit={(reason, choice) => decide(choice, reason)}>
      <button value="approve" type="submit">Approve this version</button>
      <button value="reject" type="submit">Request changes</button>
    </ReviewReason>}
    {version.tickets.length > 0 && <section><h4>{current ? 'Engineering tickets' : 'Historical engineering tickets'}</h4>
      <ol>{version.tickets.map(ticket => <li key={ticket.id} id={`ticket-${ticket.id}`}>
        <strong>{ticket.title}</strong> · {display(ticket.priority)}
        <p>{ticket.description}</p><p>{ticket.userStory}</p>
        <p><Badge value={ticket.status} /></p>
        {ticket.blocker && <p>Blocker {ticket.blocker}</p>}
        {ticket.completionEvidence && <p>Completion evidence {ticket.completionEvidence}</p>}
        <ul>{ticket.acceptanceCriteria.map((item, index) => <li key={index}>{item}</li>)}</ul>
        {!!ticket.dependencyKeys.length && <p>Depends on {ticket.dependencyKeys.join(', ')}</p>}
        {current && data.canTrackTickets && ['TRACKING_DELIVERY', 'VALIDATING'].includes(data.status) &&
          <TicketProgress key={ticket.revision} ticket={ticket} data={data} identity={identity} />}
      </li>)}</ol>
    </section>}
  </details>;
}

export function ProductDetail({ identity }: { identity: Identity }) {
  const id = useParams().id!;
  return <ProductWorkspace key={id} identity={identity} id={id} />;
}

function ProductWorkspace({ id, identity }: { id: string; identity: Identity }) {
  const cache = useQueryClient();
  const path = `/product/requests/${id}`;
  const query = useQuery({
    queryKey: [...productQuery(identity.id), id], queryFn: () => request(path, view), refetchInterval: 1800,
  });
  const [topic, setTopic] = useState('');
  const [section, setSection] = useState('functional_requirements');
  const [statement, setStatement] = useState('');
  const [email, setEmail] = useState('');
  const edit = useMutation({
    mutationFn: ({ endpoint, body, key }: { endpoint: string; body: Record<string, unknown>; key?: string }) =>
      post(path + endpoint, body, key),
    onSuccess: (_result, { endpoint }) => {
      if (endpoint === '/claims') setStatement('');
      if (endpoint === '/stakeholders') setEmail('');
    },
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: productQuery(identity.id) });
      void cache.invalidateQueries({ queryKey: ['tickets', identity.id] });
      void cache.invalidateQueries({ queryKey: ['requests', identity.id] });
    },
  });
  if (query.isPending) return <Loading name="product request" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  const data = query.data.data;
  const claims = new Map(data.claims.map(claim => [claim.id, claim]));
  const latest = data.versions[0];
  const hasOpenConflict = data.conflicts.some(conflict => !conflict.resolution);

  return <section className="intake product-workspace">
    <nav aria-label="Product request links"><Link to="/product/requests">Product requests</Link>
      {data.canReadConversation && <Link to={`/requests/${id}`}>{data.status === 'AWAITING_INFORMATION' ? 'Answer in conversation' : 'Conversation'}</Link>}
    </nav>
    <Heading title={data.title} description={`Revision ${data.revision} · ${humanize(data.status)}`} />
    {latest && latest.revision !== data.revision && <p role="status">New input requires a fresh PRD and approval. Previously approved versions remain in history.</p>}
    {hasOpenConflict && <p role="alert">Resolve the stakeholder conflicts before approving a PRD or generating new tickets.</p>}
    {edit.error && <p className="error" role="alert">{edit.error.message}</p>}
    {data.canInvite && <form className="intake-card product-form" onSubmit={event => {
      event.preventDefault();
      edit.mutate({ endpoint: '/stakeholders', body: { email } });
    }}>
      <label>Stakeholder email<input type="email" value={email} onChange={event => setEmail(event.target.value)} required /></label>
      <button type="submit" disabled={edit.isPending || !email}>Grant product access</button>
    </form>}
    <h2>Stakeholder requirements</h2>
    {data.canContribute && <form className="intake-card product-form" onSubmit={event => {
      event.preventDefault();
      edit.mutate({ endpoint: '/claims', body: { topic, section, statement, revision: data.revision }, key: crypto.randomUUID() });
    }}>
      <label>Requirement topic<input value={topic} onChange={event => setTopic(event.target.value)} list="product-topics"
        pattern="[a-z][a-z0-9_]+" placeholder="report_access" maxLength={60} required /></label>
      <datalist id="product-topics">{[...new Set(data.claims.map(item => item.topic))].map(key => <option key={key} value={key} />)}</datalist>
      <label>PRD section<select value={section} onChange={event => setSection(event.target.value)}>
        {productSections.options.map(key => <option key={key} value={key}>{display(key)}</option>)}
      </select></label>
      <label>Stakeholder statement<textarea value={statement} onChange={event => setStatement(event.target.value)} minLength={5} maxLength={1000} required /></label>
      <button type="submit" disabled={edit.isPending || statement.trim().length < 5}>Submit statement</button>
    </form>}
    {data.claims.length === 0 ? <p className="muted">No separately submitted stakeholder statements.</p> : <ul className="request-list messages">
      {data.claims.map(claim => <li key={claim.id}><strong>{claim.authorName}</strong> · {display(claim.topic)}<p>{claim.statement}</p></li>)}
    </ul>}
    <h2 id="requirement-conflicts">Requirement conflicts</h2>
    {!data.conflicts.length && <Empty title="No requirement conflicts" text="Competing stakeholder statements will be shown here for review." />}
    {data.conflicts.map(conflict => <article key={conflict.id} className="intake-card">
      <h3>{display(conflict.section)} · {conflict.resolution ? 'Resolved' : 'Open'}</h3>
      <p>{conflict.rationale}</p>
      {[conflict.leftId, conflict.rightId].map(claimId => {
        const claim = claims.get(claimId);
        return <p key={claimId}><strong>{claim?.authorName}</strong> · {claim?.statement}</p>;
      })}
      {conflict.resolution && <p><strong>{conflict.resolution.reviewerName}</strong> selected “{claims.get(conflict.resolution.chosenClaimId)?.statement}” · {conflict.resolution.reason}</p>}
      {!conflict.resolution && data.canReview && <ReviewReason label="Conflict decision reason" disabled={edit.isPending}
        submit={(reason, claimId) => edit.mutate({ endpoint: `/conflicts/${conflict.id}/decision`, body: { reason, claimId, revision: data.revision } })}>
        <button value={conflict.leftId} type="submit">Keep {claims.get(conflict.leftId)?.authorName}’s statement</button>
        <button value={conflict.rightId} type="submit">Keep {claims.get(conflict.rightId)?.authorName}’s statement</button>
      </ReviewReason>}
    </article>)}
    <h2 id="prd-versions">PRD version history</h2>
    {!data.versions.length && <Empty title="No PRD draft yet" text="A version will appear when the orchestrator gathers enough information to draft the PRD." />}
    {data.versions.map(version => <Prd key={version.id} version={version} data={data} identity={identity} pending={edit.isPending} decide={(decision, reason) =>
      edit.mutate({ endpoint: `/versions/${version.id}/decision`, body: { decision, reason, revision: version.revision, digest: version.digest } })} />)}
  </section>;
}
