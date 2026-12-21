// ─────────────────────────────────────────────
//  CIBODY AI v2.1 — Auth & Token Yönetimi
// ─────────────────────────────────────────────

const TOKEN_KEY = 'cibody_token';
const USER_KEY  = 'cibody_user';

function saveAuth(token, user) {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    if (typeof refreshFileCookie === 'function') refreshFileCookie();
}

function getToken() { 
    try {
        const t = localStorage.getItem(TOKEN_KEY);
        return (t && t !== 'undefined' && t !== 'null') ? t : null;
    } catch(e) {
        return null;
    }
}

function getUser() { 
    try {
        const u = localStorage.getItem(USER_KEY); 
        if (!u || u === 'undefined' || u === 'null') return null;
        return JSON.parse(u); 
    } catch(e) {
        console.warn("Kullanıcı verisi ayrıştırılamadı:", e);
        try { localStorage.removeItem(USER_KEY); } catch(_) {}
        return null;
    }
}

function clearAuth() {
    try {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(USER_KEY);
    } catch(e) {}
}

function authHeaders() {
    const token = getToken();
    return token ? { 'Authorization': `Bearer ${token}` } : {};
}

async function authFetch(url, options = {}) {
    const isGet = !options.method || options.method.toUpperCase() === 'GET';
    // Cache-Control headers sadece GET isteklerinde — POST/PUT FormData isteklerinde ekleme, multipart boundary'yi bozar
    const cacheHeaders = isGet ? { 'Cache-Control': 'no-cache, no-store, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0' } : {};
    options.headers = { ...cacheHeaders, ...authHeaders(), ...(options.headers || {}) };
    if (isGet) {
        const separator = url.includes('?') ? '&' : '?';
        url = url + separator + 't=' + Date.now();
    }

    // Guvenli Zaman Asimi (Timeout) - Sonsuza kadar takilmayi onler
    const timeoutMs = options.timeout || (isGet ? 10000 : 25000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    if (!options.signal) {
        options.signal = controller.signal;
    }

    try {
        const res = await fetch(url, options);
        clearTimeout(timer);
        if (res.status === 401) {
            clearAuth();
            showLoginView();
            throw new Error('Oturum süresi doldu');
        }
        return res;
    } catch(err) {
        clearTimeout(timer);
        if (err.name === 'AbortError') {
            throw new Error('Ağ zaman aşımı (Sunucu yanıt vermedi)');
        }
        throw err;
    }
}

// ─────────────────────────────────────────────
//  Login / Logout
// ─────────────────────────────────────────────
async function login(e) {
    e && e.preventDefault();
    const email    = document.getElementById('loginEmail').value.trim();
    const password = document.getElementById('loginPassword').value;
    const btn      = document.getElementById('loginBtn');
    const errEl    = document.getElementById('loginError');
    errEl.classList.add('hidden');

    if (!email || !password) {
        errEl.textContent = (typeof t === 'function') ? t('login.error_required') : 'E-posta ve şifre zorunludur.';
        errEl.classList.remove('hidden');
        return;
    }

    btn.disabled = true;
    const loggingInText = (typeof t === 'function') ? t('login.logging_in') : 'Giriş yapılıyor...';
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin mr-2"></i>${loggingInText}`;

    try {
        const res = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        });
        const data = await res.json();
        if (!res.ok) {
            errEl.textContent = data.detail || ((typeof t === 'function') ? t('login.error_default') : 'Giriş başarısız.');
            errEl.classList.remove('hidden');
            return;
        }
        saveAuth(data.access_token, { id: data.user_id, name: data.name, role: data.role, email: email, phone: data.phone || '', address: data.address || '' });
        afterLogin(data.role, data.name);
    } catch (err) {
        errEl.textContent = (typeof t === 'function') ? t('common.error') : 'Sunucuya bağlanılamadı.';
        errEl.classList.remove('hidden');
    } finally {
        btn.disabled = false;
        const btnText = (typeof t === 'function') ? t('login.btn_submit') : 'Giriş Yap';
        btn.innerHTML = `<i class="fa-solid fa-right-to-bracket mr-2"></i>${btnText}`;
    }
}

