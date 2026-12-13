import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { collectionLogs, collectionRecords, collectionSource, reproduction, type Identity, type testReport, type workDetailSchema } from '@agent/contracts';
import { Link } from 'react-router';
import { z } from 'zod';
import { request } from './api.js';
import { Badge, Denied, Empty, Failure, Heading, Loading, dateLabel, humanize } from './ui.js';
import { ProductQueue } from './product.js';

const approvals = z.object({ data: z.array(z.object({
  id: z.uuid(), requestId: z.uuid(), ordinal: z.number(), title: z.string(), canDecide: z.boolean(),
})) });

export function ApprovalQueue({ identity }: { identity: Identity }) {
  const engineering = identity.role === 'ENGINEER' || identity.role === 'ADMIN';
  const product = identity.role === 'PRODUCT_MANAGER' || identity.role === 'ADMIN';
  const query = useQuery({
    queryKey: ['engineering', identity.id], queryFn: () => request('/engineering/approvals', approvals),
    enabled: engineering, refetchInterval: 3500,
  });
  return <section><Heading title="Approvals" description="Review sandbox patch candidates, product requirements, and outstanding conflicts." />
    {!engineering && !product && <Denied message="Only engineering and product reviewers or organisation administrators can view approvals." />}
    {engineering && <section className="view-section"><h2>Sandbox patch candidates</h2>
      {query.isPending && <Loading name="patch candidates" />}
      {query.isError && <Failure error={query.error} retry={() => void query.refetch()} />}
      {query.data?.data.length === 0 && <Empty title="No pending patch candidates" text="Candidates appear here when an investigation requires independent approval." />}
      {!!query.data?.data.length && <ul className="request-list">{query.data.data.map(item => <li key={item.id}>
        <Link to={`/requests/${item.requestId}?tab=investigation#patch-${item.id}`}>{item.title}</Link>
        <span>Candidate {item.ordinal}{!item.canDecide && ' · Independent review required'}</span>
      </li>)}</ul>}
    </section>}
    {product && <ProductQueue identity={identity} reviewOnly />}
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
  if (!data.engineering.length && !data.patches.length) return <Empty title="No investigation evidence yet"
    text="Evidence and candidate patches will appear here when a sandbox investigation runs." />;
  return <section className="investigation view-section">
    <h2>Investigation evidence</h2>
    {data.engineering.map(item => <Evidence key={item.id} item={item} />)}
    {data.patches.map(patch => <article className="intake-card" key={patch.id} id={`patch-${patch.id}`}>
      <header className="card-title"><h3>Patch candidate {patch.ordinal}</h3><Badge value={patch.status} /></header>
      <p>{patch.hypothesis}</p>
      <p>Observed {patch.observation.transactions} payments and {patch.observation.paidMinor} minor units on {patch.date}.
        {' '}Policy expects {patch.observation.expected.transactions} payments and {patch.observation.expected.paidMinor} minor units.</p>
      <p>Count pending payments {patch.rule.includePending ? 'yes' : 'no'} · Group by {patch.rule.identity}</p>
      <div className="source-links">
        {patch.evidenceIds.filter(id => data.engineering.some(item => item.id === id)).map((id, index) => (
          <Link key={id} to={`?tab=investigation#evidence-${id}`}>Evidence {index + 1}</Link>
        ))}
      </div>
      {patch.status === 'PENDING' && data.canReview && <div className="paging">
        <button disabled={decide.isPending} onClick={() => decide.mutate({ patch, decision: 'approve' })}>Approve sandbox test</button>
        <button disabled={decide.isPending} onClick={() => decide.mutate({ patch, decision: 'reject' })}>Reject</button>
      </div>}
      {patch.status === 'PENDING' && !data.canReview && <p>Waiting for an independent engineer to approve this candidate.</p>}
      {patch.report && <TestResults report={patch.report} />}

    </article>)}
    {decide.error && <p className="error" role="alert">{decide.error.message}</p>}
  </section>;
}

const evidenceEnvelope = z.object({ name: z.string().optional(), status: z.string().optional(), code: z.string().optional(), output: z.unknown() });
const evidenceLabels: Record<string, string> = {
  reproduce_collection: 'Collection totals reproduction',
  read_collection_records: 'Synthetic payment records',
  read_collection_logs: 'Sandbox logs',
  read_collection_source: 'Aggregation source',
  read_collection_policy: 'Collection policy',
};

