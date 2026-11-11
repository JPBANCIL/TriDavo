const appRoot = document.getElementById('app');
const state = {
  user: null,
  programs: [],
  coaches: [],
  applications: [],
  athletes: []
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    },
    ...options
  });

  const data = await response.text();
  const json = data ? JSON.parse(data) : {};

  if (!response.ok) {
    throw new Error(json.message || 'Unable to complete the request.');
  }

  return json;
}

function showMessage(message, isError = false) {
  const existing = document.querySelector('.message');
  if (existing) existing.remove();
  const node = document.createElement('div');
  node.className = `message${isError ? ' error' : ''}`;
  node.textContent = message;
  const first = document.querySelector('.container');
  if (first) first.prepend(node);
}

function renderAuth() {
  appRoot.innerHTML = `
    <div class="auth-shell">
      <div class="card auth-card">
        <div class="brand">TRI<span>DAVSUR</span></div>
        <h2 style="margin: 22px 0 8px;">Welcome</h2>
        <p class="muted" style="margin-bottom: 18px;">Coach and athlete training tools in one place.</p>
        <form id="auth-form"></form>
      </div>
    </div>
  `;

  const form = document.getElementById('auth-form');
  form.innerHTML = `
    <div class="field">
      <label for="full_name">Full name</label>
      <input id="full_name" name="full_name" placeholder="Alex Coach" required />
    </div>
    <div class="field">
      <label for="email">Email</label>
      <input id="email" name="email" type="email" placeholder="name@example.com" required />
    </div>
    <div class="field">
      <label for="password">Password</label>
      <input id="password" name="password" type="password" minlength="8" placeholder="At least 8 characters" required />
    </div>
    <div class="field">
      <label for="role">Role</label>
      <select id="role" name="role">
        <option value="athlete">Athlete</option>
        <option value="coach">Coach</option>
      </select>
    </div>
    <button class="btn primary" type="submit" style="width:100%; margin-bottom: 12px;">Create account</button>
    <button class="btn secondary" type="button" id="toggle-mode" style="width:100%;">Already have an account? Log in</button>
  `;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    try {
      const response = await api('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify(data)
      });
      state.user = response.user;
      await loadDashboard();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  document.getElementById('toggle-mode').addEventListener('click', renderLogin);
}

function renderLogin() {
  appRoot.innerHTML = `
    <div class="auth-shell">
      <div class="card auth-card">
        <div class="brand">TRI<span>DAVSUR</span></div>
        <h2 style="margin: 22px 0 8px;">Log in</h2>
        <p class="muted" style="margin-bottom: 18px;">Access your training dashboard.</p>
        <form id="login-form"></form>
      </div>
    </div>
  `;

  const form = document.getElementById('login-form');
  form.innerHTML = `
    <div class="field">
      <label for="login-email">Email</label>
      <input id="login-email" name="email" type="email" required />
    </div>
    <div class="field">
      <label for="login-password">Password</label>
      <input id="login-password" name="password" type="password" required />
    </div>
    <button class="btn primary" type="submit" style="width:100%; margin-bottom: 12px;">Log in</button>
    <button class="btn secondary" type="button" id="to-register" style="width:100%;">Need an account? Register</button>
  `;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    try {
      const response = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify(data)
      });
      state.user = response.user;
      await loadDashboard();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  document.getElementById('to-register').addEventListener('click', renderAuth);
}

async function loadDashboard() {
  if (!state.user) {
    const session = await api('/api/auth/me').catch(() => ({ user: null }));
    state.user = session.user || null;
    if (!state.user) {
      renderLogin();
      return;
    }
  }

  try {
    const [programsResponse, coachesResponse, appResponse] = await Promise.all([
      api('/api/programs'),
      api('/api/coaches').catch(() => ({ coaches: [] })),
      api('/api/coach-applications').catch(() => ({ applications: [] }))
    ]);

    state.programs = programsResponse.programs || [];
    state.coaches = coachesResponse.coaches || [];
    state.applications = appResponse.applications || [];

    if (state.user.role === 'coach') {
      const athleteResponse = await api('/api/athletes').catch(() => ({ athletes: [] }));
      state.athletes = athleteResponse.athletes || [];
    }

    renderDashboard();
  } catch (error) {
    showMessage(error.message, true);
  }
}

