const appRoot = document.getElementById('app');
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const SPORTS = ['Swimming', 'Cycling', 'Running', 'Triathlon', 'Duathlon', 'Aquathlon', 'Strength', 'Recovery', 'Rest'];
const state = {
  user: null,
  view: 'dashboard',
  programs: [],
  coaches: [],
  applications: [],
  athletes: [],
  currentAthlete: null,
  athleteAssignments: [],
  currentProgram: null,
  currentSessions: [],
  assignmentId: null,
  selectedWeek: 1,
  adminDashboard: null,
  adminUsers: [],
  adminSports: [],
  adminApplications: [],
  adminAudit: [],
  adminFilters: { search: '', role: '', status: '', sort: 'created_desc' },
  adminSportEdit: null,
  sports: [],
  editor: null,
  editorDirty: false,
  loading: false,
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function isRestSession(session) {
  return String(session.title || '').toLowerCase() === 'rest' || String(session.sport || '').toLowerCase() === 'rest';
}

async function api(url, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  const response = await fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(isMutation ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: 'The server returned an invalid response.' }; }
  if (!response.ok) throw new Error(data.message || 'Unable to complete the request.');
  return data;
}

function flash(message, error = false) {
  const node = document.createElement('div');
  node.className = `toast${error ? ' is-error' : ''}`;
  node.setAttribute('role', error ? 'alert' : 'status');
  node.textContent = message;
  document.body.append(node);
  window.setTimeout(() => node.remove(), 4200);
}

function showLoading(label = 'Loading') {
  appRoot.innerHTML = `<main class="loading-screen" role="status"><span class="spinner"></span><span>${escapeHtml(label)}</span></main>`;
}

function renderAuth(mode = 'login', errorMessage = '') {
  const registering = mode === 'register';
  const administrator = mode === 'admin-login';
  appRoot.innerHTML = `
    <main class="auth-layout">
      <section class="auth-aside">
        <a class="wordmark" href="/" aria-label="TRIDAVSUR home">TRI<span>DAVSUR</span></a>
        <p class="auth-kicker">Training, together.</p>
        <h1>Make every week<br>work for you.</h1>
        <p class="auth-copy">A clear place for training plans, coach connections, and steady progress.</p>
        <div class="auth-mark" aria-hidden="true"><span></span><span></span><span></span><span></span><span></span><span></span><span></span></div>
      </section>
      <section class="auth-main">
        <form class="auth-form" id="auth-form">
          <p class="eyebrow">${registering ? 'Get started' : administrator ? 'Administrator access' : 'Welcome back'}</p>
          <h2>${registering ? 'Create your account' : administrator ? 'Admin log in' : 'Log in'}</h2>
          ${errorMessage ? `<p class="form-error" role="alert">${escapeHtml(errorMessage)}</p>` : ''}
          ${registering ? `<label class="field"><span>Full name</span><input name="full_name" autocomplete="name" minlength="2" maxlength="100" required></label>` : ''}
          <label class="field"><span>Email address</span><input name="email" type="email" autocomplete="email" maxlength="254" required></label>
          <label class="field"><span>Password</span><input name="password" type="password" autocomplete="${registering ? 'new-password' : 'current-password'}" minlength="8" required></label>
          ${registering ? `
            <label class="field"><span>Confirm password</span><input name="confirm_password" type="password" autocomplete="new-password" minlength="8" required></label>
            <fieldset class="role-choice"><legend>Account type</legend>
              <label><input type="radio" name="role" value="athlete" checked><span>Athlete</span></label>
              <label><input type="radio" name="role" value="coach"><span>Coach</span></label>
            </fieldset>` : ''}
          <button class="button button-primary button-wide" type="submit">${registering ? 'Create account' : 'Log in'}</button>
          <p class="auth-switch">${registering ? 'Already have an account?' : administrator ? 'Not an administrator?' : 'New to TRIDAVSUR?'} <button class="text-button" type="button" data-action="${administrator ? 'auth-user-login' : 'auth-toggle'}">${registering ? 'Log in' : administrator ? 'User login' : 'Create an account'}</button></p>
          ${!registering && !administrator ? '<p class="auth-switch"><button class="text-button" type="button" data-action="auth-admin-login">Administrator login</button></p>' : ''}
        </form>
      </section>
    </main>`;

  document.getElementById('auth-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = form.querySelector('[type="submit"]');
    const values = Object.fromEntries(new FormData(form));
    if (registering && values.password !== values.confirm_password) {
      renderAuth('register', 'Passwords do not match.');
      return;
    }
    submit.disabled = true;
    submit.textContent = 'Please wait...';
    try {
      const result = await api(registering ? '/api/auth/register' : '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(values),
      });
      state.user = result.user;
      state.view = 'dashboard';
      await loadWorkspace();
    } catch (error) {
      renderAuth(mode, error.message);
    }
  });
}

function navItems() {
  if (state.user.role === 'admin') return [
    ['dashboard', 'Dashboard'], ['users', 'User Management'], ['sports', 'Sports'],
    ['applications', 'Coach Applications'], ['audit', 'Audit Logs'], ['profile', 'Account Settings']
  ];
  return state.user.role === 'coach'
    ? [['dashboard', 'Overview'], ['athletes', 'Athletes'], ['requests', 'Requests'], ['programs', 'Programs']]
    : [['dashboard', 'Overview'], ['programs', 'My programs'], ['coaches', 'Coaches']];
}

