import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { auditGroup, historyEvent, historyResponse, overviewResponse, ticketsResponse, ticketStatus, type Identity } from '@agent/contracts';
import { Activity, ArrowRight, Bell, CircleCheck, ClipboardList, GitPullRequest, Plus } from 'lucide-react';
import { Link } from 'react-router';
import type { z } from 'zod';
import { request } from './api.js';
import { Badge, Denied, Empty, Failure, Heading, Loading, NextPage, dateLabel, humanize } from './ui.js';

export function Overview({ identity }: { identity: Identity }) {
  const query = useQuery({
    queryKey: ['overview', identity.id], queryFn: () => request('/workspace/overview', overviewResponse), refetchInterval: 10_000,
  });
  return <section>
    <Heading title="Workspace overview" description="Track requests, reviews, and delivery across your workspace."
      action={<Link className="button primary" to="/requests?compose=1"><Plus size={17} /> New request</Link>} />
    {query.isPending ? <Loading name="workspace overview" /> : query.isError ?
      <Failure error={query.error} retry={() => void query.refetch()} /> : <OverviewData data={query.data.data}
        canReview={identity.role !== 'REQUESTER'} />}
  </section>;
}

function OverviewData({ data, canReview }: { data: z.infer<typeof overviewResponse>['data']; canReview: boolean }) {
  const resolved = data.counts.find(item => item.status === 'RESOLVED')?.count ?? 0;
  const total = data.counts.reduce((sum, item) => sum + item.count, 0);
  const metrics = [
    { label: 'Open requests', count: total - resolved, icon: ClipboardList, tone: 'indigo', url: '/requests' },
    ...(canReview ? [{ label: 'Pending reviews', count: data.patchReviews + data.productReviews,
      icon: GitPullRequest, tone: 'amber', url: '/approvals' }] : []),
    { label: 'Resolved requests', count: resolved, icon: CircleCheck, tone: 'green', url: '/requests' },
    { label: 'Unread follow-ups', count: data.unread, icon: Bell, tone: 'blue', url: '/inbox' },
  ];
  return <>
    <div className="metric-grid">
      {metrics.map(({ label, count, icon: Icon, tone, url }) => <Link key={label} to={url} className="metric">
        <span className={`metric-icon ${tone}`}><Icon size={19} /></span><ArrowRight className="metric-arrow" size={17} />
        <strong>{count}</strong><span>{label}</span>
      </Link>)}
    </div>
    <div className="overview-grid">
      <section className="panel">
        <header className="panel-heading"><div><h2>Recent requests</h2><p>Requests you own or are assigned to</p></div>
          <Link to="/requests">View all <ArrowRight size={15} /></Link></header>
        {data.requests.length ? <ul className="overview-list">{data.requests.map(item =>
          <li key={item.id}><div><Link to={`/requests/${item.id}`}>{item.title}</Link>
            <time dateTime={item.updatedAt}>{dateLabel(item.updatedAt)}</time></div><Badge value={item.status} /></li>)}</ul>
          : <Empty title="No requests yet" text="Requests will appear here when you submit one or receive an assignment." />}
      </section>
      <section className="panel">
        <header className="panel-heading"><div><h2>Recent activity</h2><p>Workflow events on your requests</p></div><Activity size={18} /></header>
        {data.activity.length ? <ul className="activity-list">{data.activity.map(item =>
          <li key={item.id}><span className="activity-dot" /><div><strong>{humanize(item.kind)}</strong>
            <Link to={`/requests/${item.request.id}`}>{item.request.title}</Link>
            <time dateTime={item.createdAt}>{dateLabel(item.createdAt)}</time></div></li>)}</ul>
          : <Empty title="No activity yet" text="Conversation and workflow updates will appear as work progresses." />}
      </section>
    </div>
  </>;
}

export function ToolHistory({ id, identity }: { id: string; identity: Identity }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['tool-history', identity.id, id, cursor],
    queryFn: () => request(`/requests/${id}/tool-history${cursor ? `?cursor=${cursor}` : ''}`, historyResponse),
    refetchInterval: cursor ? false : 5000,
  });
  if (query.isPending) return <Loading name="tool history" />;
  if (query.isError) return <Failure error={query.error} retry={() => void query.refetch()} />;
  return <section className="view-section"><h2>Tool history</h2>
    <p className="muted">Recorded tool requests, results, test runs, and local reviews.</p>
    {query.data.data.length ? <EventTable events={query.data.data} /> :
      <Empty title="No tool activity yet" text="Tool activity appears here when the orchestrator requests a tool or records a result." />}
    <NextPage cursor={cursor} next={query.data.meta.nextCursor} change={setCursor} />
  </section>;
}