function renderDashboard() {
  const user = state.user;
  const programCount = state.programs.length;
  const summaryCards = user.role === 'coach'
    ? [
        { label: 'Programs', value: programCount },
        { label: 'Athletes', value: state.athletes.length },
        { label: 'Applications', value: state.applications.length },
      ]
    : [
        { label: 'Programs', value: programCount },
        { label: 'Assigned', value: state.programs.filter((program) => program.assignment_id).length },
        { label: 'Coaches', value: state.coaches.length },
      ];

  appRoot.innerHTML = `
    <div class="container">
      <div class="topbar">
        <div>
          <div class="brand">TRI<span>DAVSUR</span></div>
          <h2 style="margin: 12px 0 0;">${user.full_name}</h2>
        </div>
        <div class="row">
          <button class="btn muted" id="logout">Log out</button>
        </div>
      </div>

      <div class="summary" style="margin-bottom: 20px;">
        ${summaryCards.map((card) => `
          <div class="stat">
            <div class="label">${card.label}</div>
            <div class="value">${card.value}</div>
          </div>
        `).join('')}
      </div>

      <div class="grid two-col" style="margin-bottom: 20px;">
        ${user.role === 'coach' ? renderCoachPanel() : renderAthletePanel()}
      </div>
    </div>
  `;

  document.getElementById('logout').addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST' });
      state.user = null;
      renderLogin();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  if (user.role === 'coach') {
    document.getElementById('coach-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(event.target));
      const athleteIds = Array.from(document.querySelectorAll('input[name="athlete_id"]:checked')).map((checkbox) => Number(checkbox.value));
      data.athlete_ids = athleteIds;
      data.weeks = [{ week_number: 1, sessions: [{ day_of_week: 'Monday', session_period: 'AM', title: 'Base run', sport: data.sport, description: 'Aerobic run', duration_minutes: 30 }] }];

      try {
        const response = await api('/api/programs', {
          method: 'POST',
          body: JSON.stringify(data)
        });
        showMessage(response.message || 'Program created.');
        await loadDashboard();
      } catch (error) {
        showMessage(error.message, true);
      }
    });

    document.querySelectorAll('[data-accept]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          const response = await api(`/api/coach-applications/${button.dataset.accept}`, {
            method: 'PUT',
            body: JSON.stringify({ status: 'accepted' })
          });
          showMessage(response.message || 'Application accepted.');
          await loadDashboard();
        } catch (error) {
          showMessage(error.message, true);
        }
      });
    });
  }

  if (user.role === 'athlete') {
    document.getElementById('coach-apply-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.target;
      const data = Object.fromEntries(new FormData(form));
      try {
        const response = await api('/api/coach-applications', {
          method: 'POST',
          body: JSON.stringify({ coach_id: Number(data.coach_id), message: data.message || '' })
        });
        showMessage(response.message || 'Application submitted.');
        await loadDashboard();
      } catch (error) {
        showMessage(error.message, true);
      }
    });
  }
}

function renderCoachPanel() {
  const athleteOptions = state.athletes.length
    ? state.athletes.map((athlete) => `
      <label class="field" style="display:flex; align-items:center; gap:8px; margin:0;">
        <input type="checkbox" name="athlete_id" value="${athlete.id}" />
        <span>${athlete.full_name}</span>
      </label>
    `).join('')
    : '<div class="muted">No accepted athletes yet.</div>';

  const applicationCards = state.applications.length
    ? state.applications.map((application) => `
      <div class="item">
        <h3>${application.athlete_name || 'Athlete'}</h3>
        <div class="meta">${application.message || 'No note.'}</div>
        <div class="row" style="margin-top: 12px;">
          <span class="badge ${application.status === 'accepted' ? 'success' : application.status === 'rejected' ? 'danger' : ''}">${application.status}</span>
          ${application.status === 'pending' ? `<button class="btn accent" data-accept="${application.id}">Accept</button>` : ''}
        </div>
      </div>
    `).join('')
    : '<div class="muted">No athlete applications yet.</div>';

  return `
    <div class="card">
      <h3>Coach dashboard</h3>
      <form id="coach-form">
        <div class="field">
          <label>Program name</label>
          <input name="name" required />
        </div>
        <div class="field">
          <label>Sport</label>
          <select name="sport">
            <option>Triathlon</option>
            <option>Running</option>
            <option>Cycling</option>
            <option>Swimming</option>
            <option>Duathlon</option>
            <option>Aquathlon</option>
          </select>
        </div>
        <div class="field">
          <label>Goal</label>
          <input name="goal" required />
        </div>
        <div class="field">
          <label>Duration (weeks)</label>
          <input type="number" name="duration_weeks" min="1" value="1" required />
        </div>
        <div class="field">
          <label>Start date</label>
          <input type="date" name="start_date" />
        </div>
        <div class="field">
          <label>Assign to athletes</label>
          ${athleteOptions}
        </div>
        <button class="btn primary" type="submit">Create program</button>
      </form>
    </div>
    <div class="card">
      <h3>Athlete applications</h3>
      <div class="list">
        ${applicationCards}
      </div>
    </div>
  `;
}

function renderAthletePanel() {
  const coachOptions = state.coaches.length
    ? state.coaches.map((coach) => `<option value="${coach.id}">${coach.full_name}</option>`).join('')
    : '<option value="">No coaches available</option>';

  const programCards = state.programs.length
    ? state.programs.map((program) => `
      <div class="item">
        <h4>${program.name}</h4>
        <div class="meta">${program.sport} • ${program.goal || 'General training'}</div>
        <div style="margin-top:10px;">
          <span class="badge ${program.assignment_id ? 'success' : ''}">${program.assignment_id ? 'Assigned' : 'Personal'}</span>
        </div>
      </div>
    `).join('')
    : '<div class="muted">No programs yet.</div>';

  return `
    <div class="card">
      <h3>My programs</h3>
      <div class="list">${programCards}</div>
    </div>
    <div class="card">
      <h3>Apply to a coach</h3>
      <form id="coach-apply-form">
        <div class="field">
          <label>Coach</label>
          <select name="coach_id">${coachOptions}</select>
        </div>
        <div class="field">
          <label>Message</label>
          <textarea name="message" rows="3" placeholder="Tell the coach a little about your goals."></textarea>
        </div>
        <button class="btn accent" type="submit">Submit application</button>
      </form>
    </div>
  `;
}

(async function init() {
  try {
    const session = await api('/api/auth/me');
    state.user = session.user;
    if (state.user) {
      await loadDashboard();
    } else {
      renderLogin();
    }
  } catch (error) {
    renderLogin();
  }
})();