function shell(content) {
  const items = navItems();
  appRoot.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <a class="wordmark" href="#dashboard" data-view="dashboard">TRI<span>DAVSUR</span></a>
        <div class="side-label">${state.user.role === 'admin' ? 'ADMINISTRATION' : state.user.role === 'coach' ? 'COACH WORKSPACE' : 'ATHLETE WORKSPACE'}</div>
        <nav class="side-nav" aria-label="Main navigation">${items.map(([id, label]) => `
          <button class="nav-link${state.view === id || (state.view === 'program' && id === 'programs') ? ' active' : ''}" data-view="${id}"><span class="nav-dot"></span>${label}</button>`).join('')}</nav>
        <div class="sidebar-bottom">
          <button class="profile-link" data-view="profile"><span class="avatar">${escapeHtml((state.user.full_name || '?').slice(0, 1).toUpperCase())}</span><span><strong>${escapeHtml(state.user.full_name)}</strong><small>${escapeHtml(state.user.role)}</small></span></button>
          <button class="nav-link signout" data-action="logout">Log out</button>
        </div>
      </aside>
      <div class="main-column">
        <header class="mobile-header"><a class="wordmark" href="#dashboard" data-view="dashboard">TRI<span>DAVSUR</span></a><button class="mobile-profile" data-view="profile" aria-label="Profile">${escapeHtml((state.user.full_name || '?').slice(0, 1).toUpperCase())}</button></header>
        <main class="page-content">${content}</main>
      </div>
      <nav class="bottom-nav ${state.user.role}-nav" aria-label="Mobile navigation">${items.map(([id, label]) => `
        <button class="bottom-link${state.view === id || (state.view === 'program' && id === 'programs') ? ' active' : ''}" data-view="${id}"><span class="bottom-glyph" aria-hidden="true">${label.slice(0, 1)}</span><span>${label}</span></button>`).join('')}</nav>
    </div>`;
}

async function renderAdminWorkspace() {
  const view = state.view;
  try {
    if (view === 'dashboard') {
      state.adminDashboard = await api('/api/admin/dashboard');
    } else if (view === 'users') {
      const filters = state.adminFilters;
      const query = new URLSearchParams({ search: filters.search, role: filters.role, status: filters.status, sort: filters.sort, limit: '100' });
      const result = await api(`/api/admin/users?${query}`);
      state.adminUsers = result.users || [];
    } else if (view === 'sports') {
      state.adminSports = (await api('/api/admin/sports')).sports || [];
    } else if (view === 'applications') {
      state.adminApplications = (await api('/api/admin/applications')).applications || [];
    } else if (view === 'audit') {
      state.adminAudit = (await api('/api/admin/audit?limit=100')).logs || [];
    }
    await renderView();
  } catch (error) {
    renderAuth('admin-login', error.message);
  }
}

async function loadWorkspace() {
  showLoading(state.user.role === 'admin' ? 'Loading administrator workspace' : 'Loading your training workspace');
  try {
    if (state.user.role === 'admin') {
      await renderAdminWorkspace();
      return;
    }
    const [programResult, sportsResult] = await Promise.all([api('/api/programs'), api('/api/sports')]);
    state.sports = sportsResult.sports || [];
    state.programs = programResult.programs || [];
    if (state.user.role === 'coach') {
      const [athletesResult, applicationsResult] = await Promise.all([
        api('/api/athletes'),
        api('/api/coach-applications'),
      ]);
      state.athletes = athletesResult.athletes || [];
      state.applications = applicationsResult.applications || [];
      state.coaches = [];
    } else {
      const [coachesResult, applicationsResult] = await Promise.all([
        api('/api/coaches'),
        api('/api/coach-applications'),
      ]);
      state.coaches = coachesResult.coaches || [];
      state.applications = applicationsResult.applications || [];
      state.athletes = [];
    }
    await renderView();
  } catch (error) {
    renderAuth('login', error.message);
  }
}

function adminDashboardView() {
  const stats = state.adminDashboard?.stats || {};
  const recent = state.adminDashboard?.recent_activity || [];
  return `${heading('Administrator dashboard', 'A live overview of accounts, sports, applications, and platform activity.', '')}
    <section class="stats-grid">
      ${stat('Total users', stats.total_users || 0)}${stat('Total coaches', stats.total_coaches || 0)}${stat('Total athletes', stats.total_athletes || 0)}${stat('Total sports', stats.total_sports || 0)}${stat('Pending applications', stats.pending_applications || 0)}${stat('Training programs', stats.total_programs || 0)}
    </section>
    <section class="content-section"><div class="section-heading"><div><p class="eyebrow">ACTIVITY</p><h2>Recent activity</h2></div></div>
      ${recent.length ? `<div class="request-list">${recent.map((item) => `<article class="request-row"><div><strong>${escapeHtml(String(item.action).replaceAll('_', ' '))}</strong><small>${escapeHtml(item.administrator_name || 'System')} · ${escapeHtml(item.resource_type || 'system')} · ${escapeHtml(item.created_at || '')}</small></div><span class="status-pill ${item.outcome === 'success' ? 'is-accepted' : ''}">${escapeHtml(item.outcome || 'recorded')}</span></article>`).join('')}</div>` : emptyState('No recent activity', 'Administrator actions will appear here.')}
    </section>`;
}

function adminUsersView() {
  const filters = state.adminFilters;
  return `${heading('User Management', 'Search, filter, review, suspend, reactivate, or delete coach and athlete accounts.', '')}
    <section class="content-section"><form class="admin-filter-form" id="admin-users-filter"><label class="field"><span>Search</span><input name="search" value="${escapeHtml(filters.search)}" placeholder="Name or email"></label><label class="field"><span>Role</span><select name="role"><option value=""${!filters.role ? ' selected' : ''}>All roles</option><option value="coach"${filters.role === 'coach' ? ' selected' : ''}>Coach</option><option value="athlete"${filters.role === 'athlete' ? ' selected' : ''}>Athlete</option></select></label><label class="field"><span>Status</span><select name="status"><option value=""${!filters.status ? ' selected' : ''}>All statuses</option><option value="ACTIVE"${filters.status === 'ACTIVE' ? ' selected' : ''}>Active</option><option value="SUSPENDED"${filters.status === 'SUSPENDED' ? ' selected' : ''}>Suspended</option></select></label><label class="field"><span>Sort</span><select name="sort"><option value="created_desc"${filters.sort === 'created_desc' ? ' selected' : ''}>Newest</option><option value="created_asc"${filters.sort === 'created_asc' ? ' selected' : ''}>Oldest</option><option value="name_asc"${filters.sort === 'name_asc' ? ' selected' : ''}>Name A-Z</option><option value="name_desc"${filters.sort === 'name_desc' ? ' selected' : ''}>Name Z-A</option></select></label><button class="button button-primary" type="submit">Apply</button></form>
      ${state.adminUsers.length ? `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Registered</th><th>Actions</th></tr></thead><tbody>${state.adminUsers.map((user) => `<tr><td>${escapeHtml(user.full_name)}</td><td>${escapeHtml(user.email)}</td><td>${escapeHtml(user.role)}</td><td><span class="status-pill ${user.account_status === 'SUSPENDED' ? 'danger-text' : 'is-accepted'}">${escapeHtml(user.account_status)}</span></td><td>${escapeHtml(String(user.created_at || '').slice(0, 10))}</td><td><button class="icon-button" data-admin-user-detail="${Number(user.id)}">Details</button><button class="icon-button" data-admin-user-status="${Number(user.id)}" data-status="${user.account_status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED'}">${user.account_status === 'SUSPENDED' ? 'Reactivate' : 'Suspend'}</button><button class="icon-button danger-text" data-admin-user-delete="${Number(user.id)}">Delete</button></td></tr>`).join('')}</tbody></table></div>` : emptyState('No users found', 'Try changing the search or filters.')}
    </section>`;
}

async function adminUserDetailView(id) {
  const result = await api(`/api/admin/users/${id}`);
  const user = result.user;
  state.adminCurrentUser = user;
  return `${heading('User Details', 'Account information and training-related counts.', '<button class="button button-secondary" data-view="users">Back</button>')}
    <section class="content-section profile-section"><dl><div><dt>Name</dt><dd>${escapeHtml(user.full_name)}</dd></div><div><dt>Email</dt><dd>${escapeHtml(user.email)}</dd></div><div><dt>Role</dt><dd>${escapeHtml(user.role)}</dd></div><div><dt>Status</dt><dd>${escapeHtml(user.account_status)}</dd></div><div><dt>Registered</dt><dd>${escapeHtml(String(user.created_at || ''))}</dd></div><div><dt>Applications</dt><dd>${Number(user.applications)}</dd></div><div><dt>Programs</dt><dd>${Number(user.programs)}</dd></div><div><dt>Assignments</dt><dd>${Number(user.assignments)}</dd></div></dl>
      <form class="admin-edit-form" id="admin-user-edit"><label class="field"><span>Full name</span><input name="full_name" value="${escapeHtml(user.full_name)}" maxlength="100" required></label><label class="field"><span>Email</span><input name="email" type="email" value="${escapeHtml(user.email)}" maxlength="254" required></label><button class="button button-primary" type="submit">Save changes</button></form>
    </section>`;
}

function adminSportsView() {
  const edit = state.adminSportEdit;
  return `${heading('Sports Management', 'Manage the disciplines available to new training plans.', '')}
    <section class="content-section"><form class="admin-edit-form" id="admin-sport-form"><label class="field"><span>Sport name</span><input name="name" maxlength="80" required value="${escapeHtml(edit?.name || '')}"></label><label class="field field-wide"><span>Description</span><textarea name="description" maxlength="500" rows="3">${escapeHtml(edit?.description || '')}</textarea></label><button class="button button-primary" type="submit">${edit ? 'Update sport' : 'Add sport'}</button>${edit ? '<button class="button button-secondary" type="button" data-action="cancel-sport-edit">Cancel</button>' : ''}</form></section>
    <section class="content-section"><div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Name</th><th>Description</th><th>Status</th><th>Related records</th><th>Actions</th></tr></thead><tbody>${state.adminSports.map((sport) => `<tr><td>${escapeHtml(sport.name)}</td><td>${escapeHtml(sport.description || '')}</td><td><span class="status-pill ${sport.status === 'ACTIVE' ? 'is-accepted' : 'danger-text'}">${escapeHtml(sport.status)}</span></td><td>${Number(sport.related_records || 0)}</td><td><button class="icon-button" data-admin-sport-edit="${Number(sport.id)}">Edit</button><button class="icon-button" data-admin-sport-status="${Number(sport.id)}" data-status="${sport.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE'}">${sport.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}</button><button class="icon-button danger-text" data-admin-sport-delete="${Number(sport.id)}">Delete</button></td></tr>`).join('')}</tbody></table></div></section>`;
}

function adminApplicationsView() {
  const rows = state.adminApplications.map((item) => {
    const statusClass = item.status === 'accepted' ? 'is-accepted' : item.status === 'rejected' ? 'danger-text' : 'upcoming';
    const actions = item.status === 'pending'
      ? `<button class="icon-button" data-admin-application="${Number(item.id)}" data-status="accepted">Approve</button><button class="icon-button danger-text" data-admin-application="${Number(item.id)}" data-status="rejected">Reject</button>`
      : '';
    return `<article class="request-row"><div><strong>${escapeHtml(item.athlete_name)} -&gt; ${escapeHtml(item.coach_name)}</strong><small>${escapeHtml(item.message || 'No application message')}</small></div><span class="status-pill ${statusClass}">${escapeHtml(item.status)}</span>${actions}</article>`;
  }).join('');
  return `${heading('Coach Applications', 'Review pending, approved, and rejected coach applications.', '')}
    <section class="content-section"><div class="request-list">${rows}</div>${!state.adminApplications.length ? emptyState('No applications', 'Coach applications will appear here.') : ''}</section>`;
}

function adminAuditView() {
  return `${heading('Audit Logs', 'Read-only records of important administrative activity.', '')}
    <section class="content-section"><form class="admin-filter-form" id="admin-audit-filter"><label class="field"><span>Search</span><input name="search"></label><label class="field"><span>Action</span><input name="action" placeholder="user_suspended"></label><label class="field"><span>From</span><input name="from" type="date"></label><label class="field"><span>To</span><input name="to" type="date"></label><button class="button button-primary" type="submit">Filter</button></form>
      ${state.adminAudit.length ? `<div class="admin-table-wrap"><table class="admin-table"><thead><tr><th>Time</th><th>Administrator</th><th>Action</th><th>Entity</th><th>Outcome</th></tr></thead><tbody>${state.adminAudit.map((log) => `<tr><td>${escapeHtml(String(log.created_at || '').slice(0, 19).replace('T', ' '))}</td><td>${escapeHtml(log.administrator_name || 'System')}</td><td>${escapeHtml(log.action)}</td><td>${escapeHtml(log.resource_type || '-')} ${log.resource_id ? `#${Number(log.resource_id)}` : ''}</td><td>${escapeHtml(log.outcome)}</td></tr>`).join('')}</tbody></table></div>` : emptyState('No audit records', 'No activity matches the current filters.')}
    </section>`;
}

function adminProfileView() {
  return `${heading('Account Settings', 'Update your administrator profile and password.', '')}
    <section class="content-section profile-section"><dl><div><dt>Name</dt><dd>${escapeHtml(state.user.full_name)}</dd></div><div><dt>Email</dt><dd>${escapeHtml(state.user.email)}</dd></div><div><dt>Role</dt><dd>Administrator</dd></div></dl><form class="admin-edit-form" id="admin-profile-form"><label class="field"><span>Full name</span><input name="full_name" value="${escapeHtml(state.user.full_name)}" maxlength="100" required></label><label class="field"><span>Email</span><input name="email" type="email" value="${escapeHtml(state.user.email)}" maxlength="254" required></label><label class="field"><span>New password</span><input name="password" type="password" minlength="8" placeholder="Leave blank to keep current password"></label><button class="button button-primary" type="submit">Save profile</button></form></section>`;
}

function heading(title, description, action = '') {
  return `<div class="page-heading"><div><p class="eyebrow">${state.user.role === 'coach' ? 'COACH SPACE' : 'ATHLETE SPACE'}</p><h1>${escapeHtml(title)}</h1><p>${escapeHtml(description)}</p></div>${action}</div>`;
}

function stat(label, value, note = '') {
  return `<section class="stat-block"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>${note ? `<small>${escapeHtml(note)}</small>` : ''}</section>`;
}

function emptyState(title, message, action = '') {
  return `<section class="empty-state"><span class="empty-rule"></span><h3>${escapeHtml(title)}</h3><p>${escapeHtml(message)}</p>${action}</section>`;
}

async function dashboardView() {
  if (state.user.role === 'admin') return adminDashboardView();
  if (state.user.role === 'coach') {
    const pending = state.applications.filter((application) => application.status === 'pending').length;
    const assignments = await api('/api/coach/summary');
    const percent = assignments.total_workouts ? Math.round(assignments.completed / assignments.total_workouts * 100) : 0;
    const recent = assignments.recent_activity || [];
    return `${heading(`Good day, ${state.user.full_name.split(' ')[0]}`, 'A clear view of your athletes and training plans.', '<button class="button button-primary" data-action="new-program">New program <span aria-hidden="true">+</span></button>')}
      <section class="stats-grid">${stat('Accepted athletes', state.athletes.length)}${stat('Pending requests', pending)}${stat('Program templates', state.programs.length)}${stat('Active assignments', assignments.active_assignments)}${stat('Workout completion', `${percent}%`, `${assignments.completed} of ${assignments.total_workouts} workouts`)}</section>
      <div class="dashboard-columns"><section class="content-section"><div class="section-heading"><div><p class="eyebrow">PEOPLE</p><h2>Your athletes</h2></div><button class="text-button" data-view="athletes">View all</button></div>${state.athletes.length ? `<div class="people-list">${state.athletes.slice(0, 5).map((athlete) => `<button class="person-row interactive-row" data-athlete="${Number(athlete.id)}"><span class="avatar">${escapeHtml(athlete.full_name.slice(0, 1).toUpperCase())}</span><div><strong>${escapeHtml(athlete.full_name)}</strong><small>${escapeHtml(athlete.current_program || 'No active program')} · ${Number(athlete.completed_workouts) || 0}/${Number(athlete.total_workouts) || 0} complete</small></div><span class="status-pill is-accepted">Accepted</span></button>`).join('')}</div>` : emptyState('No athletes yet', 'Review incoming requests when athletes apply to work with you.', '<button class="button button-secondary" data-view="requests">View requests</button>')}</section>
      <section class="content-section"><div class="section-heading"><div><p class="eyebrow">ACTIVITY</p><h2>Recent activity</h2></div><button class="text-button" data-view="requests">Requests</button></div>${recent.length ? `<div class="request-list">${recent.map((activity) => `<article class="request-row"><div><strong>${escapeHtml(String(activity.action || 'Activity').replaceAll('_', ' '))}</strong><small>${escapeHtml(activity.resource_type || 'account')} · ${escapeHtml(activity.created_at || '')}</small></div><span class="status-pill ${activity.outcome === 'success' ? 'is-accepted' : ''}">${escapeHtml(activity.outcome || 'recorded')}</span></article>`).join('')}</div>` : emptyState('No recent activity', 'Important actions will appear here as your account is used.')}</section></div>
      <section class="content-section"><div class="section-heading"><div><p class="eyebrow">LIBRARY</p><h2>Your programs</h2></div><button class="text-button" data-view="programs">Browse programs</button></div>${programList(state.programs.slice(0, 3))}</section>`;
  }

  const assignments = state.programs.filter((program) => program.assignment_id);
  const progress = await api('/api/athlete/summary');
  const todayName = new Intl.DateTimeFormat('en', { weekday: 'long' }).format(new Date());
  const sessionSets = await Promise.all(assignments.map((program) => api(`/api/programs/${program.id}/sessions`).then((result) => ({ program, sessions: result.sessions || [] }))));
  const today = sessionSets.flatMap(({ program, sessions }) => sessions.filter((session) => session.day_of_week === todayName).map((session) => ({ ...session, programName: program.name, programId: program.id })));
  const completed = Number(progress.completed_this_week) || 0;
  const total = Number(progress.total_workouts) || 0;
  return `${heading(`Good day, ${state.user.full_name.split(' ')[0]}`, 'Your plan for today and the work you have put in.', '<button class="button button-primary" data-action="new-program">Create personal plan <span aria-hidden="true">+</span></button>')}
    <section class="stats-grid">${stat('Assigned programs', assignments.length)}${stat('Completed this week', completed)}${stat('Workouts assigned', total)}${stat('Overall progress', `${Number(progress.completion_rate) || 0}%`)}</section>
    <div class="dashboard-columns"><section class="content-section"><div class="section-heading"><div><p class="eyebrow">TODAY · ${escapeHtml(todayName.toUpperCase())}</p><h2>Scheduled sessions</h2></div></div>${today.length ? `<div class="today-list">${today.map((session) => `<article class="today-session"><span class="period-label">${escapeHtml(session.session_period)}</span><div><strong>${escapeHtml(session.title)}</strong><small>${escapeHtml(session.programName)} · ${escapeHtml(session.sport)}${session.duration_minutes ? ` · ${session.duration_minutes} min` : ''}</small></div><span class="status-pill ${session.completed ? 'is-completed' : 'upcoming'}">${session.completed ? 'Completed' : 'Upcoming'}</span></article>`).join('')}</div>` : emptyState('A clear day', 'No assigned sessions are scheduled today.')}</section>
    <section class="content-section"><div class="section-heading"><div><p class="eyebrow">YOUR TRAINING</p><h2>Active plans</h2></div></div>${assignments.length ? programList(assignments.slice(0, 4)) : emptyState('No assigned programs yet', 'Browse coaches or build a personal training plan.', '<button class="button button-secondary" data-view="coaches">Browse coaches</button>')}</section></div>
    <section class="content-section"><div class="section-heading"><div><p class="eyebrow">PERSONAL LIBRARY</p><h2>Your own plans</h2></div><button class="text-button" data-view="programs">All programs</button></div>${programList(state.programs.filter((program) => !program.assignment_id).slice(0, 3))}</section>`;
}

function programList(programs) {
  if (!programs.length) return emptyState('Nothing here yet', 'Create your first training plan to get started.', '<button class="button button-secondary" data-action="new-program">Create a program</button>');
  return `<div class="program-list">${programs.map((program) => `
    <article class="program-row"><div class="program-mark" aria-hidden="true">${escapeHtml((program.sport || 'T').slice(0, 1))}</div><div class="program-row-main"><span class="eyebrow">${escapeHtml(program.sport)}${program.assignment_id ? ' · COACH ASSIGNED' : ' · PERSONAL'}</span><h3>${escapeHtml(program.name)}</h3><p>${escapeHtml(program.goal || 'Training plan')} · ${Number(program.duration_weeks) || 1} weeks</p></div><div class="program-actions"><button class="icon-button" data-open-program="${Number(program.id)}" aria-label="Open ${escapeHtml(program.name)}" title="Open program">Open</button>${!program.assignment_id ? `<button class="icon-button" data-edit-program="${Number(program.id)}" aria-label="Edit ${escapeHtml(program.name)}" title="Edit program">Edit</button><button class="icon-button" data-duplicate-program="${Number(program.id)}" aria-label="Duplicate ${escapeHtml(program.name)}" title="Duplicate program">Copy</button><button class="icon-button danger-text" data-delete-program="${Number(program.id)}" aria-label="Delete ${escapeHtml(program.name)}" title="Delete program">Delete</button>` : ''}${state.user.role === 'coach' && !program.assignment_id ? `<button class="icon-button" data-assign-program="${Number(program.id)}" aria-label="Assign ${escapeHtml(program.name)}">Assign</button>` : ''}</div></article>`).join('')}</div>`;
}

function programsView() {
  const action = '<button class="button button-primary" data-action="new-program">New program <span aria-hidden="true">+</span></button>';
  const assigned = state.programs.filter((program) => program.assignment_id);
  const personal = state.programs.filter((program) => !program.assignment_id);
  return `${heading(state.user.role === 'coach' ? 'Program library' : 'My programs', 'Build a plan once, then use it week by week.', action)}
    ${state.user.role === 'athlete' && assigned.length ? `<section class="content-section"><div class="section-heading"><div><p class="eyebrow">FROM YOUR COACH</p><h2>Assigned programs</h2></div></div>${programList(assigned)}</section>` : ''}
    <section class="content-section"><div class="section-heading"><div><p class="eyebrow">${state.user.role === 'coach' ? 'COACH TEMPLATES' : 'PERSONAL PLANS'}</p><h2>${state.user.role === 'coach' ? 'Your templates' : 'Created by you'}</h2></div></div>${programList(personal)}</section>`;
}

function requestsView() {
  const pending = state.applications.filter((application) => application.status === 'pending');
  return `${heading('Athlete requests', 'Review the people who want to train with you.')}
    <section class="content-section"><div class="section-heading"><div><p class="eyebrow">INCOMING</p><h2>Applications</h2></div><span class="count-label">${pending.length} pending</span></div>
    ${state.applications.length ? `<div class="request-cards">${state.applications.map((application) => `<article class="request-card"><div class="request-card-head"><div class="person-title"><span class="avatar">${escapeHtml((application.athlete_name || '?').slice(0, 1).toUpperCase())}</span><div><h3>${escapeHtml(application.athlete_name || 'Athlete')}</h3><small>${escapeHtml(application.athlete_email || '')}</small></div></div><span class="status-pill ${escapeHtml(application.status)}">${escapeHtml(application.status)}</span></div><p class="request-message">${escapeHtml(application.message || 'No message included.')}</p><small class="date-label">Applied ${escapeHtml(application.created_at || '')}</small>${application.status === 'pending' ? `<div class="button-row"><button class="button button-primary" data-application-id="${Number(application.id)}" data-application-status="accepted">Accept</button><button class="button button-secondary" data-application-id="${Number(application.id)}" data-application-status="rejected">Decline</button></div>` : ''}</article>`).join('')}</div>` : emptyState('No applications yet', 'When an athlete applies, you can review their request here.')}</section>`;
}

function athletesView() {
  return `${heading('Your athletes', 'Accepted athletes and their current training status.')}
    <section class="content-section"><div class="section-heading"><div><p class="eyebrow">CONNECTED</p><h2>Athlete roster</h2></div><span class="count-label">${state.athletes.length} athletes</span></div>
    ${state.athletes.length ? `<div class="people-list">${state.athletes.map((athlete) => {
      const total = Number(athlete.total_workouts) || 0;
      const completed = Number(athlete.completed_workouts) || 0;
      const rate = total ? Math.round(completed / total * 100) : 0;
      return `<button class="athlete-card interactive-row" data-athlete="${Number(athlete.id)}"><span class="person-title"><span class="avatar">${escapeHtml(athlete.full_name.slice(0, 1).toUpperCase())}</span><span><strong>${escapeHtml(athlete.full_name)}</strong><small>${escapeHtml(athlete.current_program || 'No active program')} · ${completed}/${total} workouts · ${rate}%</small>${athlete.last_training_activity ? `<small>Last activity ${escapeHtml(athlete.last_training_activity)}</small>` : ''}</span></span><span class="status-pill is-accepted">Accepted</span></button>`;
    }).join('')}</div>` : emptyState('No athletes connected', 'Accept an athlete request to start training together.', '<button class="button button-secondary" data-view="requests">Review requests</button>')}</section>`;
}

function athleteDetailView() {
  const athlete = state.currentAthlete;
  const assignments = state.athleteAssignments;
  const total = assignments.reduce((sum, assignment) => sum + Number(assignment.total_workouts), 0);
  const completed = assignments.reduce((sum, assignment) => sum + Number(assignment.completed_workouts), 0);
  const completionRate = total ? Math.round(completed / total * 100) : 0;
  return `${heading(athlete.full_name, `${athlete.email} · accepted athlete`, '<button class="button button-secondary" data-view="athletes">Back to athletes</button>')}
    <section class="stats-grid">${stat('Programs', assignments.length)}${stat('Completed', completed)}${stat('Assigned workouts', total)}${stat('Completion', `${completionRate}%`)}</section>
    ${assignments.length ? assignments.map((assignment) => `<section class="content-section athlete-program"><div class="section-heading"><div><p class="eyebrow">${escapeHtml(assignment.sport)} · ${escapeHtml(assignment.status)}</p><h2>${escapeHtml(assignment.name)}</h2><p class="muted-copy">${escapeHtml(assignment.goal || '')} · ${Number(assignment.completed_workouts)}/${Number(assignment.total_workouts)} workouts</p></div><span class="status-pill ${Number(assignment.completion_rate) === 100 ? 'is-completed' : 'upcoming'}">${Number(assignment.completion_rate)}%</span></div>${assignment.sessions.length ? `<div class="people-list">${assignment.sessions.map((session) => `<article class="activity-session"><span class="period-label">W${Number(session.week_number)} · ${escapeHtml(session.day_of_week)} · ${escapeHtml(session.session_period)}</span><div><strong>${escapeHtml(session.title)}</strong><small>${escapeHtml(session.sport)}${session.duration_minutes ? ` · ${Number(session.duration_minutes)} min` : ''}${session.distance_km ? ` · ${Number(session.distance_km)} km` : ''}</small>${session.athlete_completion_notes ? `<p>${escapeHtml(session.athlete_completion_notes)}</p>` : ''}</div><span class="status-pill ${session.completed ? 'is-completed' : 'upcoming'}">${session.completed ? 'Completed' : 'Upcoming'}</span></article>`).join('')}</div>` : emptyState('No workouts in this assignment', 'This program has no saved workout sessions.')}</section>`).join('') : emptyState('No assigned programs', 'This athlete does not have an active or historical assignment yet.')}`;
}

function coachesView() {
  const applicationByCoach = new Map();
  state.applications.forEach((application) => {
    if (!applicationByCoach.has(application.coach_id)) applicationByCoach.set(application.coach_id, application);
  });
  return `${heading('Find a coach', 'Explore coaches and send a request when you are ready.')}
    <section class="content-section"><div class="section-heading"><div><p class="eyebrow">COACH DIRECTORY</p><h2>Available coaches</h2></div></div>
    ${state.coaches.length ? `<div class="coach-list">${state.coaches.map((coach) => {
      const application = applicationByCoach.get(coach.id);
      const applicationStatus = application ? `<span class="status-pill ${escapeHtml(application.status)}">${escapeHtml(application.status)}</span>` : '';
      const canApply = !application || application.status === 'rejected';
      return `<article class="coach-card"><div class="person-title"><span class="avatar">${escapeHtml(coach.full_name.slice(0, 1).toUpperCase())}</span><div><h3>${escapeHtml(coach.full_name)}</h3><small>Coach</small></div></div>${applicationStatus}${canApply ? `<form class="apply-form" data-coach-id="${Number(coach.id)}"><label class="field compact-field"><span>Message (optional)</span><textarea name="message" maxlength="1000" rows="2" placeholder="Share your goals"></textarea></label><button class="button button-primary" type="submit">Apply</button></form>` : ''}</article>`;
    }).join('')}</div>` : emptyState('No coaches available', 'There are no coach accounts to show yet.')}</section>`;
}

function weekDraft(weekNumber = 1) {
  return { week_number: weekNumber, sessions: [] };
}

function startEditor(program = null, sessions = []) {
  const weeks = program ? [] : [weekDraft(1)];
  if (program) {
    for (let weekNumber = 1; weekNumber <= program.duration_weeks; weekNumber += 1) {
      weeks.push({
        week_number: weekNumber,
        sessions: sessions.filter((session) => Number(session.week_number) === weekNumber).map((session) => ({ ...session })),
      });
    }
    if (!weeks.length) weeks.push(weekDraft(1));
  }
  state.editor = {
    id: program ? program.id : null,
    name: program ? program.name : '',
    sport: program ? program.sport : 'Triathlon',
    goal: program ? program.goal : '',
    description: program ? program.description : '',
    duration_weeks: program ? program.duration_weeks : 1,
    start_date: program ? program.start_date || '' : '',
    weeks,
  };
  state.editorDirty = false;
  state.view = 'editor';
  renderView();
}

function editorView() {
  const editor = state.editor;
  return `${heading(editor.id ? 'Edit program' : 'New program', 'Set up the details, then add sessions to each week.', '<button class="button button-secondary" data-action="cancel-editor">Cancel</button>')}
    <form class="editor-form" id="program-form">
      <section class="content-section form-section"><div class="section-heading"><div><p class="eyebrow">PROGRAM DETAILS</p><h2>Plan basics</h2></div></div>
        <div class="form-grid"><label class="field"><span>Program name</span><input name="name" maxlength="120" required value="${escapeHtml(editor.name)}"></label>
          <label class="field"><span>Primary sport</span><select name="sport">${(state.sports.length ? state.sports.filter((sport) => !['Strength', 'Recovery', 'Rest'].includes(sport.name)).map((sport) => sport.name) : ['Swimming', 'Cycling', 'Running', 'Triathlon', 'Duathlon', 'Aquathlon']).map((sport) => `<option${editor.sport === sport ? ' selected' : ''}>${escapeHtml(sport)}</option>`).join('')}</select></label>
          <label class="field"><span>Goal</span><input name="goal" maxlength="200" required value="${escapeHtml(editor.goal)}"></label>
          <label class="field"><span>Duration (weeks)</span><input name="duration_weeks" type="number" min="1" max="52" required value="${Number(editor.duration_weeks)}"></label>
          <label class="field"><span>Start date</span><input name="start_date" type="date" value="${escapeHtml(editor.start_date)}"></label>
          <label class="field field-wide"><span>Description and general notes</span><textarea name="description" maxlength="4000" rows="3">${escapeHtml(editor.description)}</textarea></label>
        </div>
      </section>
      <section class="content-section schedule-editor"><div class="section-heading"><div><p class="eyebrow">WEEKLY SCHEDULE</p><h2>${editor.weeks.length} ${editor.weeks.length === 1 ? 'week' : 'weeks'}</h2></div><button class="button button-secondary" type="button" data-action="add-week">Add week <span aria-hidden="true">+</span></button></div>
        <div class="week-tabs" role="tablist" aria-label="Program weeks">${editor.weeks.map((week) => `<button class="week-tab${week.week_number === state.selectedWeek ? ' active' : ''}" type="button" role="tab" aria-selected="${week.week_number === state.selectedWeek}" data-select-week="${week.week_number}">Week ${week.week_number}</button>`).join('')}</div>
        <div class="day-editor-grid">${DAYS.map((day) => `<article class="day-editor"><h3>${day}</h3>${['AM', 'PM'].map((period) => sessionEditorFields(day, period, editor.weeks.find((week) => week.week_number === state.selectedWeek)?.sessions.find((session) => session.day_of_week === day && session.session_period))).join('')}</article>`).join('')}</div>
        <div class="week-remove-row">${editor.weeks.length > 1 ? `<button class="text-button danger-text" type="button" data-action="remove-week">Remove Week ${state.selectedWeek}</button>` : '<span class="muted-copy">A schedule may contain empty sessions.</span>'}</div>
      </section>
      <div class="sticky-save"><span class="muted-copy">Changes are saved only when you select Save.</span><button class="button button-primary" type="submit">Save program</button></div>
    </form>`;
}

function sessionEditorFields(day, period, session) {
  const key = `${day}-${period}`;
  const sports = (state.sports.length ? state.sports.map((sport) => sport.name) : SPORTS).map((sport) => `<option${session && session.sport === sport ? ' selected' : ''}>${escapeHtml(sport)}</option>`).join('');
  return `<fieldset class="session-fields"><legend>${period}</legend>
    <label class="field"><span>Workout name</span><input data-session="${key}" data-field="title" maxlength="120" value="${escapeHtml(session?.title || '')}" placeholder="Empty or Rest"></label>
    <div class="compact-grid"><label class="field"><span>Discipline</span><select data-session="${key}" data-field="sport">${sports}</select></label><label class="field"><span>Minutes</span><input data-session="${key}" data-field="duration_minutes" type="number" min="0" max="1440" value="${Number(session?.duration_minutes) || ''}" placeholder="Optional"></label><label class="field"><span>Distance km</span><input data-session="${key}" data-field="distance_km" type="number" min="0" max="1000" step="0.1" value="${Number(session?.distance_km) || ''}" placeholder="Optional"></label></div>
    <details class="session-more"><summary>Details</summary><label class="field"><span>Description</span><textarea data-session="${key}" data-field="description" maxlength="2000" rows="2">${escapeHtml(session?.description || '')}</textarea></label><div class="compact-grid"><label class="field"><span>Intensity</span><input data-session="${key}" data-field="intensity" maxlength="60" value="${escapeHtml(session?.intensity || '')}"></label><label class="field"><span>Notes</span><input data-session="${key}" data-field="notes" maxlength="1000" value="${escapeHtml(session?.notes || '')}"></label></div></details>
  </fieldset>`;
}

function readEditorWeeks() {
  const editor = state.editor;
  const form = document.getElementById('program-form');
  if (form) {
    const formData = new FormData(form);
    editor.name = String(formData.get('name') || '');
    editor.sport = String(formData.get('sport') || editor.sport);
    editor.goal = String(formData.get('goal') || '');
    editor.description = String(formData.get('description') || '');
    editor.duration_weeks = Number(formData.get('duration_weeks') || editor.weeks.length);
    editor.start_date = String(formData.get('start_date') || '');
  }
  const currentWeek = editor.weeks.find((week) => week.week_number === state.selectedWeek);
  const sessionValues = new Map();
  document.querySelectorAll('[data-session]').forEach((field) => {
    const key = field.dataset.session;
    if (!sessionValues.has(key)) sessionValues.set(key, {});
    sessionValues.get(key)[field.dataset.field] = field.value;
  });
  currentWeek.sessions = [];
  sessionValues.forEach((session, key) => {
    if (!session.title.trim()) return;
    const [day, period] = key.split('-');
    currentWeek.sessions.push({
      day_of_week: day,
      session_period: period,
      title: session.title.trim(),
      sport: session.sport || 'Rest',
      duration_minutes: Number(session.duration_minutes || 0),
      distance_km: Number(session.distance_km || 0),
      description: session.description || '',
      intensity: session.intensity || '',
      notes: session.notes || '',
    });
  });
  return editor.weeks;
}

function scheduleView() {
  const program = state.currentProgram;
  const allWeeks = Array.from({ length: Number(program.duration_weeks) || 1 }, (_, index) => index + 1);
  if (!allWeeks.includes(state.selectedWeek)) state.selectedWeek = allWeeks[0] || 1;
  const sessions = state.currentSessions.filter((session) => Number(session.week_number) === state.selectedWeek);
  const isAssigned = Boolean(state.assignmentId);
  const isOwner = !isAssigned && Number(program.owner_user_id) === Number(state.user.id);
  const weekControl = `<label class="week-select-label">Week <select id="view-week">${allWeeks.map((week) => `<option value="${week}"${week === state.selectedWeek ? ' selected' : ''}>${week}</option>`).join('')}</select><span>of ${allWeeks.length}</span></label>`;
  const actions = `<div class="schedule-actions">${weekControl}<button class="button button-secondary" data-action="export-png">Save as PNG</button>${isOwner ? `<button class="button button-secondary" data-edit-program="${Number(program.id)}">Edit</button>${state.user.role === 'coach' ? `<button class="button button-primary" data-assign-program="${Number(program.id)}">Assign to athletes</button>` : ''}` : ''}</div>`;
  const details = `<section class="program-summary"><div><p class="eyebrow">${escapeHtml(program.sport)} · ${Number(program.duration_weeks)} WEEKS${isAssigned ? ' · ASSIGNED' : ''}</p><h2>${escapeHtml(program.name)}</h2><p>${escapeHtml(program.goal || '')}</p>${program.description ? `<p class="program-description">${escapeHtml(program.description)}</p>` : ''}</div>${actions}</section>`;
  const dayCards = DAYS.map((day) => {
    const slots = ['AM', 'PM'].map((period) => {
      const session = sessions.find((entry) => entry.day_of_week === day && entry.session_period === period);
      if (!session) return `<div class="session-slot is-empty"><span class="period-label">${period}</span><span class="empty-slot">No session</span></div>`;
      const isRest = isRestSession(session);
      return `<div class="session-slot${session.completed ? ' is-done' : ''}"><span class="period-label">${period}</span><div class="session-copy"><strong>${escapeHtml(session.title)}</strong><small>${escapeHtml(session.sport)}${session.duration_minutes ? ` · ${Number(session.duration_minutes)} min` : ''}${session.distance_km ? ` · ${Number(session.distance_km)} km` : ''}${session.intensity ? ` · ${escapeHtml(session.intensity)}` : ''}</small>${session.description ? `<p>${escapeHtml(session.description)}</p>` : ''}${session.notes ? `<p class="session-note">${escapeHtml(session.notes)}</p>` : ''}${session.athlete_completion_notes ? `<p class="athlete-note">My note: ${escapeHtml(session.athlete_completion_notes)}</p>` : ''}</div>${isAssigned && !isRest ? `<button class="complete-button${session.completed ? ' completed' : ''}" data-complete-session="${Number(session.id)}" data-completed="${session.completed ? 'true' : 'false'}">${session.completed ? 'Done' : 'Mark done'}</button><label class="completion-note"><span>My note</span><textarea data-completion-note="${Number(session.id)}" maxlength="2000" rows="2">${escapeHtml(session.athlete_completion_notes || '')}</textarea><button type="button" class="button button-secondary" data-save-note="${Number(session.id)}">Save note</button></label>` : isRest ? '<span class="rest-label">Rest</span>' : ''}</div>`;
    }).join('');
    return `<article class="day-card"><h3>${day}</h3>${slots}</article>`;
  }).join('');
  const trainingSessions = state.currentSessions.filter((session) => Number(session.week_number) === state.selectedWeek && !isRestSession(session));
  const total = trainingSessions.length;
  const completed = trainingSessions.filter((session) => session.completed).length;
  const progress = isAssigned ? `<p class="progress-line">Week ${state.selectedWeek}: ${completed} of ${total} workouts completed${total ? ` · ${Math.round(completed / total * 100)}%` : ''}</p>` : '';
  const exportRows = ['AM', 'PM'].map((period) => `<tr><th>${period}</th>${DAYS.map((day) => {
    const session = sessions.find((entry) => entry.day_of_week === day && entry.session_period === period);
    return `<td>${session ? `<strong>${escapeHtml(session.title)}</strong><span>${escapeHtml(session.sport)}${session.duration_minutes ? ` · ${session.duration_minutes} min` : ''}${session.distance_km ? ` · ${session.distance_km} km` : ''}</span>${session.description ? `<span>${escapeHtml(session.description)}</span>` : ''}${session.intensity ? `<span>Intensity: ${escapeHtml(session.intensity)}</span>` : ''}${session.notes ? `<span>${escapeHtml(session.notes)}</span>` : ''}` : '<span class="export-empty">No session</span>'}</td>`;
  }).join('')}</tr>`).join('');
  return `${heading('Training plan', 'A weekly view of the saved schedule.', '<button class="button button-secondary" data-view="programs">Back to programs</button>')}${details}${progress}<section class="schedule-section"><div class="schedule-grid">${dayCards}</div></section><section id="export-sheet" class="export-sheet" aria-hidden="true"><div class="export-brand">TRI<span>DAVSUR</span></div><h1>${escapeHtml(program.name)}</h1><p>${escapeHtml(program.sport)}${program.goal ? ` · ${escapeHtml(program.goal)}` : ''}</p><h2>Week ${state.selectedWeek}</h2><table><thead><tr><th>Session</th>${DAYS.map((day) => `<th>${day}</th>`).join('')}</tr></thead><tbody>${exportRows}</tbody></table><footer>TRIDAVSUR · Exported ${new Date().toLocaleDateString()}</footer></section>`;
}

function assignmentView() {
  const program = state.programs.find((item) => Number(item.id) === Number(state.assignmentProgramId));
  return `${heading('Assign program', 'Choose accepted athletes. Each athlete gets an independent schedule and progress record.', '<button class="button button-secondary" data-view="programs">Cancel</button>')}
    <section class="content-section assignment-section"><div class="section-heading"><div><p class="eyebrow">PROGRAM</p><h2>${escapeHtml(program?.name || 'Selected program')}</h2></div></div>
      ${state.athletes.length ? `<div class="selection-tools"><span id="selection-count">0 selected</span><div><button type="button" class="text-button" data-action="select-all">Select all</button><button type="button" class="text-button" data-action="select-none">Clear</button></div></div><div class="checklist">${state.athletes.map((athlete) => `<label class="check-row"><input type="checkbox" name="assignment-athlete" value="${Number(athlete.id)}"><span class="avatar">${escapeHtml(athlete.full_name.slice(0, 1).toUpperCase())}</span><span><strong>${escapeHtml(athlete.full_name)}</strong><small>${escapeHtml(athlete.email)}</small></span></label>`).join('')}</div><button class="button button-primary button-wide" id="confirm-assign" data-program-id="${Number(state.assignmentProgramId)}">Assign to selected athletes</button>` : emptyState('No accepted athletes', 'Accept athlete requests before assigning a program.', '<button class="button button-secondary" data-view="requests">Review requests</button>')}
    </section>`;
}

function profileView() {
  return `${heading('Account', 'Your TRIDAVSUR profile.')}
    <section class="content-section profile-section"><p class="eyebrow">PROFILE</p><dl><div><dt>Name</dt><dd>${escapeHtml(state.user.full_name)}</dd></div><div><dt>Email</dt><dd>${escapeHtml(state.user.email)}</dd></div><div><dt>Role</dt><dd>${escapeHtml(state.user.role)}</dd></div></dl><button class="button button-secondary" data-action="logout">Log out</button></section>`;
}

async function renderView() {
  state.loading = true;
  try {
    let content;
    switch (state.view) {
      case 'dashboard': content = await dashboardView(); break;
      case 'users': content = adminUsersView(); break;
      case 'user-detail': content = await adminUserDetailView(state.adminCurrentUserId); break;
      case 'sports': content = adminSportsView(); break;
      case 'applications': content = adminApplicationsView(); break;
      case 'audit': content = adminAuditView(); break;
      case 'programs': content = programsView(); break;
      case 'requests': content = requestsView(); break;
      case 'athletes': content = athletesView(); break;
      case 'athlete-detail': content = athleteDetailView(); break;
      case 'coaches': content = coachesView(); break;
      case 'editor': content = editorView(); break;
      case 'program': content = scheduleView(); break;
      case 'assignment': content = assignmentView(); break;
      case 'profile': content = state.user.role === 'admin' ? adminProfileView() : profileView(); break;
      default: content = await dashboardView();
    }
    shell(content);
    if (state.view === 'assignment') updateSelectionCount();
  } finally {
    state.loading = false;
  }
}

async function openProgram(id) {
  showLoading('Opening training plan');
  try {
    const [programData, sessionData] = await Promise.all([
      api(`/api/programs/${id}`),
      api(`/api/programs/${id}/sessions`),
    ]);
    state.currentProgram = programData.program;
    state.currentSessions = sessionData.sessions || [];
    state.assignmentId = sessionData.assignment_id || null;
    state.selectedWeek = 1;
    state.view = 'program';
    await renderView();
  } catch (error) {
    flash(error.message, true);
    state.view = 'programs';
    await renderView();
  }
}

async function editProgram(id) {
  showLoading('Loading saved program');
  try {
    const [programData, sessionData] = await Promise.all([api(`/api/programs/${id}`), api(`/api/programs/${id}/sessions`)]);
    startEditor(programData.program, sessionData.sessions || []);
  } catch (error) {
    flash(error.message, true);
    await renderView();
  }
}

async function openAthlete(id) {
  showLoading('Loading athlete progress');
  try {
    const result = await api(`/api/athletes/${id}`);
    state.currentAthlete = result.athlete;
    state.athleteAssignments = result.assignments || [];
    state.view = 'athlete-detail';
    await renderView();
  } catch (error) {
    flash(error.message, true);
    state.view = 'athletes';
    await renderView();
  }
}

function updateSelectionCount() {
  const count = document.querySelectorAll('input[name="assignment-athlete"]:checked').length;
  const label = document.getElementById('selection-count');
  const button = document.getElementById('confirm-assign');
  if (label) label.textContent = `${count} selected`;
  if (button) button.disabled = count === 0;
}

async function exportWeek() {
  const exportNode = document.getElementById('export-sheet');
  if (!exportNode || typeof window.html2canvas !== 'function') {
    flash('PNG export is unavailable. Reload the page and try again.', true);
    return;
  }
  try {
    const canvas = await window.html2canvas(exportNode, {
      backgroundColor: '#ffffff',
      scale: 2,
      width: 1400,
      windowWidth: 1400,
      scrollX: 0,
      scrollY: 0,
      useCORS: false,
    });
    const blob = await new Promise((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error('Could not generate the image.')), 'image/png'));
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${state.currentProgram.name.replace(/[^a-z0-9-_]+/gi, '-').replace(/^-|-$/g, '') || 'training-plan'}-week-${state.selectedWeek}.png`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    flash(`Week ${state.selectedWeek} PNG downloaded.`);
  } catch (error) {
    flash(error.message || 'Could not export this week as an image.', true);
  }
}

