import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { roleLabels, type Identity } from '@agent/contracts';
import { type FormEvent, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useNavigate } from 'react-router';
import { ApiError, getDirectory, getSession, sessionKey, signIn, signOut } from './api.js';
import { RequestDetail, Requests } from './requests.js';
import { ApprovalQueue } from './engineering.js';
import { ProductDetail, ProductQueue } from './product.js';
import { Inbox, Knowledge } from './knowledge.js';
import './styles.css';

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function Brand() {
  return (
    <div className="brand">
      <span className="mark" aria-hidden="true">P</span>
      <span>Product &amp; Engineering</span>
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
      <aside className="sign-in-panel"><Brand /></aside>
      <section className="sign-in-content" aria-labelledby="login-title">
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

  if (identity.role !== 'ADMIN' || (directory.error instanceof ApiError && directory.error.status === 403)) {
    return <section><h1>Access denied</h1><p>Only organisation administrators can view the directory.</p><Link to="/">Back to workspace</Link></section>;
  }
  if (directory.isPending) return <p role="status">Loading directory…</p>;
  if (directory.isError) return <div><p role="alert">{directory.error.message}</p><button onClick={() => void directory.refetch()}>Retry</button></div>;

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

function Workspace({ identity }: { identity: Identity }) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const logout = useMutation({
    mutationFn: signOut,
    onSuccess: () => {
      cache.removeQueries({ queryKey: ['directory'] });
      cache.removeQueries({ queryKey: ['requests'] });
      cache.removeQueries({ queryKey: ['engineering'] });
      cache.removeQueries({ queryKey: ['product'] });
      cache.removeQueries({ queryKey: ['knowledge'] });
      cache.removeQueries({ queryKey: ['inbox'] });
      cache.removeQueries({ queryKey: ['workflow'] });
      cache.setQueryData(sessionKey, null);
      navigate('/login', { replace: true });
    },
  });

  return (
    <div className="workspace">
      <header className="workspace-header">
        <Brand />
        <button onClick={() => logout.mutate()} disabled={logout.isPending}>{logout.isPending ? 'Signing out…' : 'Sign out'}</button>
      </header>
      <div className="workspace-grid">
        <nav aria-label="Workspace navigation">
          <NavLink to="/" end>Workspace</NavLink>
          <NavLink to="/requests">Requests</NavLink>
          <NavLink to="/product/requests">Product</NavLink>
          <NavLink to="/knowledge">Knowledge</NavLink>
          <NavLink to="/inbox">Inbox</NavLink>
          {(identity.role === 'ENGINEER' || identity.role === 'ADMIN') && <NavLink to="/engineering/approvals">Patch approvals</NavLink>}
          {identity.role === 'ADMIN' && <NavLink to="/users">User directory</NavLink>}
        </nav>
        <main className="workspace-content">
          {logout.error && <p className="error" role="alert">{logout.error.message}</p>}
          <Routes>
            <Route index element={
              <section>
                <h1>Workspace</h1>
                <div className="profile">
                  <h2>{identity.name}</h2>
                  <dl>
                    <div><dt>Organisation</dt><dd>{identity.organisation.name}</dd></div>
                    <div><dt>Email</dt><dd>{identity.email}</dd></div>
                    <div><dt>Role</dt><dd>{roleLabels[identity.role]}</dd></div>
                  </dl>
                </div>
              </section>
            } />
            <Route path="users" element={<Directory identity={identity} />} />
            <Route path="requests" element={<Requests key={identity.id} identity={identity} />} />
            <Route path="requests/:id" element={<RequestDetail identity={identity} />} />
            <Route path="engineering/approvals" element={<ApprovalQueue identity={identity} />} />
            <Route path="product/requests" element={<ProductQueue identity={identity} />} />
            <Route path="product/requests/:id" element={<ProductDetail identity={identity} />} />
            <Route path="knowledge" element={<Knowledge identity={identity} />} />
            <Route path="inbox" element={<Inbox identity={identity} />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function App() {
  const session = useQuery({ queryKey: sessionKey, queryFn: getSession, staleTime: 30_000 });

  if (session.isPending) return <main className="centered" role="status">Loading workspace…</main>;
  if (session.isError) {
    return <main className="centered"><p role="alert">{session.error.message}</p><button onClick={() => void session.refetch()}>Retry</button></main>;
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