function EventTable({ events, audit = false }: { events: z.infer<typeof historyEvent>[]; audit?: boolean }) {
  return <div className="table-wrap" tabIndex={0} role="region" aria-label={audit ? 'Workflow audit events' : 'Tool events'}>
    <table><thead><tr><th scope="col">Event</th>{audit && <th scope="col">Request</th>}
      <th scope="col">Revision / step</th><th scope="col">Details</th><th scope="col">Recorded</th></tr></thead>
      <tbody>{events.map(event => <tr key={event.id}>
        <td><strong>{humanize(event.kind)}</strong></td>{audit && <td className="wrap-cell">{event.request.title}</td>}
        <td>{event.revision} / {event.step}</td>
        <td className="wrap-cell">{Object.keys(event.details).length ? <div className="event-details">
          {Object.entries(event.details).map(([key, value]) => <span key={key}><strong>{humanize(key)}</strong> {String(value)}</span>)}
        </div> : '—'}</td>
        <td><time dateTime={event.createdAt}>{dateLabel(event.createdAt)}</time></td>
      </tr>)}</tbody>
    </table>
  </div>;
}

export function Audit({ identity }: { identity: Identity }) {
  const [group, setGroup] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const params = new URLSearchParams();
  if (group) params.set('group', group);
  if (cursor) params.set('cursor', cursor);
  const query = useQuery({
    queryKey: ['audit', identity.id, group, cursor],
    queryFn: () => request(`/audit?${params}`, historyResponse), enabled: identity.role === 'ADMIN',
  });
  return <section><Heading title="Audit log" description="Review recorded workflow events across your organisation." />
    {identity.role !== 'ADMIN' ? <Denied message="Only organisation administrators can view the audit log." /> : <>
      <div className="filter-bar"><label htmlFor="audit-group">Event category</label>
        <select id="audit-group" value={group} onChange={event => { setGroup(event.target.value); setCursor(null); }}>
          <option value="">All categories</option>
          {auditGroup.options.map(group => <option key={group} value={group}>{humanize(group)}</option>)}
        </select>
      </div>
      {query.isPending ? <Loading name="audit events" /> : query.isError ? <Failure error={query.error} retry={() => void query.refetch()} />
        : <>{query.data.data.length ? <EventTable events={query.data.data} audit />
          : <Empty title="No audit events" text={group ? 'No events match this category.' : 'Workflow events will appear here as requests progress.'} />}
          <NextPage cursor={cursor} next={query.data.meta.nextCursor} change={setCursor} /></>}
    </>}
  </section>;
}

export function Tickets({ identity }: { identity: Identity }) {
  const [status, setStatus] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const params = new URLSearchParams();
  if (status) params.set('status', status);
  if (cursor) params.set('cursor', cursor);
  const query = useQuery({
    queryKey: ['tickets', identity.id, status, cursor], queryFn: () => request(`/tickets?${params}`, ticketsResponse),
  });
  return <section><Heading title="Engineering tickets" description="Track delivery against approved product requirements." />
    <div className="filter-bar"><label htmlFor="ticket-status">Ticket status</label>
      <select id="ticket-status" value={status} onChange={event => { setStatus(event.target.value); setCursor(null); }}>
        <option value="">All statuses</option>
        {ticketStatus.options.map(status => <option key={status} value={status}>{humanize(status)}</option>)}
      </select>
    </div>
    {query.isPending ? <Loading name="engineering tickets" /> : query.isError ?
      <Failure error={query.error} retry={() => void query.refetch()} /> : <>
        {query.data.data.length ? <div className="table-wrap" tabIndex={0} role="region" aria-label="Engineering tickets"><table>
          <thead><tr><th scope="col">Ticket</th><th scope="col">Status</th><th scope="col">Priority</th><th scope="col">PRD</th><th scope="col">Updated</th></tr></thead>
          <tbody>{query.data.data.map(ticket => <tr key={ticket.id}>
            <td className="wrap-cell"><Link to={`/product/requests/${ticket.request.id}#ticket-${ticket.id}`}>{ticket.title}</Link>
              <span className="table-secondary">{ticket.request.title}</span></td>
            <td><Badge value={ticket.status} /></td><td>{humanize(ticket.priority)}</td>
            <td>v{ticket.prdVersion}{ticket.historical && <span className="table-secondary">Historical</span>}</td>
            <td><time dateTime={ticket.updatedAt}>{dateLabel(ticket.updatedAt)}</time></td>
          </tr>)}</tbody>
        </table></div> : <Empty title="No engineering tickets" text={status ?
          'No visible tickets match this status.' : 'Tickets appear after a product reviewer approves a PRD.'}
          action={<Link to="/product/requests">View product requirements</Link>} />}
        <NextPage cursor={cursor} next={query.data.meta.nextCursor} change={setCursor} />
      </>}
  </section>;
}