appRoot.addEventListener('click', async (event) => {
  const target = event.target.closest('button, a');
  if (!target || state.loading) return;
  if (target.dataset.view) {
    if (state.view === 'editor' && state.editorDirty && !window.confirm('Discard unsaved program changes?')) return;
    if (state.view === 'editor') {
      state.editor = null;
      state.editorDirty = false;
    }
    state.view = target.dataset.view;
    await renderView();
    return;
  }
  if (target.dataset.action === 'auth-admin-login') {
    renderAuth('admin-login');
    return;
  }
  if (target.dataset.action === 'auth-user-login') {
    renderAuth('login');
    return;
  }
  if (target.dataset.action === 'auth-toggle') {
    renderAuth(document.querySelector('[name="role"]') ? 'login' : 'register');
    return;
  }
  if (target.dataset.action === 'new-program') {
    state.selectedWeek = 1;
    startEditor();
    return;
  }
  if (target.dataset.action === 'cancel-editor') {
    if (state.editorDirty && !window.confirm('Discard unsaved program changes?')) return;
    state.editor = null;
    state.editorDirty = false;
    state.view = 'programs';
    await renderView();
    return;
  }
  if (target.dataset.action === 'add-week') {
    readEditorWeeks();
    const nextWeek = Math.max(...state.editor.weeks.map((week) => week.week_number)) + 1;
    if (nextWeek > 52) return flash('Programs can contain up to 52 weeks.', true);
    state.editor.weeks.push(weekDraft(nextWeek));
    state.editor.duration_weeks = nextWeek;
    state.editorDirty = true;
    state.selectedWeek = nextWeek;
    await renderView();
    return;
  }
  if (target.dataset.action === 'remove-week') {
    if (state.editor.weeks.length < 2) return;
    if (!window.confirm(`Remove Week ${state.selectedWeek} from this draft?`)) return;
    state.editor.weeks = state.editor.weeks.filter((week) => week.week_number !== state.selectedWeek);
    state.editor.weeks.forEach((week, index) => { week.week_number = index + 1; });
    state.editor.duration_weeks = state.editor.weeks.length;
    state.editorDirty = true;
    state.selectedWeek = state.editor.weeks[0].week_number;
    await renderView();
    return;
  }
  if (target.dataset.selectWeek) {
    readEditorWeeks();
    state.selectedWeek = Number(target.dataset.selectWeek);
    await renderView();
    return;
  }
  if (target.dataset.openProgram) return openProgram(Number(target.dataset.openProgram));
  if (target.dataset.athlete) return openAthlete(Number(target.dataset.athlete));
  if (target.dataset.editProgram) return editProgram(Number(target.dataset.editProgram));
  if (target.dataset.assignProgram) {
    state.assignmentProgramId = Number(target.dataset.assignProgram);
    state.view = 'assignment';
    await renderView();
    return;
  }
  if (target.dataset.duplicateProgram) {
    try {
      const result = await api(`/api/programs/${target.dataset.duplicateProgram}/duplicate`, { method: 'POST' });
      flash(result.message);
      await loadWorkspace();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (target.dataset.deleteProgram) {
    if (!window.confirm('Delete this program? This cannot be undone.')) return;
    try {
      const result = await api(`/api/programs/${target.dataset.deleteProgram}`, { method: 'DELETE' });
      flash(result.message);
      await loadWorkspace();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (target.dataset.adminUserDetail) {
    state.adminCurrentUserId = Number(target.dataset.adminUserDetail);
    state.view = 'user-detail';
    await renderView();
    return;
  }
  if (target.dataset.adminUserStatus) {
    const status = target.dataset.status;
    if (!window.confirm(status === 'SUSPENDED' ? 'Suspend this account? Existing sessions will be invalidated.' : 'Reactivate this account?')) return;
    try {
      await api(`/api/admin/users/${target.dataset.adminUserStatus}/status`, { method: 'PATCH', body: JSON.stringify({ account_status: status }) });
      flash(status === 'SUSPENDED' ? 'Account suspended.' : 'Account reactivated.');
      await renderAdminWorkspace();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (target.dataset.adminUserDelete) {
    if (!window.confirm('Delete this coach or athlete account? Associated application and training relationships will be removed.')) return;
    try {
      await api(`/api/admin/users/${target.dataset.adminUserDelete}`, { method: 'DELETE' });
      flash('Account deleted.');
      await renderAdminWorkspace();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (target.dataset.adminSportEdit) {
    const sport = state.adminSports.find((entry) => Number(entry.id) === Number(target.dataset.adminSportEdit));
    state.adminSportEdit = sport || null;
    await renderView();
    return;
  }
  if (target.dataset.action === 'cancel-sport-edit') {
    state.adminSportEdit = null;
    await renderView();
    return;
  }
  if (target.dataset.adminSportStatus) {
    const status = target.dataset.status;
    if (!window.confirm(`${status === 'INACTIVE' ? 'Deactivate' : 'Activate'} this sport?`)) return;
    try {
      await api(`/api/admin/sports/${target.dataset.adminSportStatus}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
      flash(status === 'INACTIVE' ? 'Sport deactivated.' : 'Sport activated.');
      await renderAdminWorkspace();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (target.dataset.adminSportDelete) {
    if (!window.confirm('Delete this sport? Deletion is only allowed when no training records reference it.')) return;
    try {
      await api(`/api/admin/sports/${target.dataset.adminSportDelete}`, { method: 'DELETE' });
      flash('Sport deleted.');
      state.adminSportEdit = null;
      await renderAdminWorkspace();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (target.dataset.adminApplication) {
    const status = target.dataset.status;
    if (!window.confirm(`${status === 'accepted' ? 'Approve' : 'Reject'} this coach application?`)) return;
    try {
      await api(`/api/admin/applications/${target.dataset.adminApplication}`, { method: 'PUT', body: JSON.stringify({ status }) });
      flash(status === 'accepted' ? 'Application approved.' : 'Application rejected.');
      await renderAdminWorkspace();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (target.dataset.applicationId) {
    target.disabled = true;
    try {
      const result = await api(`/api/coach-applications/${target.dataset.applicationId}`, {
        method: 'PUT', body: JSON.stringify({ status: target.dataset.applicationStatus }),
      });
      flash(result.message);
      await loadWorkspace();
    } catch (error) { target.disabled = false; flash(error.message, true); }
    return;
  }
  if (target.dataset.action === 'select-all' || target.dataset.action === 'select-none') {
    document.querySelectorAll('input[name="assignment-athlete"]').forEach((input) => { input.checked = target.dataset.action === 'select-all'; });
    updateSelectionCount();
    return;
  }
  if (target.id === 'confirm-assign') {
    const athleteIds = Array.from(document.querySelectorAll('input[name="assignment-athlete"]:checked'), (input) => Number(input.value));
    if (!athleteIds.length) return;
    if (!window.confirm(`Assign this program to ${athleteIds.length} ${athleteIds.length === 1 ? 'athlete' : 'athletes'}?`)) return;
    target.disabled = true;
    target.textContent = 'Assigning...';
    try {
      const result = await api(`/api/programs/${target.dataset.programId}/assignments`, { method: 'POST', body: JSON.stringify({ athlete_ids: athleteIds }) });
      flash(result.message, result.failed > 0);
      state.view = 'programs';
      await loadWorkspace();
    } catch (error) { target.disabled = false; target.textContent = 'Assign to selected athletes'; flash(error.message, true); }
    return;
  }
  if (target.dataset.saveNote) {
    const noteField = document.querySelector(`[data-completion-note="${target.dataset.saveNote}"]`);
    if (!noteField) return;
    target.disabled = true;
    try {
      const result = await api(`/api/assignment-sessions/${target.dataset.saveNote}/complete`, {
        method: 'PUT',
        body: JSON.stringify({ athlete_completion_notes: noteField.value }),
      });
      flash('Workout note saved.');
      const index = state.currentSessions.findIndex((session) => Number(session.id) === Number(target.dataset.saveNote));
      if (index >= 0) state.currentSessions[index] = result.session;
      await renderView();
    } catch (error) {
      target.disabled = false;
      flash(error.message, true);
    }
    return;
  }
  if (target.dataset.completeSession) {
    target.disabled = true;
    const completed = target.dataset.completed !== 'true';
    try {
      const result = await api(`/api/assignment-sessions/${target.dataset.completeSession}/complete`, { method: 'PUT', body: JSON.stringify({ completed }) });
      flash(result.message);
      const index = state.currentSessions.findIndex((session) => Number(session.id) === Number(target.dataset.completeSession));
      if (index >= 0) state.currentSessions[index] = result.session;
      await renderView();
    } catch (error) { target.disabled = false; flash(error.message, true); }
    return;
  }
  if (target.dataset.action === 'export-png') return exportWeek();
  if (target.dataset.action === 'logout') {
    target.disabled = true;
    try {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      state.programs = [];
      state.currentProgram = null;
      renderAuth('login');
    } catch (error) { target.disabled = false; flash(error.message, true); }
  }
});

appRoot.addEventListener('change', async (event) => {
  if (state.view === 'editor' && event.target.closest('#program-form')) state.editorDirty = true;
  if (event.target.name === 'assignment-athlete') updateSelectionCount();
  if (event.target.id === 'view-week') {
    state.selectedWeek = Number(event.target.value);
    await renderView();
  }
});

appRoot.addEventListener('submit', async (event) => {
  if (event.target.id === 'admin-users-filter') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    state.adminFilters = values;
    await renderAdminWorkspace();
    return;
  }
  if (event.target.id === 'admin-audit-filter') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    const query = new URLSearchParams(values);
    try {
      state.adminAudit = (await api(`/api/admin/audit?limit=100&${query}`)).logs || [];
      await renderView();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (event.target.id === 'admin-sport-form') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    try {
      const editing = !!state.adminSportEdit;
      if (editing) await api(`/api/admin/sports/${state.adminSportEdit.id}`, { method: 'PUT', body: JSON.stringify(values) });
      else await api('/api/admin/sports', { method: 'POST', body: JSON.stringify(values) });
      state.adminSportEdit = null;
      flash(editing ? 'Sport updated.' : 'Sport saved.');
      await renderAdminWorkspace();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (event.target.id === 'admin-user-edit') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    try {
      await api(`/api/admin/users/${state.adminCurrentUserId}`, { method: 'PUT', body: JSON.stringify(values) });
      flash('User updated.');
      await renderView();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (event.target.id === 'admin-profile-form') {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    try {
      const result = await api('/api/admin/profile', { method: 'PUT', body: JSON.stringify(values) });
      state.user = result.user;
      flash(result.message);
      await renderView();
    } catch (error) { flash(error.message, true); }
    return;
  }
  if (event.target.matches('.apply-form')) {
    event.preventDefault();
    const submit = event.target.querySelector('[type="submit"]');
    submit.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(event.target));
      const result = await api('/api/coach-applications', {
        method: 'POST',
        body: JSON.stringify({ coach_id: Number(event.target.dataset.coachId), message: values.message || '' }),
      });
      flash(result.message);
      await loadWorkspace();
    } catch (error) { submit.disabled = false; flash(error.message, true); }
  }
  if (event.target.id === 'program-form') {
    event.preventDefault();
    const form = event.target;
    const submit = form.querySelector('[type="submit"]');
    const weeks = readEditorWeeks();
    const values = Object.fromEntries(new FormData(form));
    const payload = { ...values, duration_weeks: Number(values.duration_weeks), weeks };
    submit.disabled = true;
    submit.textContent = 'Saving...';
    try {
      const result = await api(state.editor.id ? `/api/programs/${state.editor.id}` : '/api/programs', {
        method: state.editor.id ? 'PUT' : 'POST',
        body: JSON.stringify(payload),
      });
      flash(result.message);
      state.editor = null;
      state.editorDirty = false;
      state.view = 'programs';
      await loadWorkspace();
    } catch (error) {
      submit.disabled = false;
      submit.textContent = 'Save program';
      flash(error.message, true);
    }
  }
});

appRoot.addEventListener('input', (event) => {
  if (state.view === 'editor' && event.target.closest('#program-form')) state.editorDirty = true;
});

window.addEventListener('beforeunload', (event) => {
  if (!state.editorDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

async function init() {
  try {
    const session = await api('/api/auth/me');
    if (!session.user) return renderAuth('login');
    state.user = session.user;
    await loadWorkspace();
  } catch {
    renderAuth('login');
  }
}

init();
