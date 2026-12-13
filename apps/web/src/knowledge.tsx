import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ingestKnowledge, knowledgeKind, knowledgeResults, type Identity } from '@agent/contracts';
import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { z } from 'zod';
import { request } from './api.js';
import { Empty, Failure, Heading, Loading } from './ui.js';

const versions = z.object({ data: z.array(z.object({
  id: z.uuid(), key: z.string(), versions: z.array(z.object({
    id: z.uuid(), title: z.string(), version: z.number(), kind: knowledgeKind, status: z.string(), current: z.boolean(),
  })),
})) });
const source = z.object({ data: z.object({
  id: z.uuid(), title: z.string(), version: z.number(), kind: knowledgeKind, content: z.string(),
  current: z.boolean(), sourceUrl: z.string().nullable(), sourceFeedbackId: z.uuid().nullable(),
}) });
const reviewQueue = z.object({ data: z.array(z.object({
  id: z.uuid(), requestId: z.uuid(), revision: z.number(), message: z.string(), request: z.object({ title: z.string() }),
})) });
const response = z.object({ data: z.unknown() });
export const label = (text: string) => text.toLowerCase().replaceAll('_', ' ');
export const jsonPost = (body?: object): RequestInit => ({
  method: 'POST', ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

function Upload({ onSubmit, pending }: {
  onSubmit: (value: z.infer<typeof ingestKnowledge>) => void; pending: boolean;
}) {
  const [content, setContent] = useState('');
  const [fileError, setFileError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = new FormData(event.currentTarget);
    const parsed = ingestKnowledge.safeParse({
      key: input.get('key'), title: input.get('title'), kind: input.get('kind'), content, sourceUrl: input.get('sourceUrl') || null,
    });
    if (!parsed.success) { setFileError('Check the document key, title, content and source link.'); return; }
    setFileError('');
    onSubmit(parsed.data);
  }
  return <form className="product-form" onSubmit={submit}>
      <label>Document key<input name="key" pattern="[a-z0-9][a-z0-9_\-]+" required maxLength={80} /></label>
      <label>Title<input name="title" required maxLength={150} /></label>
      <label>Kind<select name="kind">{ingestKnowledge.shape.kind.options.map(kind => <option key={kind} value={kind}>{label(kind)}</option>)}</select></label>
      <label>Source link<input name="sourceUrl" type="url" placeholder="https://…" /></label>
      <label>Text or Markdown file<input type="file" accept=".txt,.md,text/plain,text/markdown" onChange={event => {
        const file = event.target.files?.[0];
        if (!file) return;
        if (file.size > 64_000) { setFileError('The file is larger than the document limit.'); return; }
        void file.text().then(value => {
          if (value.length > 16_000) { setFileError('Use at most 16,000 characters.'); return; }
          setContent(value);
          setFileError('');
        }).catch(() => setFileError('The file could not be read.'));
      }} /></label>
      <label>Document text<textarea value={content} onChange={event => setContent(event.target.value)} minLength={20} maxLength={16_000} required /></label>
      {fileError && <p role="alert">{fileError}</p>}
      <button type="submit" disabled={pending}>Queue indexing</button>
  </form>;
}

export function Knowledge({ identity }: { identity: Identity }) {
  const cache = useQueryClient();
  const [params, setParams] = useSearchParams();
  const sourceId = params.get('source');
  const [text, setText] = useState('');
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState<{ query: string; kind: string }>();
  const key = ['knowledge', identity.id];
  const catalog = useQuery({
    queryKey: [...key, 'documents'], queryFn: () => request('/knowledge/documents', versions),
    refetchInterval: data => data.state.data?.data.some(doc => doc.versions.some(version => version.status === 'PENDING')) ? 1200 : false,
  });
  const result = useQuery({
    queryKey: [...key, 'search', query], enabled: !!query,
    queryFn: () => {
      const search = new URLSearchParams({ query: query!.query, ...(query!.kind ? { kind: query!.kind } : {}) });
      return request('/knowledge/search?' + search, z.object({ data: knowledgeResults }));
    },
  });
  const document = useQuery({
    queryKey: [...key, 'source', sourceId], enabled: !!sourceId,
    queryFn: () => request(`/knowledge/versions/${encodeURIComponent(sourceId!)}`, source),
  });
  const review = useQuery({
    queryKey: [...key, 'feedback'], enabled: ['ADMIN', 'PRODUCT_MANAGER'].includes(identity.role),
    queryFn: () => request('/workflow/feedback', reviewQueue),
  });
  const edit = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: object }) => request(path, response, jsonPost(body)),
    onSettled: () => void cache.invalidateQueries({ queryKey: key }),
  });
  return <section className="intake">
    <Heading title="Knowledge base" description="Search organisation knowledge and open its published source versions." />
    {edit.error && <p role="alert">{edit.error.message}</p>}
    <form className="intake-card product-form" onSubmit={event => { event.preventDefault(); setQuery({ query: text, kind }); }}>
      <label>Search knowledge<input value={text} onChange={event => setText(event.target.value)} required minLength={3} maxLength={400} /></label>
      <label>Kind<select value={kind} onChange={event => setKind(event.target.value)}>
        <option value="">All kinds</option>{knowledgeKind.options.map(item => <option key={item} value={item}>{label(item)}</option>)}
      </select></label><button type="submit">Search</button>
    </form>
    {query && result.isPending && <Loading name="search results" />}
    {result.error && <Failure error={result.error} retry={() => void result.refetch()} />}
    {result.data?.data.length === 0 && <Empty title="No matching sources" text="Try a different term or search across all document kinds." />}
    {result.data?.data.map(hit => <article className="intake-card" key={hit.chunkId}>
      <Link to={`/knowledge?source=${hit.versionId}`}>{hit.title}</Link>
      <p>Version {hit.version} · {label(hit.kind)} · {hit.mode} search · Character {hit.offset}</p><p>{hit.excerpt}</p>
    </article>)}
    {sourceId && document.isPending && <Loading name="source version" />}
    {document.data && <article className="intake-card">
      <button onClick={() => setParams({})}>Close source</button>
      <h2>{document.data.data.title}</h2><p>Version {document.data.data.version} · {document.data.data.current ? 'Current' : 'Historical'}</p>
      {document.data.data.sourceUrl && <p><a href={document.data.data.sourceUrl} target="_blank" rel="noreferrer">Open original source</a></p>}
      <p className="knowledge-source">{document.data.data.content}</p>
    </article>}
    {document.error && <Failure error={document.error} retry={() => void document.refetch()} />}
    <h2>Document versions</h2>
    {identity.role === 'ADMIN' && <details className="intake-card disclosure"><summary>Ingest or update a document</summary>
      <Upload pending={edit.isPending} onSubmit={body => edit.mutate({ path: '/knowledge/documents', body })} />
    </details>}
    {catalog.isPending && <Loading name="documents" />}
    {catalog.error && <Failure error={catalog.error} retry={() => void catalog.refetch()} />}
    {catalog.data?.data.length === 0 && <Empty title="No document versions" text="Published organisation documents will appear here." />}
    {catalog.data?.data.map(doc => <article className="intake-card" key={doc.id}>
      <h3>{doc.versions[0]?.title ?? doc.key}</h3>
      {doc.versions.map(version => <div className="paging" key={version.id}>
        <Link to={`/knowledge?source=${version.id}`}>Version {version.version}</Link>
        <span>{label(version.status)}{version.current && ' · current'}</span>
        {identity.role === 'ADMIN' && version.status !== 'PENDING' &&
          <button disabled={edit.isPending} onClick={() => edit.mutate({ path: `/knowledge/versions/${version.id}/reindex` })}>Reindex</button>}
      </div>)}
    </article>)}
    {['ADMIN', 'PRODUCT_MANAGER'].includes(identity.role) && review.isPending && <Loading name="feedback review queue" />}
    {review.error && <Failure error={review.error} retry={() => void review.refetch()} />}
    {review.data && <section><h2>Feedback review</h2>
      {!review.data.data.length && <p>No feedback awaiting review.</p>}
      {review.data.data.map(item => <form key={item.id} className="intake-card product-form" onSubmit={event => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (submitter) edit.mutate({ path: `/workflow/feedback/${item.id}/review`,
          body: { decision: submitter.value, reason: new FormData(event.currentTarget).get('reason') } });
      }}>
        <h3>{item.request.title}</h3><p>{item.message}</p>
        <label>Review reason<textarea name="reason" required minLength={5} maxLength={1000} /></label>
        <div className="paging"><button value="approve" disabled={edit.isPending}>Approve for organisation knowledge</button>
          <button value="reject" disabled={edit.isPending}>Reject feedback</button></div>
      </form>)}
    </section>}
  </section>;
}