function logout() {
    try { fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }); } catch(e) {}
    clearAuth();
    showLoginView();
}

function afterLogin(role, name) {
    if (typeof applyTranslations === 'function') {
        applyTranslations();
    }
    if (role === 'superadmin') {
        showAdminView(name);
    } else if (role === 'orthotist') {
        // Ortez-protez uzmanı yalnızca kendisine gelen siparişleri görür
        if (typeof showAdminOrders === 'function') showAdminOrders();
    } else {
        showDashboard();
    }
}

// ─────────────────────────────────────────────
//  View Controller
// ─────────────────────────────────────────────
function showLoginView() {
    const login = document.getElementById('loginView');
    const app = document.getElementById('appView');
    const admin = document.getElementById('adminView');
    if (login) login.classList.remove('hidden');
    if (app) app.classList.add('hidden');
    if (admin) admin.classList.add('hidden');
}

function showAppView() {
    const login = document.getElementById('loginView');
    const app = document.getElementById('appView');
    const admin = document.getElementById('adminView');
    if (login) login.classList.add('hidden');
    if (app) app.classList.remove('hidden');
    if (admin) admin.classList.add('hidden');
}

function showAdminView(name) {
    const login = document.getElementById('loginView');
    const app = document.getElementById('appView');
    const admin = document.getElementById('adminView');
    if (login) login.classList.add('hidden');
    if (app) app.classList.add('hidden');
    if (admin) admin.classList.remove('hidden');
    const el = document.getElementById('adminWelcomeName');
    if (el) el.textContent = name;
    if (typeof loadAdminDashboard === 'function') loadAdminDashboard();
}

// ─────────────────────────────────────────────
//  Admin Panel
// ─────────────────────────────────────────────
let editingUserId = null;

async function loadAdminDashboard() {
    try {
        const [statsRes, usersRes, orthRes] = await Promise.all([
            authFetch('/api/admin/stats'),
            authFetch('/api/admin/users'),
            authFetch('/api/admin/orthotists')
        ]);
        const stats = await statsRes.json();
        const users = await usersRes.json();
        const orthotists = orthRes.ok ? await orthRes.json() : [];
        window._adminUsers = {};
        users.forEach(u => { window._adminUsers[u.id] = Object.assign({ role: 'therapist' }, u); });
        orthotists.forEach(o => { window._adminUsers[o.id] = Object.assign({ role: 'orthotist' }, o); });
        window._adminOrthotists = orthotists;
        fillOrthotistSelect('newTherapistOrthotist', '');
        renderOrthotistTable(orthotists);

        document.getElementById('adminStatTherapists').textContent = stats.total_therapists || 0;
        document.getElementById('adminStatPatients').textContent   = stats.total_patients   || 0;
        document.getElementById('adminStatMonthly').textContent    = stats.monthly_analyses || 0;
        document.getElementById('adminStatYearly').textContent     = stats.yearly_analyses  || 0;

        renderTherapistTable(users);
    } catch (err) {
        console.error('Admin dashboard yüklenemedi:', err);
    }
}