function Evidence({ item }: { item: Detail['engineering'][number] }) {
  const envelope = evidenceEnvelope.safeParse(item.payload);
  const payload = envelope.success ? envelope.data : undefined;
  const title = payload?.name ? evidenceLabels[payload.name] ?? humanize(payload.name) : 'Local review record';
  return <details className="intake-card" id={`evidence-${item.id}`}>
    <summary>{title} <span className="muted">· Revision {item.revision}</span></summary>
    {payload?.code && <p className="error">{payload.code}</p>}
    <EvidenceBody name={payload?.name} output={payload?.output ?? item.payload} />
  </details>;
}

function EvidenceBody({ name, output }: { name?: string; output: unknown }) {
  if (name === 'reproduce_collection') {
    const result = reproduction.safeParse(output);
    if (result.success) {
      const item = result.data;
      return <>
        <p>{item.date} · {item.currency} · {item.reproduced ? 'Discrepancy reproduced' : 'Totals matched'} ·
          {item.fixtureMatches ? ' Fixture verified' : ' Fixture mismatch'}</p>
        <dl><div><dt>Observed</dt><dd>{totalsLabel(item)}</dd></div>
          <div><dt>Expected</dt><dd>{totalsLabel(item.expected)}</dd></div>
          <div><dt>Payment policy</dt><dd>{item.policy.payments}</dd></div></dl>
      </>;
    }
  }
  if (name === 'read_collection_records') {
    const result = collectionRecords.safeParse(output);
    if (result.success) return result.data.length ?
      <div className="table-wrap" role="region" aria-label="Synthetic payment records" tabIndex={0}><table>
        <thead><tr><th scope="col">Reference</th><th scope="col">Customer</th><th scope="col">Status</th><th scope="col">Amount (minor units)</th></tr></thead>
        <tbody>{result.data.map(row => <tr key={row.id}><td>{row.reference}</td><td>{row.customer}</td><td>{humanize(row.status)}</td><td>{row.amountMinor}</td></tr>)}</tbody>
      </table></div> : <p>No payments returned for this date.</p>;
  }
  if (name === 'read_collection_logs') {
    const result = collectionLogs.safeParse(output);
    if (result.success) return result.data.length ? <ul className="request-list messages">{result.data.map(entry =>
      <li key={entry.id}><strong>{humanize(entry.event)}</strong><time className="message-time" dateTime={entry.createdAt}>{dateLabel(entry.createdAt)}</time>
        <p>{entry.details.entries} entries · {totalsLabel(entry.details)}</p></li>)}</ul> : <p>No sandbox log entries were returned.</p>;
  }
  if (name === 'read_collection_source') {
    const result = collectionSource.safeParse(output);
    if (result.success) return <><p><code>{result.data.file}</code></p><pre><code>{result.data.content}</code></pre></>;
  }
  return <pre>{JSON.stringify(output, null, 2)}</pre>;
}

function totalsLabel(totals: { transactions: number; paidMinor: number }) {
  return `${totals.transactions} payments · ${totals.paidMinor} minor units`;
}

function TestResults({ report }: { report: z.infer<typeof testReport> }) {
  const rows = [...report.baseline.map(test => ({ ...test, run: 'Baseline' })),
    ...report.tests.map(test => ({ ...test, run: 'Candidate' }))];
  return <section className="test-results">
    <h4>Sandbox test results</h4>
    <p>{report.tests.filter(test => test.passed).length} of {report.tests.length} candidate assertions passed · Runner exit code {report.exitCode}</p>
    <details><summary>Baseline and candidate assertions</summary>
      <div className="table-wrap" role="region" aria-label="Sandbox assertions" tabIndex={0}><table>
        <thead><tr><th scope="col">Run</th><th scope="col">Assertion</th><th scope="col">Result</th>
          <th scope="col">Expected</th><th scope="col">Actual</th></tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}><td>{row.run}</td><td className="wrap-cell">{row.name}</td>
          <td><Badge value={row.passed ? 'PASSED' : 'FAILED'} /></td><td>{totalsLabel(row.expected)}</td><td>{totalsLabel(row.actual)}</td></tr>)}</tbody>
      </table></div>
    </details>
    <details><summary>Candidate diff</summary>
      {report.diff ? <pre className="diff" tabIndex={0} aria-label="Candidate code diff"><code>{report.diff.split('\n').map((line, index) =>
        <span key={index} className={line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@') ? 'diff-header'
          : line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-remove' : undefined}>{line}{'\n'}</span>)}</code></pre>
        : <p>No changed lines recorded.</p>}
    </details>
  </section>;
}