const inbox = z.object({ data: z.array(z.object({
  id: z.uuid(), requestId: z.uuid(), message: z.string(), createdAt: z.string(), readAt: z.string().nullable(),
})) });

export function Inbox({ identity }: { identity: Identity }) {
  const cache = useQueryClient();
  const key = ['inbox', identity.id];
  const rows = useQuery({ queryKey: key, queryFn: () => request('/notifications', inbox), refetchInterval: 3000 });
  const seen = useMutation({
    mutationFn: (id: string) => request(`/notifications/${id}/read`, response, jsonPost()),
    onSettled: () => {
      void cache.invalidateQueries({ queryKey: key });
      void cache.invalidateQueries({ queryKey: ['overview', identity.id] });
    },
  });
  return <section className="intake"><Heading title="Inbox" description="Review reminders and follow-ups assigned to you." />
    {rows.isPending && <Loading name="notifications" />}
    {rows.error && <Failure error={rows.error} retry={() => void rows.refetch()} />}
    {seen.error && <p className="error" role="alert">{seen.error.message}</p>}
    {rows.data?.data.length === 0 && <Empty title="No notifications yet" text="Scheduled follow-ups will appear here when they are due." />}
    {rows.data?.data.map(item => <article className="intake-card" key={item.id}>
      <Link to={`/requests/${item.requestId}`}>{item.message}</Link>
      <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>
      {!item.readAt && <button onClick={() => seen.mutate(item.id)} disabled={seen.isPending}>Mark read</button>}
    </article>)}
  </section>;
}