function renderTherapistTable(users) {
    const tbody = document.getElementById('therapistTableBody');
    if (!tbody) return;
    if (users.length === 0) {
        tbody.innerHTML = '<tr><td colspan="8" class="text-center py-8 text-slate-400">Henüz terapist eklenmemiş.</td></tr>';
        return;
    }
    tbody.innerHTML = users.map(u => `
        <tr class="border-b border-slate-100 hover:bg-slate-50 transition-colors">
            <td class="py-3 px-3 text-sm font-bold text-slate-800">${escapeHtml(u.name)}</td>
            <td class="py-3 px-3 text-sm text-slate-500">${escapeHtml(u.email)}</td>
            <td class="py-3 px-3 text-center">
                <span class="px-2 py-1 rounded-full text-xs font-bold ${u.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-600'}">
                    ${u.is_active ? 'Aktif' : 'Pasif'}
                </span>
            </td>
            <td class="py-3 px-3 text-center text-sm text-slate-600">${u.patient_count}</td>
            <td class="py-3 px-3 text-center text-sm">
                <span class="${u.monthly_analyses >= u.monthly_limit ? 'text-red-600 font-bold' : 'text-slate-600'}">
                    ${u.monthly_analyses} / ${u.monthly_limit}
                </span>
            </td>
            <td class="py-3 px-3 text-sm">${u.orthotist_name
                ? `<span class="px-2 py-1 rounded-lg bg-amber-50 text-amber-700 text-xs font-bold">${escapeHtml(u.orthotist_name)}</span>`
                : '<span class="text-xs text-slate-400">— Atanmadı —</span>'}</td>
            <td class="py-3 px-3 text-sm text-slate-400">${new Date(u.created_at).toLocaleDateString('tr-TR')}</td>
            <td class="py-3 px-3 text-right flex justify-end gap-2">
                <button onclick="viewTherapistDetail(${u.id})" class="bg-slate-100 hover:bg-slate-200 text-slate-700 px-3 py-1 rounded-lg text-xs font-bold transition">Detay</button>
                <button onclick="openEditUser(${Number(u.id)})" class="bg-indigo-50 hover:bg-indigo-100 text-indigo-900 px-3 py-1 rounded-lg text-xs font-bold transition">Düzenle</button>
                <button onclick="deleteTherapist(${u.id})" class="text-slate-300 hover:text-red-500 hover:bg-red-50 w-7 h-7 rounded-lg flex items-center justify-center transition">
                    <i class="fa-solid fa-trash text-xs"></i>
                </button>
            </td>
        </tr>
    `).join('');
}

async function viewTherapistDetail(userId) {
    try {
        const res = await authFetch(`/api/admin/users/${userId}`);
        const data = await res.json();
        const modal = document.getElementById('therapistDetailModal');
        document.getElementById('detailModalName').textContent = data.name;
        document.getElementById('detailModalEmail').textContent = data.email;
        const tbody = document.getElementById('detailPatientTableBody');
        tbody.innerHTML = data.patients.length === 0
            ? '<tr><td colspan="4" class="text-center py-6 text-slate-400">Kayıtlı hasta yok.</td></tr>'
            : data.patients.map(p => `
                <tr class="border-b border-slate-100 hover:bg-slate-50">
                    <td class="py-2 px-3 text-sm font-bold">${escapeHtml(p.name)}</td>
                    <td class="py-2 px-3 text-sm text-slate-500">${p.age} Yaş, ${p.weight} kg</td>
                    <td class="py-2 px-3 text-sm text-slate-500">${p.phone || '-'}</td>
                    <td class="py-2 px-3 text-sm text-center">${p.posture_count} analiz</td>
                </tr>
            `).join('');
        modal.classList.remove('hidden');
    } catch (err) {
        alert('Detay yüklenemedi.');
    }
}

// Uzman seçim kutusunu mevcut ortez-protez uzmanlarıyla doldurur
function fillOrthotistSelect(selectId, selectedId) {
    const sel = document.getElementById(selectId);
    if (!sel) return;
    const list = Array.isArray(window._adminOrthotists) ? window._adminOrthotists : [];
    sel.innerHTML = '<option value="">— Atanmadı —</option>' + list.map(o =>
        `<option value="${Number(o.id)}">${escapeHtml(o.name)}${o.is_active ? '' : ' (pasif)'}</option>`).join('');
    sel.value = selectedId ? String(selectedId) : '';
}

