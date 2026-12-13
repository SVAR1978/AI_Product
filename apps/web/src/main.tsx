import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { roleLabels, type Identity } from '@agent/contracts';
import { type FormEvent, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { getDirectory, getSession, sessionKey, signIn, signOut } from './api.js';
import { RequestDetail, Requests } from './requests.js';
import { ApprovalQueue } from './engineering.js';
import { ProductDetail, ProductQueue } from './product.js';
import { Inbox, Knowledge } from './knowledge.js';
import { Activity, Bell, BookOpen, ClipboardList, GitPullRequest, Layers3, LayoutDashboard, LogOut, Menu, NotebookPen, Ticket, Users, Workflow, X } from 'lucide-react';
import { Audit, Overview, Tickets } from './workspace.js';
import { Denied, Empty, Failure, Heading, Loading } from './ui.js';
import '@fontsource-variable/inter';
import './styles.css';

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function Brand() {
  return (
    <div className="brand">
      <span className="mark" aria-hidden="true"><Workflow size={21} /></span>
      <span>Product &amp;<br /> Engineering</span>
    </div>
  );
}

function Login() {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const login = useMutation({
    mutationFn: signIn,
    onSuccess: identity => {
      cache.setQueryData(sessionKey, identity);
      navigate('/', { replace: true });
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    login.mutate({ email: String(form.get('email')), password: String(form.get('password')) });
  }

  return (
    <main className="sign-in">
      <section className="sign-in-content" aria-labelledby="login-title">
        <Brand />
        <form onSubmit={submit}>
          <h1 id="login-title">Sign in</h1>
          <p className="muted">Use your organisation account to open the workspace.</p>
          <label htmlFor="email">Email address</label>
          <input id="email" name="email" type="email" autoComplete="username" required maxLength={254} />
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" required maxLength={256} />
          {login.error && <p className="error" role="alert">{login.error.message}</p>}
          <button className="primary" disabled={login.isPending}>{login.isPending ? 'Signing in…' : 'Sign in'}</button>
        </form>
      </section>
      <aside className="sign-in-panel" aria-hidden="true" />
    </main>
  );
}

function Directory({ identity }: { identity: Identity }) {
  const [cursor, setCursor] = useState<string | null>(null);
  const directory = useQuery({
    queryKey: ['directory', identity.organisation.id, identity.id, cursor],
    queryFn: () => getDirectory(cursor),
    enabled: identity.role === 'ADMIN',
  });

  if (identity.role !== 'ADMIN') return <Denied message="Only organisation administrators can view the directory." />;
  if (directory.isPending) return <Loading name="directory" />;
  if (directory.isError) return <Failure error={directory.error} retry={() => void directory.refetch()} />;

  return (
    <section aria-labelledby="directory-title">
      <h1 id="directory-title">User directory</h1>
      <p className="muted">{identity.organisation.name}</p>
      {directory.data.data.length === 0 ? <p>No members on this page.</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Status</th></tr></thead>
            <tbody>{directory.data.data.map(user => (
              <tr key={user.id}><td>{user.name}</td><td>{user.email}</td><td>{roleLabels[user.role]}</td><td>{user.active ? 'Active' : 'Inactive'}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="paging">
        {cursor && <button onClick={() => setCursor(null)}>First page</button>}
        {directory.data.meta.nextCursor && <button onClick={() => setCursor(directory.data.meta.nextCursor)}>Next page</button>}
      </div>
    </section>
  );
}

const navigation = [
  { to: '/', text: 'Overview', icon: LayoutDashboard },
  { to: '/requests', text: 'Requests', icon: ClipboardList },
  { to: '/product/requests', text: 'Product requirements', icon: NotebookPen },
  { to: '/approvals', text: 'Approvals', icon: GitPullRequest, reviewers: true },
  { to: '/tickets', text: 'Engineering tickets', icon: Ticket },
  { to: '/knowledge', text: 'Knowledge base', icon: BookOpen },
  { to: '/inbox', text: 'Inbox', icon: Bell },
  { to: '/audit', text: 'Audit log', icon: Activity, admin: true },
  { to: '/users', text: 'User directory', icon: Users, admin: true },
];

function Workspace({ identity }: { identity: Identity }) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  const allowed = navigation.filter(item => (!item.admin || identity.role === 'ADMIN') &&
    (!item.reviewers || identity.role !== 'REQUESTER'));
  const current = navigation.find(item => item.to !== '/' &&
    (location.pathname === item.to || location.pathname.startsWith(item.to + '/')))?.text ??
    (location.pathname === '/engineering/approvals' ? 'Approvals' : 'Overview');
  const initials = identity.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  const logout = useMutation({
    mutationFn: signOut,
    onSuccess: () => {
      cache.removeQueries({ predicate: query => query.queryKey[0] !== sessionKey[0] });
      cache.setQueryData(sessionKey, null);
      navigate('/login', { replace: true });
    },
  });

  useEffect(() => {
    setMenuOpen(false);
    if (!location.hash) return;
    const target = location.hash.slice(1);
    const scroll = () => {
      const element = document.getElementById(target);
      if (!element) return false;
      for (let parent: HTMLElement | null = element; parent; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      element.scrollIntoView({ block: 'start' });
      return true;
    };
    if (scroll()) return;
    const observer = new MutationObserver(() => { if (scroll()) observer.disconnect(); });
    observer.observe(document.getElementById('workspace-main')!, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [location.key, location.hash]);

  return (
    <div className="workspace">
      <a className="skip-link" href="#workspace-main">Skip to main content</a>
      <aside className={`sidebar ${menuOpen ? 'menu-open' : ''}`}>
        <Link className="sidebar-brand" to="/"><Brand /></Link>
        <nav aria-label="Workspace navigation" id="workspace-navigation">
          <span className="nav-label">Workspace</span>
          {allowed.filter(item => !item.admin).map(({ to, text, icon: Icon }) =>
            <NavLink key={to} end={to === '/'} to={to} onClick={() => setMenuOpen(false)}><Icon size={18} />{text}</NavLink>)}
          {identity.role === 'ADMIN' && <span className="nav-label">Administration</span>}
          {allowed.filter(item => item.admin).map(({ to, text, icon: Icon }) =>
            <NavLink key={to} to={to} onClick={() => setMenuOpen(false)}><Icon size={18} />{text}</NavLink>)}
        </nav>
        <div className="sidebar-account">
          <span className="avatar">{initials}</span><div><strong>{identity.name}</strong><small>{roleLabels[identity.role]}</small></div>
          <button className="icon-button" type="button" onClick={() => logout.mutate()} disabled={logout.isPending} aria-label="Sign out" title="Sign out"><LogOut size={17} /></button>
        </div>
      </aside>
      <div className="canvas">
        <header className="workspace-header">
          <button className="icon-button mobile-toggle" aria-controls="workspace-navigation" aria-expanded={menuOpen}
            aria-label={menuOpen ? 'Close workspace menu' : 'Open workspace menu'} onClick={() => setMenuOpen(open => !open)}>
            {menuOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          <div className="breadcrumb"><Layers3 size={17} /><span>{identity.organisation.name}</span><span aria-hidden="true">/</span><strong>{current}</strong></div>
          <Link to="/inbox" className="icon-button header-inbox" aria-label="Open inbox" title="Open inbox"><Bell size={19} /></Link>
        </header>
        <main className="workspace-content" id="workspace-main" tabIndex={-1}>
          {logout.error && <p className="error" role="alert">{logout.error.message}</p>}
          <Routes>
            <Route index element={<Overview identity={identity} />} />
            <Route path="users" element={<Directory identity={identity} />} />
            <Route path="requests" element={<Requests key={identity.id} identity={identity} />} />
            <Route path="requests/:id" element={<RequestDetail identity={identity} />} />
            <Route path="approvals" element={<ApprovalQueue identity={identity} />} />
            <Route path="engineering/approvals" element={<Navigate to="/approvals" replace />} />
            <Route path="product/requests" element={<ProductQueue identity={identity} />} />
            <Route path="product/requests/:id" element={<ProductDetail identity={identity} />} />
            <Route path="knowledge" element={<Knowledge identity={identity} />} />
            <Route path="inbox" element={<Inbox identity={identity} />} />
            <Route path="tickets" element={<Tickets identity={identity} />} />
            <Route path="audit" element={<Audit identity={identity} />} />
            <Route path="*" element={<><Heading title="Page unavailable" /><Empty title="This page could not be found"
              text="Use the workspace navigation to find a view." action={<Link to="/">Back to overview</Link>} /></>} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function App() {
  const session = useQuery({ queryKey: sessionKey, queryFn: getSession, staleTime: 30_000 });

  if (session.isPending) return <main className="centered"><Loading name="workspace" /></main>;
  if (session.isError) {
    return <main className="centered"><Failure error={session.error} retry={() => void session.refetch()} /></main>;
  }
  const identity = session.data;
  return (
    <Routes>
      <Route path="/login" element={identity ? <Navigate to="/" replace /> : <Login />} />
      <Route path="/*" element={identity ? <Workspace identity={identity} /> : <Navigate to="/login" replace />} />
    </Routes>
  );
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={client}><BrowserRouter><App /></BrowserRouter></QueryClientProvider>,
);