function openEditUser(id) {
    const u = window._adminUsers && window._adminUsers[id];
    if (!u) return;
    editingUserId = id;
    const isOrth = u.role === 'orthotist';
    document.getElementById('editTherapistTitle').textContent = isOrth ? 'Ortez-Protez Uzmanı Düzenle' : 'Terapist Düzenle';
    document.getElementById('editTherapistName').value   = u.name || '';
    document.getElementById('editTherapistEmail').value  = u.email || '';
    document.getElementById('editTherapistLimit').value  = Number(u.monthly_limit) || 0;
    document.getElementById('editTherapistActive').checked = !!u.is_active;
    document.getElementById('editTherapistPassword').value = '';
    document.getElementById('editTherapistLimitWrap').classList.toggle('hidden', isOrth);
    document.getElementById('editTherapistOrthotistWrap').classList.toggle('hidden', isOrth);
    if (!isOrth) fillOrthotistSelect('editTherapistOrthotist', u.orthotist_id);
    document.getElementById('editTherapistModal').classList.remove('hidden');
}
// Eski çağrılar için
function openEditTherapist(id) { openEditUser(id); }

async function saveTherapist() {
    const u = (window._adminUsers && window._adminUsers[editingUserId]) || {};
    const body = {
        name: document.getElementById('editTherapistName').value,
        email: document.getElementById('editTherapistEmail').value,
        is_active: document.getElementById('editTherapistActive').checked,
    };
    if (u.role !== 'orthotist') {
        body.monthly_limit = parseInt(document.getElementById('editTherapistLimit').value);
        const oid = document.getElementById('editTherapistOrthotist').value;
        body.orthotist_id = oid ? parseInt(oid) : null;
    }
    const pass = document.getElementById('editTherapistPassword').value;
    if (pass) body.password = pass;

    try {
        const res = await authFetch(`/api/admin/users/${editingUserId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if (res.ok) {
            document.getElementById('editTherapistModal').classList.add('hidden');
            loadAdminDashboard();
        } else {
            const data = await res.json().catch(() => ({}));
            alert(data.detail || 'Kayıt hatası.');
        }
    } catch (err) { alert('Kayıt hatası.'); }
}

async function createTherapist() {
    const name  = document.getElementById('newTherapistName').value.trim();
    const email = document.getElementById('newTherapistEmail').value.trim();
    const pass  = document.getElementById('newTherapistPassword').value;
    const limit = parseInt(document.getElementById('newTherapistLimit').value) || 100;
    const orthSel = document.getElementById('newTherapistOrthotist');
    const orthotist_id = orthSel && orthSel.value ? parseInt(orthSel.value) : null;
    if (!name || !email || !pass) { alert('Tüm alanlar zorunludur.'); return; }

    try {
        const res = await authFetch('/api/admin/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, email, password: pass, monthly_limit: limit, role: 'therapist', orthotist_id })
        });
        const data = await res.json();
        if (res.ok) {
            document.getElementById('newTherapistModal').classList.add('hidden');
            document.getElementById('newTherapistName').value = '';
            document.getElementById('newTherapistEmail').value = '';
            document.getElementById('newTherapistPassword').value = '';
            document.getElementById('newTherapistLimit').value = '100';
            loadAdminDashboard();
        } else { alert(data.detail || 'Hata.'); }
    } catch (err) { alert('Sunucu hatası.'); }
}

function renderOrthotistTable(list) {
    const tbody = document.getElementById('orthotistTableBody');
    if (!tbody) return;
    if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center py-8 text-slate-400">Henüz ortez-protez uzmanı eklenmemiş.</td></tr>';
        return;
    }
    tbody.innerHTML = list.map(o => `
        <tr class="border-b border-slate-100 hover:bg-slate-50 transition-colors">
            <td class="py-3 px-3 text-sm font-bold text-slate-800">${escapeHtml(o.name)}</td>
            <td class="py-3 px-3 text-sm text-slate-500">${escapeHtml(o.email)}</td>
            <td class="py-3 px-3 text-center">
                <span class="px-2 py-1 rounded-full text-xs font-bold ${o.is_active ? 'bg-emerald-100 text-emerald-700' : 'bg-red-100 text-red-600'}">
                    ${o.is_active ? 'Aktif' : 'Pasif'}
                </span>
            </td>
            <td class="py-3 px-3 text-center text-sm text-slate-600">${Number(o.therapist_count) || 0}</td>
            <td class="py-3 px-3 text-center text-sm ${o.pending_orders ? 'text-amber-600 font-bold' : 'text-slate-600'}">${Number(o.pending_orders) || 0}</td>
            <td class="py-3 px-3 text-right flex justify-end gap-2">
                <button onclick="openEditUser(${Number(o.id)})" class="bg-indigo-50 hover:bg-indigo-100 text-indigo-900 px-3 py-1 rounded-lg text-xs font-bold transition">Düzenle</button>
                <button onclick="deleteOrthotist(${Number(o.id)})" class="text-slate-300 hover:text-red-500 hover:bg-red-50 w-7 h-7 rounded-lg flex items-center justify-center transition">
                    <i class="fa-solid fa-trash text-xs"></i>
                </button>
            </td>
        </tr>
    `).join('');
}

function openNewOrthotist() {
    ['newOrthotistName', 'newOrthotistEmail', 'newOrthotistPassword'].forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('newOrthotistModal').classList.remove('hidden');
}

async function createOrthotist() {
    const name  = document.getElementById('newOrthotistName').value.trim();
    const email = document.getElementById('newOrthotistEmail').value.trim();
    const pass  = document.getElementById('newOrthotistPassword').value;
    if (!name || !email || !pass) { alert('Tüm alanlar zorunludur.'); return; }
    try {
        const res = await authFetch('/api/admin/users', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, email, password: pass, role: 'orthotist' })
        });
        const data = await res.json();
        if (res.ok) {
            document.getElementById('newOrthotistModal').classList.add('hidden');
            loadAdminDashboard();
        } else { alert(data.detail || 'Hata.'); }
    } catch (err) { alert('Sunucu hatası.'); }
}

async function deleteOrthotist(id) {
    if (!confirm('Bu ortez-protez uzmanını silmek istediğinize emin misiniz? Bağlı fizyoterapistlerin ataması kaldırılır; siparişler süper admin panelinde kalır.')) return;
    try {
        const res = await authFetch(`/api/admin/users/${id}`, { method: 'DELETE' });
        if (res.ok) loadAdminDashboard();
    } catch (err) { alert('Silme hatası.'); }
}

async function deleteTherapist(id) {
    if (!confirm('Bu terapisti silmek istediğinize emin misiniz? Terapistin TÜM hastaları da silinecektir!')) return;
    try {
        const res = await authFetch(`/api/admin/users/${id}`, { method: 'DELETE' });
        if (res.ok) loadAdminDashboard();
    } catch (err) { alert('Silme hatası.'); }
}

// ─────────────────────────────────────────────
//  Uygulama Başlangıcı
// ─────────────────────────────────────────────
let appInitialized = false;

function initApp() {
    if (appInitialized) return;
    try {
        const token = getToken();
        const user  = getUser();
        if (!token || !user) {
            clearAuth();
            showLoginView();
            appInitialized = true;
            return;
        }
        // Token var — direkt role göre yönlendir
        if (user.role === 'superadmin') {
            showAdminView(user.name);
        } else if (user.role === 'orthotist') {
            // Ortez-protez uzmanı yalnızca kendisine gelen siparişleri görür
            if (typeof showAdminOrders === 'function') showAdminOrders();
        } else {
            if (typeof showDashboard === 'function') {
                showDashboard(false);
            } else {
                showAppView();
            }
        }
        appInitialized = true;
    } catch (err) {
        console.error("initApp hatası, login ekranına dönülüyor:", err);
        try {
            showLoginView();
        } catch (_) {
            const login = document.getElementById('loginView');
            if (login) login.classList.remove('hidden');
        }
        appInitialized = true;
    }
}

// Hem DOMContentLoaded hem onload ile garantile (erken render)
if (document.readyState === 'interactive' || document.readyState === 'complete') {
    initApp();
} else {
    document.addEventListener('DOMContentLoaded', initApp);
}
