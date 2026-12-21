
function formatAppDate(dateInput, options = { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) {
    if (!dateInput) return '';
    let d;
    if (dateInput instanceof Date) {
        d = dateInput;
    } else {
        let s = String(dateInput).trim();
        if (s.includes(' ') && !s.includes('T')) s = s.replace(' ', 'T');
        if (!s.endsWith('Z') && !s.includes('+') && !s.match(/-\d{2}:\d{2}$/)) s += 'Z';
        d = new Date(s);
        if (isNaN(d.getTime())) d = new Date(dateInput);
    }
    if (isNaN(d.getTime())) return '';
    const lang = (window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr');
    const localeMap = {
        tr: 'tr-TR', en: 'en-US', ru: 'ru-RU', ar: 'ar-SA',
        de: 'de-DE', fr: 'fr-FR', es: 'es-ES', it: 'it-IT', pt: 'pt-PT'
    };
    const locale = localeMap[lang] || 'tr-TR';
    try {
        return d.toLocaleDateString(locale, options);
    } catch(e) {
        return d.toLocaleDateString('tr-TR', options);
    }
}

window.onerror = function(msg, url, lineNo, columnNo, error) {
    const string = msg.toLowerCase();
    const substring = "script error";
    if (string.indexOf(substring) > -1){
        showToast('Script Error: See Browser Console for Detail');
    } else {
        const message = [
            'JS Hata: ' + msg,
            'Satır: ' + lineNo,
            'Kolon: ' + columnNo,
            'Hata: ' + JSON.stringify(error)
        ].join(' - ');
        showToast(message);
    }
    return false;
};

let currentExerciseContext = 'posture';

let globalPostureState = { front: null, back: null, left: null, right: null };
let globalPatientInfo = null;
const FOOT_RISK_DATA = {
    "Pes Planus": {
        title: "Pes Planus (Düz Taban / Çökmüş Ark)",
        risks: ["Plantar fasiit (topuk ve taban ağrısı)", "Aşil tendiniti (topuk arkasında gerginlik)", "Dizlerde içeri dönme (Genu Valgum) ve iç bağ zorlanması", "Bel ağrısı ve kalça biyomekaniğinin bozulması"],
        img: "assets/risks/kalca.jpg"
    },
    "Pes Cavus": {
        title: "Pes Cavus (Çukur Taban / Yüksek Ark)",
        risks: ["Metatarsalji (ayak önü tarak kemiklerinde ağrı)", "Ayak bileği dış yan bağ burkulmalarına yatkınlık", "Bacak şok emiliminin azalması, diz ve kalça eklemine darbe yansıması", "Pençe veya çekiç parmak deformiteleri"],
        img: "assets/risks/kalca.jpg"
    },
    "Yük Asimetrisi": {
        title: "Sağ/Sol Yük Dengesi Asimetrisi",
        risks: ["Fonksiyonel bacak boyu eşitsizliği (bir bacağı kısa hissetme)", "Tek taraflı diz veya kalça kireçlenmesi (osteoartrit) hızlanması", "Omurgada telafi edici asimetrik gerginlik, potansiyel fonksiyonel skolyoz", "Tek taraflı yorgunluk ve kas krampları"],
        img: "assets/risks/kalca.jpg"
    },
    "Posterior Yüklenme": {
        title: "Posterior Shift (Topuklara Geriye Yığılma)",
        risks: ["Topuk dikeni (Kalkaneal Spur) ve topuk bölgesinde kalınlaşma", "Pelvik tiltin bozulması (omurga kavisinin düzleşmesi veya artması)", "Bel fıtığı riskinin artması (sakral kompresyon)", "Dizlerin arkaya doğru aşırı gerilmesi (Genu Rekurvatum)"],
        img: "assets/risks/kalca.jpg"
    },
    "Anterior Yüklenme": {
        title: "Anterior Shift (Öne / Parmak Ucuna Yığılma)",
        risks: ["Ayak önünde (metatars) ciddi nasırlaşma (hiperkeratoz)", "Morton Nöroması (sinir sıkışması)", "Baldır (gastroknemius) ve aşil tendonunda kronik gerginlik / kısalma", "Öne doğru kamburlaşma postürü"],
        img: "assets/risks/bas.jpg"
    }
};

let currentPatientId = null;
let currentSpineAnalysisId = null;
let currentSpineHistory = [];
let isDragging = false;
let draggedPointKey = null;
let currentDragView = null;

// GÖRÜNÜM KONTROLLERİ
function showDashboard(clearActive = false) {
    window._orderPreviewPatient = null;
    try {
        const user = getUser();
        if(user && user.role === 'superadmin') {
            if(typeof showAdminView === 'function') {
                showAdminView(user.name);
                return;
            }
        }
        if(user && user.role === 'orthotist') {
            showAdminOrders();
            return;
        }

        if (clearActive) {
            sessionStorage.removeItem('cibody_active_patient_id');
            sessionStorage.removeItem('cibody_active_tab');
            currentPatientId = null;
            currentSpineAnalysisId = null;
        }
        showAppView();
        
        // Update nav username
        const navUserName = document.getElementById('navUserName');
        if(navUserName && user && user.name) navUserName.textContent = user.name;
        if(user) {
            const nameEl = document.getElementById('navCurrentUser');
            if(nameEl) nameEl.textContent = user.name;
        }
        const dashView = document.getElementById('dashboardView');
        if (dashView) dashView.classList.remove('hidden');
        const patView = document.getElementById('patientView');
        if (patView) patView.classList.add('hidden');
        const tOrd = document.getElementById('therapistOrdersView');
        if(tOrd) tOrd.classList.add('hidden');
        const aOrd = document.getElementById('adminOrdersView');
        if(aOrd) aOrd.classList.add('hidden');

        
        // Hide all extra tabs
        ['postureTab', 'footTab', 'spineTab', 'scoliosisTab', 'scoliometerTab', 'xrayTab', 'simulationTab', 'gaitTab', 'balanceTab', 'aiReportTab', 'insoleTab', 'footScanTab'].forEach(t => { 
            const el = document.getElementById(t); 
            if(el) el.classList.add('hidden'); 
        });

        const npBtn = document.getElementById('navNewPatientBtn');
        if(npBtn) npBtn.classList.remove('hidden');
        const navP = document.getElementById('navPatientName');
        if (navP) navP.classList.add('hidden');
        const nBack = document.getElementById('navBackBtn');
        if (nBack) nBack.classList.add('hidden');

        fetchPatients();
        if (typeof applyTranslations === 'function') {
            applyTranslations();
        }
    } catch(err) {
        console.error("showDashboard error:", err);
        showAppView();
        const dashView = document.getElementById('dashboardView');
        if (dashView) dashView.classList.remove('hidden');
    }
}

function showPatient(patientId, patientName, patientAge, patientWeight, patientGender, patientPhone, patientHeight, patientShoeSize) {
    try {
        currentPatientId = patientId;
        sessionStorage.setItem('cibody_active_patient_id', patientId);
        sessionStorage.setItem('cibody_active_patient_name', patientName);
        sessionStorage.setItem('cibody_active_patient_age', patientAge);
        sessionStorage.setItem('cibody_active_patient_weight', patientWeight);
        sessionStorage.setItem('cibody_active_patient_gender', patientGender);
        sessionStorage.setItem('cibody_active_patient_phone', patientPhone || '');
        sessionStorage.setItem('cibody_active_patient_height', patientHeight || 0);
        sessionStorage.setItem('cibody_active_patient_shoe_size', patientShoeSize || 0);

        const dashView = document.getElementById('dashboardView');
        if (dashView) dashView.classList.add('hidden');
        const tOrd = document.getElementById('therapistOrdersView');
        if(tOrd) tOrd.classList.add('hidden');
        const aOrd = document.getElementById('adminOrdersView');
        if(aOrd) aOrd.classList.add('hidden');

        const patView = document.getElementById('patientView');
        if (patView) patView.classList.remove('hidden');
        const navP = document.getElementById('navPatientName');
        if (navP) {
            const nBack = document.getElementById('navBackBtn');
            if(nBack) nBack.classList.remove('hidden');

            navP.classList.remove('hidden');
            navP.innerText = patientName;
        }
        globalPatientInfo = { name: patientName, age: patientAge, weight: patientWeight, gender: patientGender, phone: patientPhone, height: patientHeight, shoeSize: patientShoeSize };
        window.globalPatientInfo = globalPatientInfo;
        
        const dName = document.getElementById('detailName');
        if (dName) dName.innerText = patientName;
        const maskedPhone = patientPhone ? patientPhone.replace(/(\d{4})\d{3}(\d{2})/, "$1***$2") : "Yok";
        const dInfo = document.getElementById('detailInfo');
        if (dInfo) {
            const rawInfo = `Yaş: ${patientAge} | Boy: ${patientHeight || 0}cm | Kilo: ${patientWeight}kg | Ayakkabı: ${patientShoeSize || 0} | Cinsiyet: ${patientGender} | Tel: ${maskedPhone}`;
            dInfo._tr_orig = rawInfo;
            dInfo.innerText = window.translateText ? window.translateText(rawInfo) : rawInfo;
        }
        
        if (typeof resetScoliosisUI === 'function') resetScoliosisUI();
        if (typeof resetStaticFootUI === 'function') resetStaticFootUI();
        switchTab('postureTab');
        loadPatientData(patientId);

        if (typeof applyTranslations === 'function') {
            applyTranslations();
        }
    } catch(err) {
        console.error("showPatient error:", err);
    }
}

function switchTab(tabId) {
    try {
        // Hide all tabs
        const tabs = ['postureTab', 'footTab', 'spineTab', 'scoliosisTab', 'scoliometerTab', 'xrayTab', 'simulationTab', 'gaitTab', 'balanceTab', 'aiReportTab', 'insoleTab', 'footScanTab', 'comparisonTab'];
        tabs.forEach(t => {
            const el = document.getElementById(t);
            if (el) el.classList.add('hidden');
        });
        
        // Remove active styles from ALL buttons
        const btns = ['btn_postureTab', 'btn_spineTab', 'btn_scoliosisTab', 'btn_scoliometerTab', 'btn_xrayTab', 'btn_simulationTab', 'btn_footTab', 'btn_gaitTab', 'btn_balanceTab', 'btn_aiReportTab', 'btn_insoleTab', 'btn_footScanTab', 'btn_comparisonTab'];
        btns.forEach(b => {
            const el = document.getElementById(b);
            if (el) {
                el.classList.remove('active', 'border-b-2', 'border-indigo-600', 'text-indigo-600');
                el.style.borderBottomColor = 'transparent';
            }
        });
        
        // Show selected tab and set button active
        const activeTab = document.getElementById(tabId);
        if(activeTab) activeTab.classList.remove('hidden');
        
        const activeBtn = document.getElementById('btn_' + tabId);
        if(activeBtn) {
            activeBtn.classList.add('active', 'border-b-2', 'border-indigo-600', 'text-indigo-600');
            activeBtn.style.borderBottomColor = '#4f46e5';
        }

        sessionStorage.setItem('cibody_active_tab', tabId);

        if (tabId !== 'gaitTab' && typeof stopGaitAnalysis === 'function') {
            stopGaitAnalysis();
        }

        // X-Ray Ayna: sekme açılınca yüklenir, başka sekmeye geçince tamamen kapatılır (kamera durur)
        const xrayFrame = document.getElementById('xrayFrame');
        if (xrayFrame) {
            if (tabId === 'xrayTab') {
                const want = '/xray/index.html?embed=1' + (currentPatientId ? '&hasta=' + encodeURIComponent(currentPatientId) : '');
                if (xrayFrame.dataset.src !== want) { xrayFrame.dataset.src = want; xrayFrame.src = want; }
            } else if (xrayFrame.dataset.src) {
                xrayFrame.dataset.src = ''; xrayFrame.src = 'about:blank';
            }
        }

        if (typeof applyTranslations === 'function' && activeTab) {
            applyTranslations(activeTab);
        }

        // Tab-specific loading (İlgili sekmeye tıklandığında hafifçe geçmiş dropdown/listesi yüklenir)
        if(tabId === 'postureTab' && currentPatientId) {
            // Eğer dropdown boşsa doldur
            const pH = document.getElementById('postureHistorySelect');
            if(!pH || pH.options.length <= 1) loadPatientData(currentPatientId);
        }
        if(tabId === 'footTab') {
            const fH = document.getElementById('staticFootHistorySelect');
            if(!fH || !fH.value) {
                if(typeof resetStaticFootUI === 'function') resetStaticFootUI();
            }
            if(currentPatientId && typeof refreshStaticFootHistoryDropdown === 'function') refreshStaticFootHistoryDropdown();
        }
        if(tabId === 'gaitTab' && currentPatientId) {
            if(typeof refreshGaitHistoryDropdown === 'function') refreshGaitHistoryDropdown();
        }
        if(tabId === 'balanceTab' && currentPatientId) {
            if(typeof refreshBalanceSessionDropdown === 'function') refreshBalanceSessionDropdown();
        }
        if(tabId === 'scoliosisTab') {
            if(typeof resetScoliosisUI === 'function') resetScoliosisUI();
            if(currentPatientId && typeof loadScoliosisHistory === 'function') loadScoliosisHistory();
        }
        if(tabId === 'scoliometerTab' && currentPatientId) {
            if(typeof loadScoliometerHistory === 'function') loadScoliometerHistory(currentPatientId);
        }
        if(tabId === 'spineTab' && currentPatientId) {
            if(typeof loadSpineHistory === 'function') loadSpineHistory(currentPatientId, false);
        }
        if(tabId === 'simulationTab') {
            if(window.resizeSimulation) setTimeout(() => window.resizeSimulation(), 100);
            if(typeof loadSimulationHistory === 'function') loadSimulationHistory();
        }
        if(tabId === 'aiReportTab' && currentPatientId) {
            if(typeof loadAiSelectDropdowns === 'function') loadAiSelectDropdowns();
        }
        if(tabId === 'insoleTab' && currentPatientId) {
            if(typeof loadInsoleDropdowns === 'function') loadInsoleDropdowns();
        }
        if(tabId === 'footScanTab') {
            setTimeout(() => {
                if(typeof initFootSimulation === 'function') initFootSimulation();
                if(typeof onFootViewerResize === 'function') onFootViewerResize();
            }, 120);
            if(currentPatientId) {
                if(typeof loadFootScanHistory === 'function') loadFootScanHistory(currentPatientId);
            }
        }
        if(tabId === 'comparisonTab' && currentPatientId) {
            if(typeof initComparisonTab === 'function') initComparisonTab();
        }
    } catch(err) {
        console.error("switchTab error:", err);
    }
}

function showToast(msg) {
    const toast = document.getElementById('toastNotification');
    const trans = window.translateText ? window.translateText(String(msg)) : msg;
    document.getElementById('toastMessage').innerText = trans;
    toast.classList.remove('hidden');
    setTimeout(() => toast.classList.add('hidden'), 3000);
}

// API İŞLEMLERİ (HASTA)

async function deletePatient(id) {
    if(!confirm("Bu hastayı ve tüm analizlerini tamamen silmek istediğinize emin misiniz? Bu işlem geri alınamaz!")) return;
    try {
        const res = await authFetch(`/api/patients/${id}`, { method: 'DELETE' });
        if(res.ok) {
            showToast("Hasta başarıyla silindi.");
            fetchPatients();
        } else {
            const data = await res.json();
            showToast(data.detail || "Silme hatası");
        }
    } catch(err) {
        showToast("Sunucu ile iletişim kurulamadı.");
    }
}

let allPatients = [];
let visiblePatientCount = 20;

async function fetchPatients() {
    try {
        const res = await authFetch('/api/patients');
        const data = await res.json();
        // Backend id desc olarak yolluyor, yine de garanti olsun.
        allPatients = data;
        renderPatients();

        // Sayfa yenilendiğinde aktif hastayı ve sekmeyi geri yükle
        const savedPid = sessionStorage.getItem('cibody_active_patient_id');
        if (savedPid && !currentPatientId) {
            const p = allPatients.find(x => x.id == savedPid);
            if (p) {
                showPatient(p.id, p.name, p.age, p.weight, p.gender, p.phone || '', p.height || 0, p.shoe_size || 0);
            }
        }
    } catch(err) { showToast("Hastalar yüklenemedi: " + err.message); }
}

function renderPatients() {
    const tbody = document.getElementById('patientTableBody');
    const searchInput = document.getElementById('patientSearch');
    const loadMoreBtn = document.getElementById('loadMoreBtn');
    
    if (!tbody) return;

    let filtered = allPatients;
    
    if (searchInput && searchInput.value.trim() !== '') {
        const q = searchInput.value.trim().toLowerCase();
        filtered = allPatients.filter(p => 
            p.name.toLowerCase().includes(q) || 
            (p.phone && p.phone.includes(q))
        );
    }
    
    const toShow = filtered.slice(0, visiblePatientCount);
    
    if (filtered.length > visiblePatientCount) {
        if (loadMoreBtn) loadMoreBtn.classList.remove('hidden');
    } else {
        if (loadMoreBtn) loadMoreBtn.classList.add('hidden');
    }

    if(toShow.length === 0) {
        const emptyMsg = (typeof t === 'function') ? t('dashboard.empty_search') : 'Kayıtlı hasta bulunamadı.';
        tbody.innerHTML = `<tr><td colspan="6" class="text-center py-8 text-slate-500">${emptyMsg}</td></tr>`;
        return;
    }

    const openCardText = (typeof t === 'function') ? t('dashboard.btn_analyze') : 'Hasta Kartını Aç';
    const deleteText = (typeof t === 'function') ? t('dashboard.btn_delete') : 'Hastayı Sil';
    const ageUnit = (typeof currentLang !== 'undefined' && currentLang === 'en') ? 'yo' : 'Yaş';

    tbody.innerHTML = toShow.map(p => `
        <tr class="hover:bg-slate-50 transition-colors border-b border-slate-50">
            <td class="py-4 px-2 align-middle text-center">
                <button onclick="deletePatient(${p.id})" class="text-slate-300 hover:text-red-600 hover:bg-red-50 w-8 h-8 rounded-lg transition-colors flex items-center justify-center mx-auto" title="${deleteText}">
                    <i class="fa-solid fa-trash"></i>
                </button>
            </td>
            <td onclick="openPatientRow(this)" class="cursor-pointer py-4 text-slate-500 px-2 align-middle font-medium">#${Number(p.id)}</td>
            <td onclick="openPatientRow(this)" class="cursor-pointer py-4 font-bold text-slate-800 px-2 align-middle hover:text-indigo-700">${escapeHtml(p.name)}</td>
            <td onclick="openPatientRow(this)" class="cursor-pointer py-4 text-slate-600 px-2 align-middle">${Number(p.age)||0} ${ageUnit}, ${Number(p.height)||0}cm, ${Number(p.weight)||0}kg</td>
            <td onclick="openPatientRow(this)" class="cursor-pointer py-4 text-slate-600 px-2 align-middle font-medium">${escapeHtml(p.phone || '-')}</td>
            <td class="py-4 text-right px-2 align-middle">
                <button data-open-patient onclick="showPatient(${Number(p.id)}, '${jsAttr(p.name)}', ${Number(p.age)||0}, ${Number(p.weight)||0}, '${jsAttr(p.gender)}', '${jsAttr(p.phone || '')}', ${Number(p.height)||0}, ${Number(p.shoe_size)||0})" class="bg-indigo-900 hover:bg-indigo-800 text-white px-5 py-2 rounded-lg font-bold transition-colors text-sm inline-flex items-center justify-center shadow-sm">
                    ${openCardText} <i class="fa-solid fa-arrow-right ml-2"></i>
                </button>
            </td>
        </tr>
    `).join('');
}

// Hasta satırında ID, ad, kayıt bilgisi veya telefona tıklanınca hasta kartını aç
function openPatientRow(cell) {
    const btn = cell.closest('tr') && cell.closest('tr').querySelector('[data-open-patient]');
    if (btn) btn.click();
}

function loadMorePatients() {
    visiblePatientCount += 20;
    renderPatients();
}

async function createPatient(e) {
    e.preventDefault();
    const formData = new FormData();
    formData.append('name', document.getElementById('p_name').value);
    formData.append('age', document.getElementById('p_age').value || 0);
    formData.append('weight', document.getElementById('p_weight').value || 0);
    formData.append('height', document.getElementById('p_height').value || 0);
    formData.append('shoe_size', document.getElementById('p_shoe_size').value || 0);
    formData.append('gender', document.getElementById('p_gender').value || 'Erkek');
    formData.append('phone', document.getElementById('p_phone').value || '');
    const kvkkBox = document.getElementById('kvkk_consent');
    if (!kvkkBox || !kvkkBox.checked) { alert('Hasta kaydı için KVKK aydınlatma ve açık rıza onayını işaretleyin.'); return; }
    formData.append('kvkk_consent', 'true');
    formData.append('kvkk_text_version', 'kvkk-2026-11');

    try {
        const res = await authFetch('/api/patients', { method: 'POST', body: formData });
        const data = await res.json();
        if(res.ok) {
            const modal = document.getElementById('newPatientModal');
            if(modal) modal.classList.add('hidden');
            visiblePatientCount = 20;
            await fetchPatients();
            showPatient(
                data.patient_id, 
                document.getElementById('p_name').value, 
                document.getElementById('p_age').value, 
                document.getElementById('p_weight').value, 
                document.getElementById('p_gender').value, 
                document.getElementById('p_phone').value,
                document.getElementById('p_height').value || 0,
                document.getElementById('p_shoe_size').value || 0
            );
            document.getElementById('newPatientForm').reset();
        } else showToast(data.detail || "Kayıt hatası");
    } catch(err) { showToast("Kayıt hatası!"); }
}

function updateAnalysisHistoryDropdown() {
    const selects = [
        document.getElementById('analysisHistorySelect'),
        document.getElementById('postureHistorySelect')
    ];
    const _t = window.translateText || (s=>s);
    
    selects.forEach(selectEl => {
        if (!selectEl) return;
        selectEl.innerHTML = `<option value="">-- ${_t('Yeni Analiz / Yeni Tarama')} --</option>`;
        if (!currentPatientAnalyses || currentPatientAnalyses.length === 0) return;
        currentPatientAnalyses.forEach((analysis, index) => {
            const dateStr = formatAppDate(analysis.created_at, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute:'2-digit' });
            const label = index === 0 ? `${_t('En Güncel')} (${dateStr})` : `${_t('Geçmiş:')} ${dateStr}`;
            selectEl.innerHTML += `<option value="${index}">${label}</option>`;
        });
        selectEl.value = "";
    });
}

function updatePostureReportDate() {
    const reportDateEl = document.getElementById('reportDate');
    if (!reportDateEl) return;
    const dateSource = window.currentPostureCreatedAt || new Date();
    const dateStr = formatAppDate(dateSource, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute:'2-digit' });
    const _t = window.translateText || (s=>s);
    reportDateEl.innerText = _t('Oluşturma Tarihi:') + " " + dateStr;
}

async function loadPatientData(id) {
    // Reset Views - Başlangıçta yeni analiz yükleme alanı hazır, geçmiş rapor gizli
    const postureResults = document.getElementById('postureResultsSection');
    const postureUpload = document.getElementById('postureUploadSection');
    const footResults = document.getElementById('footResultsSection');
    if(postureResults) postureResults.classList.add('hidden');
    if(postureUpload) postureUpload.classList.remove('hidden');
    if(footResults) footResults.classList.add('hidden');
    globalPostureState = { front: null, back: null, left: null, right: null };
    currentAnalysisId = null;

    // Clear old preview images
    ['front', 'back', 'left', 'right'].forEach(view => {
        const p = document.getElementById('preview_' + view);
        if(p) { p.removeAttribute('src'); p.classList.add('hidden'); }
        const p_h = document.getElementById('placeholder_' + view);
        if(p_h) { p_h.classList.remove('hidden'); }
        
        // Remove old orig_imgs from DOM
        const o = document.getElementById('orig_img_' + view);
        if(o) o.remove();
        
        // Clear canvas context
        const c = document.getElementById('canvas_' + view);
        if(c) {
            const ctx = c.getContext('2d');
            ctx.clearRect(0, 0, c.width, c.height);
        }
        
        // Clear tables
        const t = document.getElementById('table_' + view);
        if(t) t.innerHTML = '';
    });

    try {
        const res = await authFetch(`/api/patients/${id}`);
        const data = await res.json();
        
        // Hastanın tam profil bilgilerini canlı olarak senkronize et (yaş, boy, kilo, ayak no, cinsiyet)
        if(data && (data.name || data.id)) {
            window.currentPatientFullData = data;
            const pHeight = (data.height !== undefined && data.height !== null && data.height !== '') ? parseFloat(data.height) : 0;
            const pShoe = (data.shoe_size !== undefined && data.shoe_size !== null && data.shoe_size !== '') ? parseFloat(data.shoe_size) : 0;
            globalPatientInfo = {
                id: data.id,
                name: data.name,
                age: data.age,
                weight: data.weight,
                gender: data.gender || 'Erkek',
                phone: data.phone || '',
                height: pHeight,
                shoeSize: pShoe
            };
            window.globalPatientInfo = globalPatientInfo;
            try {
                sessionStorage.setItem('cibody_active_patient_id', data.id);
                sessionStorage.setItem('cibody_active_patient_name', data.name);
                sessionStorage.setItem('cibody_active_patient_age', data.age);
                sessionStorage.setItem('cibody_active_patient_weight', data.weight);
                sessionStorage.setItem('cibody_active_patient_gender', data.gender || 'Erkek');
                sessionStorage.setItem('cibody_active_patient_phone', data.phone || '');
                sessionStorage.setItem('cibody_active_patient_height', pHeight);
                sessionStorage.setItem('cibody_active_patient_shoe_size', pShoe);
            } catch(e) {}
            
            // Üst barda bilgileri güncelle
            const dInfo = document.getElementById('detailInfo');
            if (dInfo) {
                const maskedPhone = data.phone ? data.phone.replace(/(\d{4})\d{3}(\d{2})/, "$1***$2") : "-";
                const rawInfo = `Yaş: ${data.age || '-'} | Boy: ${pHeight ? pHeight + 'cm' : '-'} | Kilo: ${data.weight ? data.weight + 'kg' : '-'} | Ayakkabı: ${pShoe || '-'} | Cinsiyet: ${data.gender || '-'} | Tel: ${maskedPhone}`;
                dInfo._tr_orig = rawInfo;
                dInfo.innerText = window.translateText ? window.translateText(rawInfo) : rawInfo;
            }
        }

        // Load Posture (Latest & History listesi - otomatik indirme yapılmaz, kullanıcı seçince gelir)
        if(data.posture_analyses && data.posture_analyses.length > 0) {
            currentPatientAnalyses = data.posture_analyses.sort((a,b) => b.id - a.id);
            updateAnalysisHistoryDropdown();
        } else {
            currentPatientAnalyses = [];
            updateAnalysisHistoryDropdown();
        }
    } catch(err) { console.error("Data load err:", err); }
}

function loadHistoricalAnalysis(indexStr) {
    const sel1 = document.getElementById('analysisHistorySelect');
    const sel2 = document.getElementById('postureHistorySelect');
    if (sel1) sel1.value = indexStr;
    if (sel2) sel2.value = indexStr;

    if (indexStr === "" || indexStr === null || indexStr === undefined) {
        // Yeni Analiz / Fotoğraf Yükleme Modu
        const postureResults = document.getElementById('postureResultsSection');
        const postureUpload = document.getElementById('postureUploadSection');
        if (postureResults) postureResults.classList.add('hidden');
        if (postureUpload) postureUpload.classList.remove('hidden');
        globalPostureState = { front: null, back: null, left: null, right: null };
        currentAnalysisId = null;
        return;
    }

    const index = parseInt(indexStr);
    renderHistoricalAnalysis(index);
}

function renderHistoricalAnalysis(index) {
    try {
    if(!currentPatientAnalyses || currentPatientAnalyses.length <= index) return;
    
    const targetAnalysis = currentPatientAnalyses[index];
    currentAnalysisId = targetAnalysis.id;
    
    // Notları Textarea'ya yükle
    const notesInput = document.getElementById('clinicalNotesInput');
    if(notesInput) {
        notesInput.value = targetAnalysis.clinical_notes || '';
    }

    // Egzersizleri Yükle
    if (typeof loadPrescribedExercises === 'function') {
        loadPrescribedExercises();
    }

    
    const parsed = JSON.parse(targetAnalysis.analysis_data);
    
    globalPostureState = {
        front: parsed.front || null,
        back: parsed.back || null,
        left: parsed.left || null,
        right: parsed.right || null
    };
    
    const pResults = document.getElementById('postureResultsSection');
    const pUpload = document.getElementById('postureUploadSection');
    if(pResults) pResults.classList.remove('hidden');
    if(pUpload) pUpload.classList.add('hidden');
    
    // Rapor Tarihini Güncelle
    window.currentPostureCreatedAt = targetAnalysis.created_at;
    updatePostureReportDate();
    
    setupDragEvents('canvas_front', 'front');
    setupDragEvents('canvas_back', 'back');
    setupDragEvents('canvas_left', 'left');
    setupDragEvents('canvas_right', 'right');

    let imagesToLoad = 0;
    let loadedCount = 0;
    const loadImg = (viewName, path) => {
        if(!path) return;
        imagesToLoad++;
        let imgEl = document.getElementById('orig_img_' + viewName);
        if(!imgEl) {
            imgEl = new Image();
            imgEl.id = 'orig_img_' + viewName;
            imgEl.className = 'hidden';
            document.body.appendChild(imgEl);
        }
        imgEl.onload = () => {
            loadedCount++;
            if(loadedCount === imagesToLoad) refreshAllCanvases();
        };
        imgEl.onerror = () => {
            console.error("Resim yuklenemedi: " + path);
            loadedCount++;
            if(loadedCount === imagesToLoad) refreshAllCanvases();
        };
        imgEl.src = "/" + path.replace(/\\/g, '/');
    };

    if(targetAnalysis.front_image_path) loadImg('front', targetAnalysis.front_image_path);
    if(targetAnalysis.back_image_path) loadImg('back', targetAnalysis.back_image_path);
    if(targetAnalysis.left_image_path) loadImg('left', targetAnalysis.left_image_path);
    if(targetAnalysis.right_image_path) loadImg('right', targetAnalysis.right_image_path);

    if(imagesToLoad === 0) refreshAllCanvases(); 
    } catch(err) { showToast("Render hatası: " + err.message); console.error(err); }
}

// POSTÜR VE FOTOĞRAF İŞLEMLERİ
function previewImage(input, previewId) {
    const file = input.files[0];
    if (file) {
        const reader = new FileReader();
        reader.onload = function(e) {
            const img = document.getElementById(previewId);
            img.src = e.target.result;
            img.classList.remove('hidden');
            document.getElementById('placeholder_' + previewId.replace('preview_', '')).classList.add('hidden');
            
            // Orig img'ye de yükle
            const orig = document.getElementById('orig_img_' + previewId.replace('preview_', ''));
            if(orig) orig.src = e.target.result;
        }
        reader.readAsDataURL(file);
    }
}

async function compressImage(file, maxWidth = 640) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.readAsDataURL(file);
        reader.onload = (event) => {
            const img = new Image();
            img.src = event.target.result;
            img.onload = () => {
                const canvas = document.createElement("canvas");
                let width = img.width;
                let height = img.height;
                if (width > maxWidth) {
                    height = Math.round((height * maxWidth) / width);
                    width = maxWidth;
                }
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext("2d");
                ctx.drawImage(img, 0, 0, width, height);
                canvas.toBlob((blob) => { resolve(new File([blob], file.name.replace(/\.[^/.]+$/, "") + ".jpg", { type: "image/jpeg", lastModified: Date.now() })); }, "image/jpeg", 0.7);
            };
        };
    });
}

async function runPostureAnalysis() {
    const formData = new FormData();
    formData.append('patient_id', currentPatientId);

    const f = document.getElementById('img_front').files[0];
    const b = document.getElementById('img_back').files[0];
    const l = document.getElementById('img_left').files[0];
    const r = document.getElementById('img_right').files[0];

    if(!f && !b && !l && !r) return showToast("En az 1 tarama ekleyin.");
    
    if(f) formData.append('front_image', await compressImage(f));
    if(b) formData.append('back_image', await compressImage(b));
    if(l) formData.append('left_image', await compressImage(l));
    if(r) formData.append('right_image', await compressImage(r));

    const loadingEl = document.getElementById('postureLoadingState');
    if(loadingEl) loadingEl.classList.remove('hidden');
    
    try {
        const res = await authFetch('/api/posture/analyze', { method: 'POST', body: formData });
        const data = await res.json();
        if(!res.ok) throw new Error(data.detail || 'Sunucu hatası');
        
        // data.analysis içinde YOLO hatası var mı kontrol et
        const views = ['front','back','left','right'];
        const uploadedViews = views.filter(v => data.analysis && data.analysis[v]);
        const allErrors = uploadedViews.length > 0 && uploadedViews.every(v => data.analysis[v].error);
        if(allErrors) {
            const firstErr = uploadedViews.map(v => data.analysis[v]?.error).find(e=>e);
            throw new Error('YOLO: ' + (firstErr || 'Kişi tespit edilemedi. Taramayı tam boy olacak şekilde tekrarlayın.'));
        }
        
        await loadPatientData(currentPatientId); // Yeniden yükle — await ile bekle
        loadHistoricalAnalysis("0"); // Yeni tamamlanan analizi göster
    } catch(err) { 
        showToast("Analiz Hatası: " + err.message); 
        console.error("Analiz Hatası", err); 
    }
    finally { 
        const el = document.getElementById('postureLoadingState');
        if(el) el.classList.add('hidden'); 
    }
}


// AYAK ANALİZİ İŞLEMİ
async function runFootAnalysis(e) {
    e.preventDefault();
    const file = document.getElementById('pdf_file').files[0];
    if(!file) return showToast("Lütfen bir PDF seçin.");

    const formData = new FormData();
    formData.append('patient_id', currentPatientId);
    formData.append('file', file);

    document.getElementById('footLoadingState').classList.remove('hidden');
    
    try {
        const res = await authFetch('/api/analyze', { method: 'POST', body: formData });
        const data = await res.json();
        if(!res.ok) throw new Error(data.detail);
        
        loadPatientData(currentPatientId); // Refresh patient data to show new foot analysis
        document.getElementById('footAnalysisForm').reset();
    } catch(err) { showToast(err.message); }
    finally { document.getElementById('footLoadingState').classList.add('hidden'); }
}


// --- MATEMATİK VE ÇİZİM (DİJİTAL İSKELET) KISMI ---

function calcVerticalAngle(p1, p2) {
    if(!p1 || !p2) return null;
    const dx = Math.abs(p2.x - p1.x);
    const dy = Math.abs(p2.y - p1.y);
    const theta = Math.atan2(dx, dy) * (180 / Math.PI);
    return theta.toFixed(1);
}


// ═══════════════════ POSTÜR ÖLÇÜM MOTORU v2 ═══════════════════
// [ENGINE-START]
// Genel kamera eğimi düzeltmesi: karşılıklı görünümler (önden↔arkadan, sol yan↔sağ yan) birleştirilir.
// Kamera eğimi bu iki fotoğrafta ters işaretle yansır, ortalamada birbirini götürür; hastadaki gerçek sapma kalır.
// Cihaza özel kalibrasyon gerekmez. Ayrıca her açının ölçüm belirsizliği (±) hesaplanır.
const POSTURE_PX_ERR_640 = 3;   // 640 px model girişinde tahmini nokta hatası (yolov8n-pose)
function _ptErr(p, dims){
    const base = POSTURE_PX_ERR_640 * Math.max(dims.w, dims.h) / 640;
    const c = (p && p.confidence != null) ? p.confidence : 1;
    return base * (c >= 0.8 ? 1 : c >= 0.5 ? 1.5 : 2.5);
}
function _angSigma(p1, p2, dims){
    const L = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
    return Math.atan(Math.hypot(_ptErr(p1, dims), _ptErr(p2, dims)) / L) * 180 / Math.PI;
}
// Önden/arkadan: hastanın sağı/solu modelin etiketinden değil, çekim yönünden belirlenir
function _anatPair(kpts, part, view){
    const p = kpts['left_' + part], q = kpts['right_' + part];
    if (!p || !q) return null;
    const right = p.x >= q.x ? p : q, left = p.x >= q.x ? q : p;   // görüntüde sağdaki / soldaki
    return view === 'front' ? { L: right, R: left } : { L: left, R: right };
}
function _frontalTilt(kpts, part, view, dims){
    const pr = _anatPair(kpts, part, view); if (!pr) return null;
    const v = Math.atan2(pr.R.y - pr.L.y, Math.abs(pr.L.x - pr.R.x)) * 180 / Math.PI;   // + = hastanın SOLU yüksek
    return { v, s: _angSigma(pr.L, pr.R, dims), len: Math.hypot(pr.L.x - pr.R.x, pr.L.y - pr.R.y) };
}
// Yan görünüm: alt noktadan üst noktaya çizginin dikeyden sapması; + = üst nokta hastanın önünde
function _sideAngle(lo, up, facing, dims){
    if (!lo || !up) return null;
    const v = Math.atan2((up.x - lo.x) * facing, lo.y - up.y) * 180 / Math.PI;
    return { v, s: _angSigma(lo, up, dims) };
}
// Hastanın baktığı yön (görüntüde): +1 sağa, −1 sola. Birden çok ipucu oylanır:
// yüz (burun/göz) ↔ kulak, yüz ↔ omuz, öne uzatılmış kollar (bilek ↔ omuz). Hiçbiri net değilse null.
function _detectFacing(kpts){
    const c = p => p ? (p.confidence == null ? 1 : p.confidence) : 0;
    const best = names => names.map(n => kpts[n]).filter(p => c(p) >= 0.5).sort((a, b) => c(b) - c(a))[0] || null;
    const avg = names => { const ps = names.map(n => kpts[n]).filter(p => c(p) >= 0.3); return ps.length ? { x: ps.reduce((a, p) => a + p.x, 0) / ps.length, y: ps.reduce((a, p) => a + p.y, 0) / ps.length } : null; };
    const sh = avg(['left_shoulder', 'right_shoulder']), hip = avg(['left_hip', 'right_hip']);
    const L = (sh && hip) ? Math.hypot(sh.x - hip.x, sh.y - hip.y) : 100;
    const face = best(['nose', 'left_eye', 'right_eye']), ear = best(['left_ear', 'right_ear']);
    let vote = 0;
    if (face && ear && Math.abs(face.x - ear.x) > 0.05 * L) vote += 3 * Math.sign(face.x - ear.x);
    if (face && sh && Math.abs(face.x - sh.x) > 0.15 * L) vote += 2 * Math.sign(face.x - sh.x);
    if (sh) for (const n of ['left_wrist', 'right_wrist']) {
        const w = kpts[n];
        // Eller öne uzatılmışsa güçlü ipucu; kollar sarkıkken de eller genelde vücudun biraz önündedir (zayıf ipucu)
        if (c(w) >= 0.5 && Math.abs(w.x - sh.x) > 0.2 * L) vote += (Math.abs(w.y - sh.y) < 0.6 * L ? 2 : 1) * Math.sign(w.x - sh.x);
    }
    return vote ? Math.sign(vote) : null;
}
// Yan görünümde kameraya dönük taraf: güven değeri yüksek olan taraf (iki taraf asla karıştırılmaz)
function _sideSet(kpts){
    const score = side => ['ear', 'shoulder', 'hip'].reduce((a, n) => a + ((kpts[side + '_' + n] || {}).confidence || 0), 0);
    const side = score('left') >= score('right') ? 'left' : 'right';
    const g = n => { const p = kpts[side + '_' + n]; return (p && (p.confidence == null || p.confidence >= 0.3)) ? p : null; };
    return { ear: g('ear'), shoulder: g('shoulder'), hip: g('hip') };
}
function _mergePair(a, b){
    if (a && b) return { v: (a.v + b.v) / 2, s: Math.hypot(a.s, b.s) / 2, corrected: true };
    const x = a || b;
    return x ? { v: x.v, s: x.s, corrected: false } : null;
}
// Kamera eğimi: aynı fotoğraftaki tüm çizgilere aynı açıyla yansır. Karşılıklı iki fotoğrafın farkından
// ortak bir eğim bulunur (ağırlıklı ortalama) ve her fotoğraf kendi değerinden bu eğim çıkarılarak düzeltilir.
// Böylece her kart kendi fotoğrafının (düzeltilmiş) değerini gösterir; ortalamaları birleşik sonuçtur.
function _pairRoll(A, B, metrics){
    let s = 0, w = 0;
    for (const m of metrics) { const a = A && A[m], b = B && B[m]; if (a && b) { const ww = 1 / (a.s * a.s + b.s * b.s); s += ww * (b.v - a.v) / 2; w += ww; } }
    return w ? s / w : null;
}
function _applyRoll(set, metrics, r){
    const o = {};
    for (const m of metrics) { const x = set && set[m]; o[m] = x ? { v: x.v + r, s: x.s } : null; }
    return o;
}
function computePostureMetrics(state){
    const ok = v => state[v] && !state[v].error && state[v].keypoints;
    const dims = v => ({ w: state[v].width || 1000, h: state[v].height || 1000 });
    const out = { frontal: {}, sagittal: {}, roll: {}, view: {}, earEstimated: {}, facingUnsure: {} };
    const FM = ['shoulder', 'hip', 'knee'], SM = ['head', 'trunk', 'body'];
    const fr = {};
    for (const view of ['front', 'back']) if (ok(view)) {
        const k = state[view].keypoints, d = dims(view);
        fr[view] = { shoulder: _frontalTilt(k, 'shoulder', view, d), hip: _frontalTilt(k, 'hip', view, d), knee: _frontalTilt(k, 'knee', view, d) };
    }
    for (const m of FM) out.frontal[m] = _mergePair(fr.front && fr.front[m], fr.back && fr.back[m]);
    const rf = (fr.front && fr.back) ? _pairRoll(fr.front, fr.back, FM) : null;
    if (rf != null) out.roll.frontal = Math.abs(rf);
    if (fr.front) out.view.front = _applyRoll(fr.front, FM, rf || 0);
    if (fr.back) out.view.back = _applyRoll(fr.back, FM, -(rf || 0));

    // Bakış yönü: net tespit > karşı yan görünümün tersi > varsayılan (sol yanda sola, sağ yanda sağa)
    const face = {};
    for (const view of ['left', 'right']) if (ok(view)) face[view] = state[view]._facingSure ? state[view]._facing : null;
    for (const view of ['left', 'right']) if (ok(view) && face[view] == null) {
        const other = view === 'left' ? 'right' : 'left';
        if (face[other] != null && state[other]._facingSure) face[view] = -face[other];
        else { face[view] = state[view]._facing || (view === 'left' ? -1 : 1); out.facingUnsure[view] = true; }
    }
    const sd = {};
    for (const view of ['left', 'right']) if (ok(view)) {
        const k = state[view].keypoints, d = dims(view), f = face[view];
        const P = _sideSet(k);
        const est = !!(P.ear && P.ear.estimated);
        out.earEstimated[view] = est;
        const ear = est ? null : P.ear;
        sd[view] = { head: _sideAngle(P.shoulder, ear, f, d), trunk: _sideAngle(P.hip, P.shoulder, f, d), body: _sideAngle(P.hip, ear, f, d) };
    }
    for (const m of SM) out.sagittal[m] = _mergePair(sd.left && sd.left[m], sd.right && sd.right[m]);
    const rs = (sd.left && sd.right) ? _pairRoll(sd.left, sd.right, SM) : null;
    if (rs != null) out.roll.sagittal = Math.abs(rs);
    if (sd.left) out.view.left = _applyRoll(sd.left, SM, rs || 0);
    if (sd.right) out.view.right = _applyRoll(sd.right, SM, -(rs || 0));
    return out;
}
// [ENGINE-END]

function calcHorizontalAngle(pLeft, pRight) {
    if(!pLeft || !pRight) return null;
    const dy = Math.abs(pRight.y - pLeft.y);
    const dx = Math.abs(pRight.x - pLeft.x);
    const theta = Math.atan2(dy, dx) * (180 / Math.PI);
    const higher = pLeft.y < pRight.y ? "Sol" : "Sağ";
    return { val: theta.toFixed(1), higher: higher };
}

function refreshAllCanvases() {
    const _t = window.translateText || (s=>s);
    const infoBtn = (type) => `<button type="button" onclick="showInfoPopup('${type}')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1.5 inline-flex items-center cursor-pointer align-middle" data-html2canvas-ignore="true" title="Bilgi"><i class="fa-solid fa-circle-info text-xs"></i></button>`;
    const VIEWS = ['front', 'back', 'left', 'right'];
    const usable = {};
    // 1) Her görünümü çiz (iskelet + çizgiler); hatalı görünümde hata mesajı
    VIEWS.forEach(v => {
        const st = globalPostureState[v], el = document.getElementById('table_' + v);
        if (!st) return;
        if (st.error) { if (el) el.innerHTML = '<div class="text-red-500 font-bold py-4"><i class="fa-solid fa-triangle-exclamation mr-2"></i>Hata: ' + escapeHtml(st.error) + '</div>'; return; }
        drawCanvas('canvas_' + v, 'preview_' + v, st, v);
        usable[v] = true;
    });

    // 2) Ölçümler: karşılıklı görünümler birleştirilir, kamera eğimi otomatik düzeltilir (motor v2)
    const M = computePostureMetrics(globalPostureState);
    const row = (label, info, text, cls, note) => `<div class="flex flex-col py-2 gap-1 border-b border-slate-100"><span class="whitespace-nowrap text-slate-500 flex items-center">${label}${infoBtn(info)}</span> <span class="font-bold text-sm leading-tight ${cls}">${text}</span>${note ? `<span class="text-[11px] text-slate-400 leading-tight">${note}</span>` : ''}</div>`;
    const deg = x => Math.abs(x).toFixed(1) + '°';
    const sideWord = v => v > 0 ? 'sol' : 'sağ';

    // Sınırlar: önden/arkadan seviye farkı 2°, yandan hiza 5°
    const FT = 2, ST = 5;
    const sideOf = v => v > 0 ? 'Sol' : 'Sağ';                       // önden/arkadan: + = hastanın solu yüksek
    const SAG = { head: ['önde', 'geride', true], trunk: ['öne eğik', 'geriye eğik', false], body: ['öne', 'geriye', false] };
    // Birleşik (iki taramanın ortak) sonuç: bulgular ve skor bundan hesaplanır
    const isFrontalFinding = r => !!r && Math.abs(r.v) >= FT;
    const isSagFinding = (r, onlyForward) => !!r && Math.abs(r.v) > ST && (!onlyForward || r.v > 0);
    const F = {}, S = {};
    for (const m of ['shoulder', 'hip', 'knee']) { const r = M.frontal[m]; F[m] = r ? { finding: isFrontalFinding(r), measure: `${deg(r.v)} (${_t(sideOf(r.v) + ' Yüksek')})`, ratio: Math.abs(r.v) / FT } : null; }
    for (const m in SAG) { const r = M.sagittal[m], [pw, nw, of] = SAG[m]; S[m] = r ? { finding: isSagFinding(r, of), measure: `${deg(r.v)} ${_t(r.v >= 0 ? pw : nw)}`, ratio: Math.abs(r.v) / ST } : null; }

    // Kart (tek tarama) etiketi. Belirgin sapma ancak karşı taramada da doğrulanırsa kırmızı gösterilir.
    const frontalCard = (r, C, view) => {
        if (!r) return null;
        const a = Math.abs(r.v), side = sideOf(r.v);
        if (a < 1) return { text: `${deg(r.v)} (${_t('Simetrik')})`, cls: 'text-green-600' };
        if (a < FT) return { text: `${deg(r.v)} (${_t('Normal')} – ${_t(side.toLowerCase() + ' hafif yüksek')})`, cls: 'text-green-600' };
        const confirmed = !C || !C.corrected || (isFrontalFinding(C) && Math.sign(C.v) === Math.sign(r.v));
        return confirmed ? { text: `${deg(r.v)} (${_t(side + ' Yüksek')})`, cls: 'text-red-600' }
                         : { text: `${deg(r.v)} (${_t(side + ' Yüksek')} – ${_t(view === 'front' ? 'arka taramada doğrulanmadı' : 'ön taramada doğrulanmadı')})`, cls: 'text-amber-600' };
    };
    const sagCard = (r, C, m) => {
        if (!r) return null;
        const [pw, nw, of] = SAG[m], a = Math.abs(r.v), dir = _t(r.v >= 0 ? pw : nw);
        if (a < 1) return { text: `${deg(r.v)} (${_t('hizada')})`, cls: 'text-green-600' };
        if (!isSagFinding(r, of)) return { text: `${deg(r.v)} ${dir} (${_t('normal')})`, cls: 'text-green-600' };
        const confirmed = !C || !C.corrected || (isSagFinding(C, of) && Math.sign(C.v) === Math.sign(r.v));
        return confirmed ? { text: `${deg(r.v)} ${dir}`, cls: 'text-red-600' }
                         : { text: `${deg(r.v)} ${dir} – ${_t('diğer yan taramada doğrulanmadı')}`, cls: 'text-amber-600' };
    };
    // Kamera yalnızca belirgin eğikse uyarı (normalde hiçbir şey yazmaz)
    const rollLine = (r) => (r == null || r <= 3) ? '' :
        `<div class="py-2 text-[11px] leading-tight text-red-600 font-bold"><i class="fa-solid fa-camera mr-1"></i>${_t('Kamera eğik olabilir')} (${r.toFixed(1)}°) – ${_t('kamera açısını kontrol edin')}</div>`;
    const missRow = (label, info, msg) => `<div class="flex flex-col py-2 gap-1 border-b border-slate-100"><span class="whitespace-nowrap text-slate-500 flex items-center">${label}${infoBtn(info)}</span> <span class="font-bold text-sm leading-tight text-amber-600">${msg}</span></div>`;
    const note = (msg) => `<div class="py-2 text-[11px] leading-tight text-amber-600"><i class="fa-solid fa-circle-exclamation mr-1"></i>${msg}</div>`;
    const FROWS = [['Omuz Simetrisi', 'shoulder_symmetry', 'shoulder'], ['Kalça Simetrisi', 'hip_symmetry', 'hip'], ['Diz Simetrisi', 'knee_symmetry', 'knee']];
    const SROWS = [['Baş Öne Eğikliği', 'forward_head', 'head'], ['Gövde Eğimi', 'thoracic_kyphosis', 'trunk'], ['Vücut Dikey Hizası', 'pelvic_tilt', 'body']];
    // Her kart kendi taramasının (kamera eğimi düzeltilmiş) değerini gösterir
    const frontalHtml = (view) => {
        const V = M.view[view] || {};
        let h = '';
        for (const [label, info, m] of FROWS) {
            const r = frontalCard(V[m], M.frontal[m], view);
            h += r ? row(_t(label), info, r.text, r.cls) : missRow(_t(label), info, _t('Ölçülemedi – noktalar bulunamadı'));
        }
        return h + rollLine(M.roll.frontal);
    };
    // Sol ve sağ yan arasındaki büyük farklar (güvenilirlik kontrolü)
    const sideGap = () => {
        const L = M.view.left || {}, R = M.view.right || {}, out = [];
        for (const [label, , m] of SROWS) if (L[m] && R[m]) { const d = Math.abs(L[m].v - R[m].v); if (d > 6) out.push(`${_t(label)}: ${_t('sol ve sağ yan arasında {d}° fark var; noktaları kontrol edin veya taramayı tekrarlayın').replace('{d}', d.toFixed(1))}`); }
        return out.map(note).join('');
    };
    const sagittalHtml = (view) => {
        const V = M.view[view] || {};
        let h = '';
        for (const [label, info, m] of SROWS) {
            const r = sagCard(V[m], M.sagittal[m], m);
            if (r) h += row(_t(label), info, r.text, r.cls);
            else if (m !== 'trunk' && M.earEstimated[view]) h += missRow(_t(label), info, _t('Kulak noktası bulunamadı – turuncu noktayı taramada kulağın üzerine sürükleyin'));
            else h += missRow(_t(label), info, _t('Ölçülemedi – noktalar bulunamadı'));
        }
        h += sideGap();
        const ns = (globalPostureState[view] || {})._nearSide;
        if (ns && ns !== view)
            h += note(_t(view === 'left' ? 'Bu taramada hastanın sağ tarafı kameraya dönük; Sol Yan taramasında sol taraf kameraya dönük olmalı' : 'Bu taramada hastanın sol tarafı kameraya dönük; Sağ Yan taramasında sağ taraf kameraya dönük olmalı'));
        if (M.facingUnsure[view]) h += note(_t('Hastanın baktığı yön taramadan belirlenemedi; öne/geriye yönünü kontrol edin'));
        return h + rollLine(M.roll.sagittal);
    };
    if (usable.front) document.getElementById('table_front').innerHTML = frontalHtml('front');
    if (usable.back) document.getElementById('table_back').innerHTML = frontalHtml('back');
    if (usable.left) document.getElementById('table_left').innerHTML = sagittalHtml('left');
    if (usable.right) document.getElementById('table_right').innerHTML = sagittalHtml('right');

    // 3) Bulgular: her ölçüm tek kez (birleşik değerden); üstüne yazma ve çift sayma yok
    let findings = new Map();
    let totalDev = 0;
    const add = (name, r, src) => { if (r && r.finding) { findings.set(name, { measure: r.measure, ratio: r.ratio }); totalDev += Math.abs(src.v); } };
    add("Omuz Asimetrisi", F.shoulder, M.frontal.shoulder);
    add("Pelvik Asimetri", F.hip, M.frontal.hip);
    add("Diz Asimetrisi", F.knee, M.frontal.knee);
    add("Baş Öne Eğikliği", S.head, M.sagittal.head);
    add("Gövde Eğimi", S.trunk, M.sagittal.trunk);
    add("Vücut Dikey Hizası", S.body, M.sagittal.body);
    window.lastPostureMetrics = M;

    // Genel Postür Skoru (takip göstergesi): 100 − (normal sınırı aşan sapmaların toplamı × 0,7)
    let generalScore = Math.max(0, Math.round(100 - (totalDev * 0.7)));

    // Postür Hizalama Endeksi: ölçülen her parametre normal sınır içindeyse %100; sınırı aştıkça
    // doğrusal azalır, sınırın 3 katında %0 olur. Endeks, ölçülebilen parametrelerin ortalamasıdır.
    const alignPart = (v, T) => { const a = Math.abs(v); return a <= T ? 100 : Math.max(0, 100 * (1 - (a - T) / (2 * T))); };
    const parts = [];
    for (const m of ['shoulder', 'hip', 'knee']) if (M.frontal[m]) parts.push(alignPart(M.frontal[m].v, FT));
    for (const m in SAG) if (M.sagittal[m]) parts.push(alignPart(SAG[m][2] ? Math.max(0, M.sagittal[m].v) : M.sagittal[m].v, ST));
    let stability = parts.length ? Math.round(parts.reduce((x, y) => x + y, 0) / parts.length) : 0;

    // Ekrana Yazdır
    updatePostureReportDate();

    const elScore = document.getElementById('stat_generalScore');
    const elFind = document.getElementById('stat_findingsCount');
    const elStab = document.getElementById('stat_stabilityIndex');

    if(elScore) elScore.innerText = generalScore;
    if(elFind) elFind.innerText = findings.size;
    if(elStab) elStab.innerText = "%" + stability;


    // Riskler Bölümü
        
    const CLINICAL_DATA = {
        "Omuz Asimetrisi": {
            risk: "Yüksek",
            klinik_anlam: "Sağ ve sol omuz eklemleri arasındaki yükseklik farkıdır. Kas dengesizliği, postüral alışkanlıklar veya skolyoz gibi nedenlerle ilişkili olabilir; nedenin belirlenmesi için klinik muayene gerekir.",
            biyomekanik: ["Skapulotorasik ritimde asimetri", "Rotator manşet kaslarında tek taraflı yük artışı", "Servikal bölge asimetrik yüklenmesi"],
            kaslar: { kisa: "Üst trapez (yüksek taraf), Levator skapula", zayif: "Alt trapez, Serratus anterior" },
            oneriler: ["Skapular retraksiyon (band pull-apart)", "Wall angel", "Tek taraflı üst trapez germe"],
            halk_dili: "Bir omzunuz diğerinden biraz daha yukarıda duruyor. Hep aynı omuza çanta asmak veya tek yana yaslanarak oturmak gibi alışkanlıklarla ilişkili olabilir."
        },
        "Pelvik Asimetri": {
            risk: "Yüksek",
            klinik_anlam: "Sağ ve sol kalça eklemleri arasındaki yükseklik farkıdır; pelvisin bir tarafının daha yüksekte olabileceğini düşündürür. Bacak boyu farkı veya kas dengesizliğiyle ilişkili olabilir. Not: Krista iliaka, SIAS ve SIPS noktaları ölçülmez; kesin değerlendirme için palpasyon ve bacak boyu ölçümü gerekir.",
            biyomekanik: ["Lomber omurgada (bel) asimetrik yüklenme", "Yürüyüşte asimetri olasılığı", "Kalça ve diz ekleminde asimetrik basınç"],
            kaslar: { kisa: "Quadratus lumborum (yüksek taraf), TFL", zayif: "Gluteus medius (düşük taraf), Adduktörler" },
            oneriler: ["Kalça abduktör güçlendirme (Clamshell)", "Tek bacak köprü (Single leg bridge)", "QL germe egzersizleri"],
            halk_dili: "Leğen kemiğinizin bir tarafı diğerinden daha yukarıda duruyor. Vücut ağırlığınızı sürekli tek bacağınıza vererek ayakta durmaktan veya bacak boyu farkından kaynaklanabilir."
        },
        "Baş Öne Eğikliği": {
            risk: "Yüksek",
            klinik_anlam: "Yandan bakıldığında kulağın omuz ekleminin önünde konumlanmasıdır (ileri baş postürü). Not: Bu ölçüm boyun eğriliğini (servikal lordoz) doğrudan ölçmez; klinik kraniovertebral açı (CVA) ile birebir aynı değildir.",
            biyomekanik: ["Boyun arka kaslarında ve üst trapezde artan statik yük", "Suboksipital bölgede gerginlik", "Uzun süreli ekran kullanımıyla ilişkili boyun-omuz yakınmaları"],
            kaslar: { kisa: "Suboksipital kaslar, SCM, Pektoralis", zayif: "Derin servikal fleksörler, Rhomboidler" },
            oneriler: ["Chin tuck (Çene çekme) egzersizi", "Pektoral germe (kapı arası)", "Servikal ekstansör güçlendirme"],
            halk_dili: "Başınız omuz hizanızın biraz önünde duruyor. Telefona veya bilgisayara uzun süre eğilerek bakmak gibi alışkanlıklarla ilişkili olabilir ve boyun-omuz kaslarına ek yük bindirebilir."
        },
        "Gövde Eğimi": {
            risk: "Orta",
            klinik_anlam: "Yandan bakıldığında omuz ile kalça eklemini birleştiren çizginin dikeyden sapmasıdır; gövdenin bütün olarak öne veya geriye eğik durduğunu gösterir. Not: Bu ölçüm sırt eğriliğini (torakal kifozu) doğrudan ölçmez.",
            biyomekanik: ["Ağırlık merkezinin öne veya arkaya kayması", "Öne eğimde bel ve kalça ekstansörlerinde yük artışı", "Ayakta durma ve denge stratejisinde değişiklik"],
            kaslar: { kisa: "Kalça fleksörleri, Pektoraller (öne eğimde)", zayif: "Gluteus maximus, Sırt ekstansörleri" },
            oneriler: ["Duvara yaslanarak postür farkındalığı", "Kalça fleksör (psoas) germe", "Glute bridge (köprü kurma)"],
            halk_dili: "Yandan bakıldığında gövdeniz hafifçe öne (veya geriye) eğik duruyor. Uzun süre aynı pozisyonda oturmak ve kalça önü kaslarının kısalması buna yol açabilir."
        },
        "Diz Asimetrisi": {
            risk: "Orta",
            klinik_anlam: "Sağ ve sol diz eklemleri arasındaki yükseklik farkıdır; bacak uzunluk farkı, pelvik seviye farkı veya ayak basış asimetrisiyle ilişkili olabilir. Not: Bu ölçüm dizlerin içe/dışa açılanmasını (valgus/varus, Q açısı) değerlendirmez; dinamik diz hizası için Squat (FPPA) testi kullanılmalıdır.",
            biyomekanik: ["Alt ekstremitede asimetrik yük dağılımı", "Pelvis ve bel bölgesinde telafi edici yüklenme", "Yürüyüşte adım asimetrisi olasılığı"],
            kaslar: { kisa: "TFL, Kalça adduktörleri", zayif: "Gluteus medius/maximus, VMO" },
            oneriler: ["Kalça dış rotator güçlendirme", "IT Band ve adduktör esnetme", "Propriyosepsiyon (denge) çalışmaları"],
            halk_dili: "Dizlerinizin yüksekliği arasında küçük bir fark var. Bacak uzunluğu farkı, ayak basışı veya ağırlığı tek bacağa verme alışkanlığıyla ilişkili olabilir."
        },
        "Vücut Dikey Hizası": {
            risk: "Orta",
            klinik_anlam: "Yandan bakıldığında kulak ile kalça eklemini birleştiren çizginin dikeyden sapmasıdır; vücudun bütün olarak öne ya da geriye yaslandığını (sway) gösterir. Not: Leğen kemiğinin öne/arkaya dönmesini (pelvik tilt) ölçmez; pelvik tilt için SIAS–SIPS noktaları gerekir.",
            biyomekanik: ["Yerçekimi hattının ayak bileğine göre öne/arkaya kayması", "Bel ve kalça çevresi kaslarında sürekli kasılma", "Ayakta uzun süre durmada çabuk yorulma"],
            kaslar: { kisa: "Kalça fleksörleri, Baldır kasları", zayif: "Gluteus maximus, Derin karın kasları" },
            oneriler: ["Ayna karşısında dik duruş farkındalığı", "Glute bridge (köprü kurma)", "Karın içi basınç / core aktivasyonu"],
            halk_dili: "Yandan bakıldığında vücudunuz bütün olarak hafifçe öne (veya geriye) yaslanmış duruyor. Ayakta dururken ağırlığınızı parmak uçlarına ya da topuklara vermekten kaynaklanabilir."
        },
    };

    const RISK_DATA = {
        "Omuz Asimetrisi": {
            title: "Omuz Simetri Sapması",
            risks: ["Tek tarafta omuz ve boyun ağrısı", "Kürek kemiği çevresinde çabuk yorulma", "Omuz hareketlerinde zorlanma"],
            img: "assets/risks/omuz.jpg"
        },
        "Pelvik Asimetri": {
            title: "Pelvik Simetri Sapması",
            risks: ["Bel bölgesinde tek taraflı zorlanma", "Kalça ve dize dengesiz yük binmesi", "Bir bacağı kısa hissetme eğilimi"],
            img: "assets/risks/kalca.jpg"
        },
        "Baş Öne Eğikliği": {
            title: "Öne Baş Postürü (Forward Head) Bulgusu",
            risks: ["Boyun ve üst sırt ağrısı", "Gerilim tipi baş ağrısı eğilimi", "Üst sırtta yuvarlaklaşma eğilimi", "Kolu yukarı kaldırırken omuzda zorlanma"],
            img: "assets/risks/bas.jpg"
        },
        "Gövde Eğimi": {
            title: "Gövde Öne/Geri Eğimi",
            risks: ["Bel ve sırt kaslarında çabuk yorulma", "Ağırlık merkezinin kayması", "Uzun süre ayakta durmada ağrı"],
            img: "assets/risks/bas.jpg"
        },
        "Diz Asimetrisi": {
            title: "Diz Seviye Farkı",
            risks: ["Bir bacağa daha fazla yük binmesi", "Kalça ve bel bölgesinde telafi edici zorlanma", "Uzun süre ayakta durma ve yürümede yorgunluk"],
            img: "assets/risks/kalca.jpg"
        },
        "Vücut Dikey Hizası": {
            title: "Vücut Dikey Hizasında Sapma (Öne/Geri Yaslanma)",
            risks: ["Bel ve kalça çevresinde zorlanma", "Denge ve duruş dayanıklılığında azalma", "Uzun süre ayakta durmada yorgunluk"],
            img: "assets/risks/kalca.jpg"
        },
    };



    const risksSection = document.getElementById('risksSection');
    const risksContainer = document.getElementById('risksContainer');
    
    if (risksSection && risksContainer) {
        risksContainer.innerHTML = '';
        if (findings.size > 0) {
            risksSection.classList.remove('hidden');
            findings.forEach((fd, f) => {
                const data = RISK_DATA[f];
                if (data) {
                    let liHtml = data.risks.map(r => `<li class="mb-2 text-slate-700">${(window.translateText||((s)=>s))(r)}</li>`).join('');
                    let cardHtml = `
                        <div class="bg-white border border-slate-200 rounded-2xl flex flex-col md:flex-row overflow-hidden shadow-sm items-stretch">
                            <div class="md:w-1/4 lg:w-1/5 bg-slate-50 border-r border-slate-100 flex flex-col items-center justify-center p-6">
                                <img src="/${data.img}" alt="${f}" class="w-full max-h-40 object-contain rounded-xl mix-blend-multiply">
                                <div class="w-full text-center text-[10px] font-bold mt-2 bg-white px-2 py-1 rounded shadow-sm border border-slate-100">
                                    <span class="text-slate-400">${(window.translateText||((s)=>s))('Şimdi')}</span> <i class="fa-solid fa-arrow-right text-slate-300 mx-1"></i> <span class="text-amber-600">${(window.translateText||((s)=>s))('Sonra')}</span>
                                </div>
                            </div>
                            <div class="md:w-3/4 lg:w-4/5 p-5 md:p-6">
                                <h4 class="text-lg font-bold text-slate-800 mb-1">${(window.translateText||((s)=>s))(data.title)}</h4>
                                <p class="text-xs font-bold text-rose-500 tracking-wider uppercase mb-4">${(window.translateText||((s)=>s))('Zamanla Oluşabilecek Olası Riskler')}</p>
                                <ul class="list-disc pl-5 text-sm">
                                    ${liHtml}
                                </ul>
                            </div>
                        </div>
                    `;
                    risksContainer.innerHTML += cardHtml;
                }
            });
        } else {
            risksSection.classList.add('hidden');
        }
    }

    const clinicalSection = document.getElementById('clinicalDetailsSection');
    const clinicalContainer = document.getElementById('clinicalDetailsContainer');
    
    if (clinicalSection && clinicalContainer) {
        clinicalContainer.innerHTML = '';
        if (findings.size > 0) {
            clinicalSection.classList.remove('hidden');
            findings.forEach((fd, f) => {
                const cData = CLINICAL_DATA[f];
                if (cData) {
                    const measureValue = fd.measure;
                    // Sapma derecesi ölçülen değere göre: sınırın 1,5 katına kadar hafif, 2,5 katına kadar orta, üstü belirgin
                    const level = fd.ratio < 1.5 ? 'Hafif' : fd.ratio < 2.5 ? 'Orta' : 'Belirgin';
                    const riskColor = level === 'Belirgin' ? 'bg-red-100 text-red-600 border-red-200' : level === 'Orta' ? 'bg-orange-100 text-orange-600 border-orange-200' : 'bg-amber-50 text-amber-700 border-amber-200';
                    const riskDot = level === 'Belirgin' ? 'text-red-500' : level === 'Orta' ? 'text-orange-500' : 'text-amber-500';
                    
                    let biyoHtml = cData.biyomekanik.map(r => `<li class="mb-1">${(window.translateText||((s)=>s))(r)}</li>`).join('');
                    let onerilerHtml = cData.oneriler.map(r => `<li class="mb-1">${(window.translateText||((s)=>s))(r)}</li>`).join('');
                    
                    let card = `
                        <div class="bg-white border border-slate-200 rounded-2xl shadow-sm p-6 md:p-8 avoid-break">
                            <!-- Header -->
                            <div class="flex justify-between items-start mb-4 border-b border-slate-100 pb-4">
                                <div>
                                    <h3 class="text-xl font-bold text-slate-800">${(window.translateText||((s)=>s))(f + ' Sapması')}</h3>
                                    <p class="text-sm text-slate-500 mt-1">${(window.translateText||((s)=>s))('Postür analizinde')} <strong>${(window.translateText||((s)=>s))(f)}</strong> ${(window.translateText||((s)=>s))('yönünde biyomekanik sapma gözlenmiştir.')} ${(window.translateText||((s)=>s))('Bulgular, kas dengesizliği örüntüleriyle uyumlu olabilir.')} ${(window.translateText||((s)=>s))('Bu bulgu bir hastalık tanısı değildir.')}</p>
                                </div>
                                <span class="${riskColor} border px-3 py-1 rounded-full text-xs font-bold whitespace-nowrap shadow-sm flex items-center gap-2">
                                    <i class="fa-solid fa-circle text-[8px] ${riskDot}"></i> ${(window.translateText||((s)=>s))('Sapma derecesi')}: ${(window.translateText||((s)=>s))(level)}
                                </span>
                            </div>
                            
                            <!-- Measurement Box -->
                            <div class="bg-slate-50 rounded-xl p-4 border border-slate-100 mb-6 flex items-center justify-between">
                                <span class="text-xs font-bold text-slate-500 tracking-wider">${(window.translateText||((s)=>s))('TESPİT EDİLEN ÖLÇÜM')}</span>
                                <span class="text-lg font-black text-indigo-900">${measureValue}</span>
                            </div>

                            <!-- 2 Column Details -->
                            <div class="grid grid-cols-1 md:grid-cols-2 gap-8 mb-6">
                                <div>
                                    <h4 class="text-xs font-bold text-slate-400 tracking-wider uppercase mb-2">${(window.translateText||((s)=>s))('KLİNİK ANLAMI')}</h4>
                                    <p class="text-sm text-slate-700 mb-6">${(window.translateText||((s)=>s))(cData.klinik_anlam)}</p>
                                    
                                    <h4 class="text-xs font-bold text-slate-400 tracking-wider uppercase mb-2">${(window.translateText||((s)=>s))('MUHTEMEL BİYOMEKANİK ETKİLER')}</h4>
                                    <ul class="list-disc pl-5 text-sm text-slate-700 space-y-1">
                                        ${biyoHtml}
                                    </ul>
                                </div>
                                <div>
                                    <h4 class="text-xs font-bold text-slate-400 tracking-wider uppercase mb-2">${(window.translateText||((s)=>s))('MUHTEMEL KISA / ZAYIF KASLAR')} <span class="lowercase normal-case">${(window.translateText||((s)=>s))('(Janda yaklaşımı - kesin tanı değildir)')}</span></h4>
                                    <div class="text-sm text-slate-700 mb-6 space-y-2">
                                        <p><strong class="text-slate-800">${(window.translateText||((s)=>s))('Kısa/gergin olabilir:')}</strong> ${(window.translateText||((s)=>s))(cData.kaslar.kisa)}</p>
                                        <p><strong class="text-slate-800">${(window.translateText||((s)=>s))('Zayıf/inhabe olabilir:')}</strong> ${(window.translateText||((s)=>s))(cData.kaslar.zayif)}</p>
                                    </div>
                                    
                                    <h4 class="text-xs font-bold text-slate-400 tracking-wider uppercase mb-2">${(window.translateText||((s)=>s))('DÜZELTİCİ ÖNERİLER')}</h4>
                                    <ul class="list-disc pl-5 text-sm text-slate-700 space-y-1">
                                        ${onerilerHtml}
                                    </ul>
                                </div>
                            </div>
                            
                            <!-- Layman's Terms Box -->
                            <div class="bg-emerald-50 border border-emerald-200 rounded-xl p-5 flex items-start gap-4">
                                <i class="fa-regular fa-comments text-emerald-600 text-2xl mt-1"></i>
                                <div>
                                    <h4 class="text-sm font-bold text-emerald-800 mb-1">${(window.translateText||((s)=>s))('Halk diliyle ne demek?')}</h4>
                                    <p class="text-sm text-emerald-700">${(window.translateText||((s)=>s))(cData.halk_dili)}</p>
                                </div>
                            </div>
                            
                        </div>
                    `;
                    clinicalContainer.innerHTML += card;
                }
            });
        } else {
            clinicalSection.classList.add('hidden');
        }
    }



}


function setupDragEvents(canvasId, viewType) {
    const canvas = document.getElementById(canvasId);
    if(!canvas) return;

    const newCanvas = canvas.cloneNode(true);
    canvas.parentNode.replaceChild(newCanvas, canvas);
    newCanvas.style.touchAction = 'none';

    newCanvas.addEventListener('pointerdown', (e) => {
        e.preventDefault(); // prevent scroll
        const state = globalPostureState[viewType];
        if(!state || state.error) return;
        
        const rect = newCanvas.getBoundingClientRect();
        const scale = 400 / state.height;
        const mouseX = (e.clientX - rect.left) * (newCanvas.width / rect.width);
        const mouseY = (e.clientY - rect.top) * (newCanvas.height / rect.height);

        let closestKey = null;
        let minDist = 20; 
        
        for(let key in state.keypoints) {
            const pt = state.keypoints[key];
            if(pt && pt.confidence > 0.3) {
                const px = pt.x * scale;
                const py = pt.y * scale;
                const dist = Math.sqrt(Math.pow(mouseX - px, 2) + Math.pow(mouseY - py, 2));
                if(dist < minDist) {
                    minDist = dist;
                    closestKey = key;
                }
            }
        }

        if(closestKey) {
            isDragging = true;
            draggedPointKey = closestKey;
            currentDragView = viewType;
            newCanvas.style.cursor = 'crosshair';
            newCanvas.style.touchAction = 'none';
        }
    });

    newCanvas.addEventListener('pointermove', (e) => {
        e.preventDefault(); // prevent scroll
        if(!isDragging || currentDragView !== viewType) return;
        
        const state = globalPostureState[viewType];
        const rect = newCanvas.getBoundingClientRect();
        const scale = 400 / state.height;
        const mouseX = (e.clientX - rect.left) * (newCanvas.width / rect.width);
        const mouseY = (e.clientY - rect.top) * (newCanvas.height / rect.height);

        const origX = mouseX / scale;
        const origY = mouseY / scale;
        const dp = state.keypoints[draggedPointKey];
        dp.x = origX; dp.y = origY;
        if (dp.estimated) { delete dp.estimated; dp.manual = true; }   // terapist yerleştirdi: artık gerçek nokta
        if (dp.confidence == null || dp.confidence < 0.9) dp.confidence = 0.9;

        const zPanel = document.getElementById('zoomPanel');
        const zCanvas = document.getElementById('zoomCanvas');
        if(zPanel && zCanvas) {
            zPanel.classList.remove('hidden');
            const zCtx = zCanvas.getContext('2d');
            
            // Zoom panelinde gercek fotografi goster
            let img = document.getElementById('preview_' + viewType);
            if(!img || !img.src) img = document.getElementById('orig_img_' + viewType);

            if(img && img.src) {
                zCtx.clearRect(0, 0, 256, 256);
                zCtx.save();
                // Koyu arka plan
                zCtx.fillStyle = '#0f172a';
                zCtx.fillRect(0,0,256,256);
                
                zCtx.translate(128, 128); 
                zCtx.scale(3, 3); 
                zCtx.drawImage(img, -origX, -origY); 
                zCtx.restore();
            }
        }

        refreshAllCanvases();
    });

    const stopDrag = async () => { 
        if(!isDragging) return;
        isDragging = false; 
        draggedPointKey = null; 
        currentDragView = null; 
        newCanvas.style.cursor = 'default';
        const zPanel = document.getElementById('zoomPanel');
        if(zPanel) zPanel.classList.add('hidden'); 
        
        // Otomatik kaydet
        if(currentAnalysisId && globalPostureState) {
            const payload = JSON.stringify(globalPostureState);
            try {
                const res = await authFetch(`/api/posture/${currentAnalysisId}/data`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ data: payload })
                });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                // Hafızadaki kopyayı da güncelle (başka analize geçip dönünce eski hâli gelmesin)
                const cached = (currentPatientAnalyses || []).find(a => a.id === currentAnalysisId);
                if (cached) cached.analysis_data = payload;
                showToast('✅ ' + (window.translateText || (s => s))('Nokta konumu kaydedildi'));
            } catch(e) {
                console.error("Nokta konumu kaydedilemedi:", e);
                showToast('⚠️ ' + (window.translateText || (s => s))('Nokta konumu kaydedilemedi, lütfen tekrar deneyin'));
            }
        } else if (globalPostureState) {
            showToast('⚠️ ' + (window.translateText || (s => s))('Nokta konumu kaydedilemedi: analiz kaydı bulunamadı'));
        }
    };

    newCanvas.addEventListener('pointerup', stopDrag);
    newCanvas.addEventListener('pointerleave', stopDrag);
    newCanvas.addEventListener('pointercancel', stopDrag);
}

function drawCanvas(canvasId, imgId, analysisData, viewType) {
    const canvas = document.getElementById(canvasId);
    if(!canvas) return {};
    const ctx = canvas.getContext('2d');
    
    // Yükleme formundaki imaj veya önbellekteki (DB'den gelen) gizli imaj
    let img = document.getElementById(imgId);
    // If preview image doesn't have a valid src (e.g. empty or same as url), fallback to orig_img
    if(!img || !img.getAttribute('src') || img.getAttribute('src') === '') {
        img = document.getElementById('orig_img_' + viewType);
    }

    const scale = 400 / analysisData.height; 
    canvas.width = analysisData.width * scale;
    canvas.height = 400;
    
    // Dijital İskelet Teması (Siyah/Koyu Lacivert Arkaplan)
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // ctx.fillStyle = "#0f172a"; 
    // ctx.fillRect(0, 0, canvas.width, canvas.height);
    
    // Fotoğrafı çok hafif (Ghost) olarak arkaya çiz
    if(img && img.src) {
        ctx.globalAlpha = 1.0;
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        ctx.globalAlpha = 1.0;
    }

    const kpts = analysisData.keypoints;
    let results = {};

    if ((viewType === 'left' || viewType === 'right') && analysisData._facingSure == null) {
        // burun/göz/bilek silinmeden önce bakış yönünü kaydet (eski kayıtlardaki değer, net tespit yoksa korunur)
        const f = _detectFacing(kpts);
        if (f != null) { analysisData._facing = f; analysisData._facingSure = true; }
        else analysisData._facingSure = false;
    }
    if (viewType === 'left' || viewType === 'right') {
        // Kameraya dönük taraf: güven puanı yüksek olan taraf (taramanın adından bağımsız).
        // Arkada kalan taraf kapalı olduğu için onun noktaları daha az güvenilirdir ve silinir.
        if (analysisData._nearSide == null) {
            const sc = side => ['ear', 'shoulder', 'elbow', 'wrist', 'hip', 'knee', 'ankle']
                .reduce((a, n) => a + ((kpts[side + '_' + n] || {}).confidence || 0), 0);
            analysisData._nearSide = sc('left') >= sc('right') ? 'left' : 'right';
        }
        const near = analysisData._nearSide, far = near === 'left' ? 'right_' : 'left_';
        for (let key in kpts) if (key.startsWith(far)) kpts[key] = null;
        kpts[near + '_eye'] = null; kpts.nose = null; kpts[near + '_elbow'] = null; kpts[near + '_wrist'] = null;
    }
    // Yan görünümde kulak bulunamadıysa tahmini bir nokta koy; terapist sürükleyerek doğru yere taşır.
    // Tahmini nokta ölçüme girmez; taşındığında gerçek nokta olur.
    if (viewType === 'left' || viewType === 'right') {
        const ns = analysisData._nearSide || viewType;
        const ek = ns + '_ear', sh = kpts[ns + '_shoulder'], hp = kpts[ns + '_hip'];
        const ear = kpts[ek], okp = p => p && (p.confidence == null || p.confidence >= 0.3);
        if (!okp(ear) && okp(sh) && okp(hp)) {
            const L = Math.hypot(sh.x - hp.x, sh.y - hp.y);
            kpts[ek] = ear ? { x: ear.x, y: ear.y, confidence: 0.35, estimated: true }          // modelin zayıf tahmini
                           : { x: sh.x, y: sh.y - 0.41 * L, confidence: 0.35, estimated: true }; // vücut oranından
        }
    }

    function drawLine(p1, p2, color="cyan", lineWidth=2) {
        if(!p1 || !p2) return;
        ctx.beginPath(); ctx.moveTo(p1.x * scale, p1.y * scale); ctx.lineTo(p2.x * scale, p2.y * scale);
        ctx.strokeStyle = color; ctx.lineWidth = lineWidth; 
        ctx.shadowBlur = 10; ctx.shadowColor = color; // Neon efekti
        ctx.stroke();
        ctx.shadowBlur = 0; // Efekti sifirla
    }

    function getMid(p1, p2) {
        if(p1 && p2) return { x: (p1.x + p2.x)/2, y: (p1.y + p2.y)/2 };
        return p1 || p2 || null;
    }

    function drawExtrapolatedLine(p1, p2, color="#22c55e", lineWidth=2) {
        if(!p1 || !p2) return;
        const dx = p2.x - p1.x; const dy = p2.y - p1.y;
        if (dy === 0) return;
        const t = (0 - (p1.y * scale)) / (dy * scale);
        const ext_x = (p1.x * scale) + t * (dx * scale);
        ctx.beginPath(); ctx.moveTo(p1.x * scale, p1.y * scale); ctx.lineTo(ext_x, 0);
        ctx.strokeStyle = color; ctx.lineWidth = lineWidth; 
        ctx.shadowBlur = 10; ctx.shadowColor = color;
        ctx.stroke();
        ctx.shadowBlur = 0;
    }

    // --- İskelet Bağlantılarını Çiz (Skeleton Bones) ---
    // Sadece görsel amaçlı omuz, dirsek, kalça, diz bağlantıları
    drawLine(kpts.left_shoulder, kpts.left_hip, "rgba(0,0,0,0.3)", 1);
    drawLine(kpts.right_shoulder, kpts.right_hip, "rgba(0,0,0,0.3)", 1);
    drawLine(kpts.left_hip, kpts.left_knee, "rgba(0,0,0,0.3)", 1);
    drawLine(kpts.right_hip, kpts.right_knee, "rgba(0,0,0,0.3)", 1);
    drawLine(kpts.left_knee, kpts.left_ankle, "rgba(0,0,0,0.3)", 1);
    drawLine(kpts.right_knee, kpts.right_ankle, "rgba(0,0,0,0.3)", 1);

    // Kırmızı Şakül Çizgisi
    let verticalRefPoint = null;
    if(viewType === 'front' || viewType === 'back') {
        verticalRefPoint = getMid(kpts.left_ankle, kpts.right_ankle);
    } else {
        verticalRefPoint = kpts.left_ankle || kpts.right_ankle;
    }

    if(verticalRefPoint) {
        ctx.beginPath();
        ctx.moveTo(verticalRefPoint.x * scale, 0);
        ctx.lineTo(verticalRefPoint.x * scale, canvas.height);
        ctx.strokeStyle = "#ef4444"; // Red
        ctx.lineWidth = 1.5;
        ctx.shadowBlur = 5; ctx.shadowColor = "#ef4444";
        ctx.stroke();
        ctx.shadowBlur = 0;
    }

    if(viewType === 'front' || viewType === 'back') {
        const midHip = getMid(kpts.left_hip, kpts.right_hip);
        const midHead = getMid(kpts.left_ear, kpts.right_ear) || kpts.nose;

        drawLine(kpts.left_shoulder, kpts.right_shoulder, "#3b82f6", 2.5); // Blue neon
        drawLine(kpts.left_hip, kpts.right_hip, "#3b82f6", 2.5);
        drawLine(kpts.left_elbow, kpts.right_elbow, "#3b82f6", 1.5); 
        drawLine(kpts.left_knee, kpts.right_knee, "#3b82f6", 2.5);   
        drawLine(kpts.left_ankle, kpts.right_ankle, "#3b82f6", 1.5); 
        
        results.shoulderSym = calcHorizontalAngle(kpts.left_shoulder, kpts.right_shoulder);
        results.hipSym = calcHorizontalAngle(kpts.left_hip, kpts.right_hip);
        results.kneeSym = calcHorizontalAngle(kpts.left_knee, kpts.right_knee);

        if(midHip && midHead) drawExtrapolatedLine(midHip, midHead, "#06b6d4", 2); // Cyan neon
    } 
    else if (viewType === 'left' || viewType === 'right') {
        const ear = kpts.left_ear || kpts.right_ear;
        const shoulder = kpts.left_shoulder || kpts.right_shoulder;
        const hip = kpts.left_hip || kpts.right_hip;

        if(shoulder && ear) {
            drawExtrapolatedLine(shoulder, ear, "#22c55e", 2); // Lime
            results.cervical = calcVerticalAngle(shoulder, ear);
        }
        if(shoulder && hip) {
            results.thoracic = calcVerticalAngle(shoulder, hip);
        }
        if(hip && ear) {
            drawExtrapolatedLine(hip, ear, "#06b6d4", 2); // Cyan
            results.pelvic = calcVerticalAngle(hip, ear);
        }
    }

    // NOKTALAR
    for(let key in kpts) {
        const point = kpts[key];
        if(point && point.confidence > 0.3) {
            ctx.beginPath();
            const isThisDragged = (isDragging && currentDragView === viewType && draggedPointKey === key);
            ctx.arc(point.x * scale, point.y * scale, isThisDragged ? 6 : (point.estimated ? 5 : 3), 0, 2 * Math.PI);
            ctx.fillStyle = isThisDragged ? "#fbbf24" : (point.estimated ? "#f97316" : "#fef08a"); // tahmini: turuncu
            ctx.fill();
            if (point.estimated && !isThisDragged) { ctx.lineWidth = 2; ctx.strokeStyle = "#ffffff"; ctx.stroke(); }
            if(isThisDragged) {
                ctx.shadowBlur = 10; ctx.shadowColor = "#fbbf24"; ctx.fill(); ctx.shadowBlur = 0;
            }
        }
    }
    return results;
}



// Başlangıç
showDashboard();


async function saveClinicalNotes() {
    if(!currentAnalysisId) return;
    const btn = event.currentTarget;
    const originalText = btn.innerHTML;
    const notes = document.getElementById('clinicalNotesInput').value;
    
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Kaydediliyor...';
    btn.disabled = true;
    
    try {
        const res = await authFetch(`/api/posture/${currentAnalysisId}/notes`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ notes: notes })
        });
        
        if(res.ok) {
            showToast("Klinik notlar başarıyla kaydedildi!");
            // Güncel veriyi hafızada da güncelle ki menüden değiştirince gitmesin
            const currentAnalysis = currentPatientAnalyses.find(a => a.id === currentAnalysisId);
            if(currentAnalysis) currentAnalysis.clinical_notes = notes;
        } else {
            showToast("Notlar kaydedilirken hata oluştu.");
        }
    } catch(err) {
        showToast("Sunucu bağlantı hatası!");
    } finally {
        btn.innerHTML = originalText;
        btn.disabled = false;
    }
}

// ═══════════════════════════════════════════════
//  KLİNİK OMURGA & SKOLYOZ ANALİZİ
// ═══════════════════════════════════════════════

function spinePreview(input, previewId, placeholderId) {
    if (!input.files || !input.files[0]) return;
    const reader = new FileReader();
    reader.onload = e => {
        const preview = document.getElementById(previewId);
        const placeholder = document.getElementById(placeholderId);
        preview.src = e.target.result;
        preview.classList.remove('hidden');
        placeholder.classList.add('hidden');
    };
    reader.readAsDataURL(input.files[0]);
}

async function runSpineAnalysis() {
    if (!currentPatientId) {
        alert('Lütfen önce bir hasta seçin.');
        return;
    }

    const backInput = document.getElementById('file_spine_back');
    const sideInput = document.getElementById('file_spine_side');
    const backFile = backInput && backInput.files ? backInput.files[0] : null;
    const sideFile = sideInput && sideInput.files ? sideInput.files[0] : null;

    if (!backFile && !sideFile) {
        alert('Lütfen en az bir tarama ekleyin (Arka veya Yan profil).');
        return;
    }

    const btn = document.getElementById('btnSpineAnalyze');
    const loading = document.getElementById('spineLoadingState');
    const results = document.getElementById('spineResultsSection');

    btn.classList.add('opacity-50', 'pointer-events-none');
    loading.classList.remove('hidden');
    results.classList.add('hidden');

    try {
        const formData = new FormData();
        formData.append('patient_id', currentPatientId);
        const lang = window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr';
        formData.append('lang', lang);
        if (backFile) {
            const compBack = await compressImage(backFile);
            formData.append('back_image', compBack);
        }
        if (sideFile) {
            const compSide = await compressImage(sideFile);
            formData.append('side_image', compSide);
        }

        const res = await authFetch('/api/spine/analyze', {
            method: 'POST',
            body: formData
        });
        const data = await res.json();

        if (!res.ok) {
            alert('Analiz hatası: ' + (data.detail || 'Bilinmeyen hata'));
            return;
        }

        renderSpineResults(data, data.analysis_id);

        // Geçmiş listesini güncelle ve yeni analizi seçili yap
        await loadSpineHistory(currentPatientId, false);
        if (data.analysis_id) {
            currentSpineAnalysisId = data.analysis_id;
            highlightSpineCard(data.analysis_id);
        }

        // Form alanlarını sıfırla
        if (backInput) backInput.value = '';
        if (sideInput) sideInput.value = '';
        const bPrev = document.getElementById('spineBackPreview');
        const bPlace = document.getElementById('spineBackPlaceholder');
        if (bPrev) bPrev.classList.add('hidden');
        if (bPlace) bPlace.classList.remove('hidden');

        const sPrev = document.getElementById('spineSidePreview');
        const sPlace = document.getElementById('spineSidePlaceholder');
        if (sPrev) sPrev.classList.add('hidden');
        if (sPlace) sPlace.classList.remove('hidden');

    } catch (err) {
        alert('Sunucu hatası: ' + err.message);
    } finally {
        btn.classList.remove('opacity-50', 'pointer-events-none');
        loading.classList.add('hidden');
    }
}

function statusColor(status) {
    if (!status) return 'text-slate-400';
    const s = status.toLowerCase();
    if (s === 'normal') return 'text-emerald-600';
    if (s === 'hafif' || s === 'mild') return 'text-amber-500';
    if (s.includes('artmış') || s.includes('belirgin') || s.includes('increased') || s.includes('significant')) return 'text-orange-600';
    if (s.includes('ciddi') || s.includes('severe') || s === 'high') return 'text-red-600';
    if (s === 'low') return 'text-emerald-600';
    if (s === 'moderate') return 'text-amber-500';
    return 'text-slate-600';
}

function scoliosisLabel(risk) {
    const _t = window.translateText || (s=>s);
    const map = {
        'low': '🟢 ' + _t('Düşük Risk'),
        'moderate': '🟡 ' + _t('Orta Risk'),
        'high': '🔴 ' + _t('Yüksek Risk')
    };
    return map[risk] || (risk ? _t(risk) : '—');
}

function deviationBar(mm) {
    const abs = Math.abs(mm || 0);
    const width = Math.min(abs * 3, 100);
    const color = abs < 5 ? 'bg-emerald-400' : abs < 15 ? 'bg-amber-400' : 'bg-red-500';
    return `<div class="flex items-center gap-1 justify-center">
        <div class="w-16 h-2 bg-slate-100 rounded-full overflow-hidden">
            <div class="${color} h-full rounded-full" style="width:${width}%"></div>
        </div>
    </div>`;
}

function renderSpineResults(data, selectedId = null) {
    const results = document.getElementById('spineResultsSection');
    const coronal = data.coronal;
    const sagittal = data.sagittal;

    // Tarih & Saat Formatlama
    let dateStr = 'Yeni Analiz';
    if (data.created_at) {
        const d = new Date(data.created_at + (data.created_at.endsWith('Z') ? '' : 'Z'));
        dateStr = formatAppDate(d, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    } else {
        dateStr = formatAppDate(new Date(), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    }
    const dateEl = document.getElementById('spineAnalysisDate');
    const _t = window.translateText || (s=>s);
    if (dateEl) dateEl.textContent = _t('Analiz Tarihi:') + ' ' + dateStr;

    // Görseller
    const photosRow = document.getElementById('spineResultPhotosRow');
    const backBox = document.getElementById('spineResultBackBox');
    const sideBox = document.getElementById('spineResultSideBox');
    const backImg = document.getElementById('spineResultBackImg');
    const sideImg = document.getElementById('spineResultSideImg');

    if (photosRow) {
        let hasPhoto = false;
        if (data.back_image_path) {
            backImg.src = '/' + data.back_image_path.replace(/\\/g, '/');
            backBox.classList.remove('hidden');
            hasPhoto = true;
        } else {
            backBox.classList.add('hidden');
        }

        if (data.side_image_path) {
            sideImg.src = '/' + data.side_image_path.replace(/\\/g, '/');
            sideBox.classList.remove('hidden');
            hasPhoto = true;
        } else {
            sideBox.classList.add('hidden');
        }

        if (hasPhoto) {
            photosRow.classList.remove('hidden');
        } else {
            photosRow.classList.add('hidden');
        }
    }

    // ── Metrik Kartlar ──
    if (sagittal) {
        const ky = sagittal.kyphosis_angle_deg;
        const lo = sagittal.lordosis_angle_deg;
        const fhp = sagittal.forward_head_mm;

        document.getElementById('metricKyphosis').textContent = ky ? ky + '°' : '—';
        document.getElementById('metricLordosis').textContent = lo ? lo + '°' : '—';
        document.getElementById('metricFHP').textContent = fhp != null ? fhp + ' mm' : '—';

        const kyEl = document.getElementById('metricKyphosisStatus');
        kyEl.textContent = _t(sagittal.kyphosis_status) || '';
        kyEl.className = 'text-xs font-bold mt-1 ' + statusColor(sagittal.kyphosis_status);

        const loEl = document.getElementById('metricLordosisStatus');
        loEl.textContent = _t(sagittal.lordosis_status) || '';
        loEl.className = 'text-xs font-bold mt-1 ' + statusColor(sagittal.lordosis_status);

        const fhpEl = document.getElementById('metricFHPStatus');
        fhpEl.textContent = _t(sagittal.fhp_status) || '';
        fhpEl.className = 'text-xs font-bold mt-1 ' + statusColor(sagittal.fhp_status);
    } else {
        document.getElementById('metricKyphosis').textContent = '—';
        document.getElementById('metricLordosis').textContent = '—';
        document.getElementById('metricFHP').textContent = '—';
        document.getElementById('metricKyphosisStatus').textContent = '';
        document.getElementById('metricLordosisStatus').textContent = '';
        document.getElementById('metricFHPStatus').textContent = '';
    }

    if (coronal) {
        const scEl = document.getElementById('metricScoliosis');
        scEl.textContent = scoliosisLabel(coronal.scoliosis_risk);
        scEl.className = 'text-xl font-black ' + statusColor(coronal.scoliosis_risk);
    } else {
        const scEl = document.getElementById('metricScoliosis');
        scEl.textContent = '—';
        scEl.className = 'text-xl font-black text-slate-400';
    }

    // ── Koronal Tablo ──
    const corSec = document.getElementById('coronalSection');
    if (coronal && coronal.markers) {
        if (corSec) corSec.classList.remove('hidden');
        const tbody = document.getElementById('coronalTableBody');
        const markerLabels = { 'C7': 'C7 Vertebra', 'T7': _t('T7/T8 Bölgesi'), 'L3': _t('L3/L4 Bölgesi'), 'S1': 'S1 Vertebra' };
        tbody.innerHTML = Object.entries(coronal.markers).map(([key, m]) => {
            const dev = m.dev_mm || 0;
            const dir = m.direction === 'right' ? ('→ ' + _t('Sağa')) : m.direction === 'left' ? ('← ' + _t('Sola')) : _t('Merkez');
            const status = Math.abs(dev) < 5 ? `<span class="text-emerald-600 font-bold">${_t('Normal')}</span>`
                         : Math.abs(dev) < 15 ? `<span class="text-amber-500 font-bold">${_t('Hafif Sapma')}</span>`
                         : `<span class="text-red-600 font-bold">${_t('Belirgin Sapma')}</span>`;
            return `<tr class="hover:bg-slate-50">
                <td class="py-2.5 px-2 font-bold text-slate-700">${markerLabels[key] || key}</td>
                <td class="py-2.5 px-2 text-center font-black text-slate-800">${dev} mm</td>
                <td class="py-2.5 px-2 text-center text-slate-500">${dir}</td>
                <td class="py-2.5 px-2 text-center">${status}</td>
                <td class="py-2.5 px-2 text-center">${deviationBar(dev)}</td>
            </tr>`;
        }).join('');

        document.getElementById('shoulderDiff').textContent =
            (coronal.shoulder_level_diff_mm || 0) + ' mm ' + ((coronal.shoulder_level_diff_mm || 0) > 5 ? '⚠️' : '✅');
        document.getElementById('pelvisTilt').textContent =
            (coronal.pelvis_tilt_mm || 0) + ' mm ' + ((coronal.pelvis_tilt_mm || 0) > 8 ? '⚠️' : '✅');
    } else {
        if (corSec) corSec.classList.add('hidden');
    }

    // ── Sagital Özet ──
    const sagSec = document.getElementById('sagittalSection');
    const lang = window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr';
    if (sagittal) {
        if (sagSec) sagSec.classList.remove('hidden');
        document.getElementById('sagKyphosis').textContent =
            sagittal.kyphosis_angle_deg ? sagittal.kyphosis_angle_deg + '°' : '—';
        document.getElementById('sagLordosis').textContent =
            sagittal.lordosis_angle_deg ? sagittal.lordosis_angle_deg + '°' : '—';
        document.getElementById('sagFHP').textContent =
            sagittal.forward_head_mm != null ? sagittal.forward_head_mm + ' mm' : '—';
        document.getElementById('sagittalSummaryText').textContent =
            sagittal.sagittal_summary || '';
    } else {
        if (sagSec) sagSec.classList.add('hidden');
    }

    // ── AI Raporu ──
    const repText = data.report || data.ai_report_text || '';
    const reportEl = document.getElementById('spineAiReport');
    if (repText) {
        const translatedMd = (window.translateSpineReportMarkdown ? window.translateSpineReportMarkdown(repText, lang) : repText);
        if (typeof marked !== 'undefined') {
            reportEl.innerHTML = safeMarkdown(translatedMd);
        } else {
            reportEl.innerHTML = '<pre class="whitespace-pre-wrap text-sm">' + translatedMd + '</pre>';
        }

        const analysisId = selectedId || data.id || data.analysis_id;
        if (analysisId && lang !== 'tr') {
            fetchSpineReportTranslation(analysisId, lang);
        }
    } else {
        reportEl.innerHTML = `<p class="text-sm text-slate-400">${_t('Rapor metni oluşturulamadı.')}</p>`;
    }

    results.classList.remove('hidden');
    if (selectedId) {
        highlightSpineCard(selectedId);
    }
}

window._spineReportTranslationCache = window._spineReportTranslationCache || {};

async function fetchSpineReportTranslation(analysisId, lang) {
    const cacheKey = `${analysisId}_${lang}`;
    if (window._spineReportTranslationCache[cacheKey]) {
        applyTranslatedSpineReport(window._spineReportTranslationCache[cacheKey]);
        return;
    }
    try {
        const res = await authFetch(`/api/spine/${analysisId}/translate-report?target_lang=${lang}`, {
            method: 'POST'
        });
        if (res.ok) {
            const data = await res.json();
            if (data && (data.report || data.sagittal_summary)) {
                window._spineReportTranslationCache[cacheKey] = data;
                if (currentSpineAnalysisId === analysisId) {
                    applyTranslatedSpineReport(data);
                }
            }
        }
    } catch(err) {
        console.error("Spine report translate fetch error:", err);
    }
}

function applyTranslatedSpineReport(data) {
    const reportEl = document.getElementById('spineAiReport');
    if (reportEl && data.report) {
        if (typeof marked !== 'undefined') {
            reportEl.innerHTML = safeMarkdown(data.report);
        } else {
            reportEl.innerHTML = '<pre class="whitespace-pre-wrap text-sm">' + data.report + '</pre>';
        }
    }
    const sagEl = document.getElementById('sagittalSummaryText');
    if (sagEl && data.sagittal_summary) {
        sagEl.textContent = data.sagittal_summary;
    }
}

function highlightSpineCard(id) {
    document.querySelectorAll('.spine-history-card').forEach(c => {
        if (c.dataset.id == id) {
            c.classList.add('ring-2', 'ring-indigo-600', 'border-indigo-600', 'bg-indigo-50/50');
        } else {
            c.classList.remove('ring-2', 'ring-indigo-600', 'border-indigo-600', 'bg-indigo-50/50');
        }
    });
}

async function loadSpineHistory(patientId = null, autoSelectLatest = false) {
    const pid = patientId || currentPatientId;
    if (!pid) return;

    try {
        const res = await authFetch(`/api/spine/patient/${pid}`);
        if (!res.ok) return;
        const data = await res.json();
        currentSpineHistory = data || [];

        const cardEl = document.getElementById('spineHistoryCard');
        const listEl = document.getElementById('spineHistoryList');
        const countEl = document.getElementById('spineHistoryCount');

        if (!cardEl || !listEl) return;

        if (countEl) countEl.textContent = currentSpineHistory.length;

        if (currentSpineHistory.length === 0) {
            cardEl.classList.add('hidden');
            if (!currentSpineAnalysisId) {
                const results = document.getElementById('spineResultsSection');
                if (results) results.classList.add('hidden');
            }
            return;
        }

        cardEl.classList.remove('hidden');

        listEl.innerHTML = currentSpineHistory.map((item, index) => {
            const dateStr = formatAppDate(item.created_at, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            const isLatest = index === 0;
            const badge = isLatest 
                ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-indigo-100 text-indigo-700">${(window.translateText||((s)=>s))('En Güncel')}</span>` 
                : `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">${(window.translateText||((s)=>s))('Geçmiş')} #${currentSpineHistory.length - index}</span>`;

            const kifoz = item.sagittal && item.sagittal.kyphosis_angle_deg ? `${item.sagittal.kyphosis_angle_deg}°` : null;
            const lordoz = item.sagittal && item.sagittal.lordosis_angle_deg ? `${item.sagittal.lordosis_angle_deg}°` : null;
            const skolyoz = item.coronal && item.coronal.scoliosis_risk ? scoliosisLabel(item.coronal.scoliosis_risk) : null;

            let metricsPill = [];
            const _t = window.translateText || (s=>s);
            if (kifoz) metricsPill.push(`${_t('Kifoz')}: <b>${kifoz}</b>`);
            if (lordoz) metricsPill.push(`${_t('Lordoz')}: <b>${lordoz}</b>`);
            if (skolyoz) metricsPill.push(`${_t('Skolyoz')}: <b>${skolyoz}</b>`);

            const previewImg = item.side_image_path || item.back_image_path;
            const imgHtml = previewImg 
                ? `<img src="/${previewImg.replace(/\\/g, '/')}" class="w-12 h-12 rounded-lg object-cover border border-slate-200 flex-shrink-0" onerror="this.style.display='none'">` 
                : `<div class="w-12 h-12 rounded-lg bg-indigo-50 text-indigo-400 flex items-center justify-center flex-shrink-0"><i class="fa-solid fa-bone text-lg"></i></div>`;

            return `
                <div data-id="${item.id}" onclick="selectSpineAnalysis(${item.id})"
                     class="spine-history-card group relative flex items-center gap-3 p-3 bg-white border border-slate-200 rounded-xl hover:border-indigo-500 hover:shadow-md cursor-pointer transition-all flex-shrink-0 min-w-[240px] max-w-[280px]">
                    ${imgHtml}
                    <div class="flex-1 min-w-0">
                        <div class="flex items-center justify-between gap-1 mb-1">
                            ${badge}
                            <button onclick="deleteSpineAnalysis(${item.id}, event)" 
                                    class="text-slate-300 hover:text-red-600 transition-colors p-1" title="Analizi Sil">
                                <i class="fa-solid fa-trash text-xs"></i>
                            </button>
                        </div>
                        <p class="text-xs font-black text-slate-800 truncate">${dateStr}</p>
                        <p class="text-[11px] text-slate-500 truncate mt-0.5">${metricsPill.join(' • ') || 'Ölçüm kaydı'}</p>
                    </div>
                </div>
            `;
        }).join('');

        if (autoSelectLatest && currentSpineHistory.length > 0) {
            selectSpineAnalysis(currentSpineHistory[0].id);
        }

    } catch (err) {
        console.error("loadSpineHistory error:", err);
    }
}

function selectSpineAnalysis(analysisId) {
    currentSpineAnalysisId = analysisId;
    const item = currentSpineHistory.find(x => x.id === analysisId);
    if (item) {
        renderSpineResults(item, analysisId);
    }
}

async function deleteSpineAnalysis(analysisId, event) {
    if (event) event.stopPropagation();
    if (!confirm('Bu omurga analizi kaydını silmek istediğinize emin misiniz?')) return;

    try {
        const res = await authFetch(`/api/spine/${analysisId}`, { method: 'DELETE' });
        if (res.ok) {
            if (currentSpineAnalysisId === analysisId) {
                currentSpineAnalysisId = null;
            }
            await loadSpineHistory(currentPatientId, true);
        } else {
            alert('Silinirken hata oluştu.');
        }
    } catch (e) {
        alert('Sunucu hatası: ' + e.message);
    }
}

// ═══════════════════════════════════════════════
//  EGZERSİZ YÖNETİMİ
// ═══════════════════════════════════════════════

let exerciseLibrary = [];

const EXERCISE_CATEGORY_META = {
    'BOYUN': { icon: 'fa-head-side-couch', color: 'indigo', subtitle: 'Servikal bölge ve boyun hareketliliği' },
    'OMURGA': { icon: 'fa-arrows-up-down', color: 'blue', subtitle: 'Omurga hizalama ve dekompresyon' },
    'SKOLYOZ': { icon: 'fa-wave-square', color: 'purple', subtitle: 'Asimetri ve 3D omurga düzeltme' },
    'DURUŞ': { icon: 'fa-person-walking', color: 'teal', subtitle: 'Kifoz, lordoz ve genel postür güçlendirme' },
    'PELVİK': { icon: 'fa-ring', color: 'emerald', subtitle: 'Pelvik tilt ve merkez bölge stabilizasyonu' },
    'OMUZ': { icon: 'fa-dumbbell', color: 'amber', subtitle: 'Skapular retraksiyon ve omuz kuşağı' },
    'NEFES': { icon: 'fa-lungs', color: 'cyan', subtitle: 'Solunum kontrolü ve göğüs kafesi ekspansiyonu' },
    'DİRSEK': { icon: 'fa-hand-back-fist', color: 'rose', subtitle: 'Üst ekstremite ve dirsek mobilizasyonu' },
    'DİZ': { icon: 'fa-bone', color: 'orange', subtitle: 'Alt ekstremite hizalama ve diz stabilizasyonu' },
    'BİLEK': { icon: 'fa-hand', color: 'slate', subtitle: 'Karpal ve el bileği kuvvetlendirme' }
};

async function loadLibrary(force = false) {
    const lang = window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr';
    if (!force && exerciseLibrary.length > 0 && exerciseLibrary._lang === lang) return;
    try {
        const res = await authFetch(`/api/exercises?lang=${lang}`);
        if (res.ok) {
            exerciseLibrary = await res.json();
            exerciseLibrary._lang = lang;
        }
    } catch (e) {
        console.error("Library load error", e);
    }
}

async function loadPrescribedExercises() {
    if (!currentAnalysisId) return;
    try {
        const lang = window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr';
        const res = await authFetch(`/api/posture/${currentAnalysisId}/exercises?lang=${lang}`);
        if(res.ok) {
            const data = await res.json();
            window.currentPrescribedData = data;
            renderPrescribedTable(data);
        }
    } catch (e) {
        console.error("Prescribed fetch error", e);
    }
}

function renderPrescribedTable(data) {
    const tbody = document.getElementById('exerciseTableBody');
    const _t = window.translateText || (s=>s);
    if (!data || data.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-8 text-center text-slate-400 font-medium">${_t('Henüz egzersiz reçetesi oluşturulmadı.')}</td></tr>`;
        return;
    }
    
    tbody.innerHTML = data.map(item => `
        <tr class="border-b border-slate-100 hover:bg-slate-50/80 transition-colors">
            <td class="p-3 text-center align-middle">
                <div class="w-16 h-16 bg-white p-1 rounded-xl border border-slate-200 shadow-sm mx-auto flex items-center justify-center overflow-hidden">
                    <img src="/${item.image_path}" class="w-full h-full object-contain cursor-pointer hover:scale-125 transition-transform" onerror="this.src='https://via.placeholder.com/150?text=Gorsel+Yok'">
                </div>
            </td>
            <td class="p-3 align-middle">
                <div class="font-black text-slate-800 text-sm mb-1">${_t(item.name)}</div>
                <div class="flex items-center gap-2 mb-1.5">
                    <span class="inline-block bg-indigo-100 text-indigo-700 text-xs px-2.5 py-0.5 rounded-full font-bold">${_t(item.category)}</span>
                </div>
                <div class="text-xs text-slate-500 leading-relaxed max-w-xl" title="${_t(item.description).replace(/"/g, '&quot;')}">${_t(item.description)}</div>
            </td>
            <td class="p-3 text-center align-middle">
                <div class="inline-flex items-center justify-center border border-slate-200 rounded-xl bg-white shadow-sm overflow-hidden">
                    <button type="button" onclick="stepSets(${item.id}, -1)" class="px-2 py-1.5 text-slate-400 hover:text-indigo-600 hover:bg-slate-50 transition-colors text-xs font-black">-</button>
                    <input type="text" id="sets_input_${item.id}" value="${item.sets}" onchange="updatePrescribed(${item.id}, this.value, document.getElementById('reps_input_${item.id}').value)" class="w-10 py-1.5 text-center text-sm font-bold text-slate-700 focus:outline-none">
                    <button type="button" onclick="stepSets(${item.id}, 1)" class="px-2 py-1.5 text-slate-400 hover:text-indigo-600 hover:bg-slate-50 transition-colors text-xs font-black">+</button>
                </div>
            </td>
            <td class="p-3 text-center align-middle">
                <div class="inline-flex items-center justify-center">
                    <input type="text" id="reps_input_${item.id}" value="${_t(item.reps)}" onchange="updatePrescribed(${item.id}, document.getElementById('sets_input_${item.id}').value, this.value)" class="w-24 p-2 border border-slate-200 rounded-xl text-center text-sm font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 bg-white shadow-sm">
                </div>
            </td>
            <td class="p-3 text-center align-middle">
                ${item.video_url ? `
                <div class="flex flex-col items-center justify-center gap-1.5">
                    <div class="w-14 h-14 bg-white p-1 border border-slate-200 rounded-xl shadow-sm shrink-0">
                        <img src="${qrDataUrl(item.video_url, 150)}" alt="QR" class="w-full h-full object-contain">
                    </div>
                    <a href="${item.video_url}" target="_blank" class="text-[11px] text-rose-600 hover:text-rose-700 font-bold inline-flex items-center gap-1 whitespace-nowrap bg-rose-50 hover:bg-rose-100 px-2 py-0.5 rounded transition-colors">
                        <i class="fa-brands fa-youtube"></i> ${_t('Video İzle')}
                    </a>
                </div>` : `<span class="text-xs text-slate-400 italic">${_t('Video Yok')}</span>`}
            </td>
            <td class="p-3 text-center align-middle" data-html2canvas-ignore="true">
                <button onclick="deletePrescribed(${item.id})" class="text-slate-300 hover:text-rose-600 hover:bg-rose-50 p-2.5 rounded-xl transition-all">
                    <i class="fa-solid fa-trash-can"></i>
                </button>
            </td>
        </tr>
    `).join('');
}

function stepSets(assignId, delta) {
    const input = document.getElementById(`sets_input_${assignId}`);
    if (!input) return;
    let current = parseInt(input.value) || 1;
    current = Math.max(1, Math.min(10, current + delta));
    input.value = current;
    const repsInput = document.getElementById(`reps_input_${assignId}`);
    const repsVal = repsInput ? repsInput.value : "10";
    updatePrescribed(assignId, current, repsVal);
}

async function updatePrescribed(assignId, sets, reps) {
    try {
        await authFetch(`/api/posture/${currentAnalysisId}/exercises/${assignId}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sets: sets.toString(), reps: reps.toString() })
        });
    } catch(e) {
        console.error("Update error", e);
    }
}

async function deletePrescribed(assignId) {
    const _t = window.translateText || (s=>s);
    if(!confirm(_t('Bu egzersizi silmek istediğinize emin misiniz?'))) return;
    try {
        await authFetch(`/api/posture/${currentAnalysisId}/exercises/${assignId}`, {
            method: 'DELETE'
        });
        loadPrescribedExercises();
    } catch(e) {
        console.error("Delete error", e);
    }
}

async function suggestExercises() {
    const _t = window.translateText || (s=>s);
    if(!currentAnalysisId) {
        alert(_t("Lütfen önce bir analiz seçin veya yeni hasta analizi yapın."));
        return;
    }
    const btn = document.getElementById('btnSuggest');
    btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${_t('Öneriliyor...')}`;
    btn.classList.add('opacity-50', 'pointer-events-none');
    
    try {
        const res = await authFetch(`/api/posture/${currentAnalysisId}/exercises/suggest`, { method: 'POST' });
        if(res.ok) {
            await loadPrescribedExercises();
            if (typeof showToast === 'function') {
                showToast(_t("Kişiselleştirilmiş klinik postür egzersizleri başarıyla önerildi."));
            }
        } else {
            const err = await res.text(); alert('Hata oluştu: ' + res.status + ' - ' + err);
        }
    } catch(e) {
        console.error(e);
    } finally {
        btn.innerHTML = `<i class="fa-solid fa-wand-magic-sparkles"></i> <span data-i18n="AI ile Egzersiz Öner">${_t('AI ile Egzersiz Öner')}</span>`;
        btn.classList.remove('opacity-50', 'pointer-events-none');
    }
}

let activeCategory = null;

async function openExerciseModal(context = 'posture') {
    const _t = window.translateText || (s=>s);
    currentExerciseContext = context;
    if(context === 'posture' && !currentAnalysisId) {
        alert(_t("Önce bir analiz seçmelisiniz.")); return;
    }
    if(context === 'scoliosis' && typeof window.currentScoliosisId !== 'undefined' && !window.currentScoliosisId) {
        alert(_t("Önce resmi kaydetmelisiniz.")); return;
    }
    document.getElementById('exerciseModal').classList.remove('hidden');
    await loadLibrary();
    activeCategory = null;
    document.getElementById('exerciseSearch').value = '';
    renderCategories();
}

function closeExerciseModal() {
    document.getElementById('exerciseModal').classList.add('hidden');
    document.getElementById('exerciseSearch').value = '';
    activeCategory = null;
}

function renderCategories() {
    activeCategory = null;
    const container = document.getElementById('libraryList');
    const _t = window.translateText || (s=>s);
    
    // Group exercises by raw category
    const catCounts = {};
    exerciseLibrary.forEach(e => {
        const key = (e.raw_category || e.category || '').toUpperCase();
        if (key) {
            catCounts[key] = (catCounts[key] || 0) + 1;
        }
    });

    const knownOrder = ['BOYUN', 'OMURGA', 'SKOLYOZ', 'DURUŞ', 'PELVİK', 'OMUZ', 'NEFES', 'DİRSEK', 'DİZ', 'BİLEK'];
    const categories = Object.keys(catCounts).sort((a, b) => {
        const ia = knownOrder.indexOf(a);
        const ib = knownOrder.indexOf(b);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return a.localeCompare(b);
    });
    
    container.innerHTML = categories.map(cat => {
        const meta = EXERCISE_CATEGORY_META[cat] || { icon: 'fa-folder-open', color: 'indigo', subtitle: 'Klinik egzersizler' };
        const count = catCounts[cat] || 0;
        const localizedCat = _t(cat);
        const localizedSub = _t(meta.subtitle);

        return `
            <div onclick="selectCategory('${cat}')" class="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between hover:border-indigo-500 hover:shadow-md cursor-pointer transition-all group">
                <div class="flex items-center gap-4 min-w-0">
                    <div class="w-12 h-12 bg-indigo-50 text-indigo-600 rounded-xl flex items-center justify-center text-xl shrink-0 group-hover:scale-110 transition-transform shadow-inner">
                        <i class="fa-solid ${meta.icon}"></i>
                    </div>
                    <div class="min-w-0">
                        <div class="font-black text-slate-800 group-hover:text-indigo-600 text-base transition-colors truncate">
                            ${localizedCat}
                        </div>
                        <div class="text-xs text-slate-400 truncate mt-0.5">
                            ${localizedSub}
                        </div>
                    </div>
                </div>
                <div class="flex items-center gap-3 shrink-0 ml-2">
                    <span class="text-xs font-bold bg-slate-100 text-slate-600 group-hover:bg-indigo-100 group-hover:text-indigo-700 px-2.5 py-1 rounded-full transition-colors">
                        ${count} ${_t('Egzersiz')}
                    </span>
                    <i class="fa-solid fa-chevron-right text-slate-300 group-hover:text-indigo-600 transition-colors text-sm"></i>
                </div>
            </div>
        `;
    }).join('');
}

function selectCategory(cat) {
    activeCategory = cat;
    document.getElementById('exerciseSearch').value = '';
    const filtered = exerciseLibrary.filter(x => (x.raw_category || x.category || '').toUpperCase() === cat.toUpperCase());
    renderExerciseList(filtered, true, cat);
}

function renderExerciseList(list, showBack = false, categoryKey = null) {
    const container = document.getElementById('libraryList');
    const _t = window.translateText || (s=>s);
    
    let html = '';
    if (showBack) {
        const catName = categoryKey ? _t(categoryKey) : '';
        html += `
        <div class="col-span-full mb-3 flex items-center justify-between">
            <button onclick="renderCategories()" class="text-sm font-bold text-slate-600 hover:text-indigo-600 flex items-center gap-2 transition-colors px-3 py-1.5 bg-white border border-slate-200 rounded-xl inline-flex shadow-sm hover:border-indigo-300">
                <i class="fa-solid fa-arrow-left"></i> ${_t('Kategorilere Dön')}
            </button>
            ${categoryKey ? `<span class="text-xs font-black uppercase text-indigo-700 bg-indigo-50 px-3 py-1 rounded-full border border-indigo-100">${catName} (${list.length})</span>` : ''}
        </div>
        `;
    }

    if (list.length === 0) {
        html += `<div class="col-span-full text-center text-slate-500 py-12 font-medium">${_t('Sonuç bulunamadı.')}</div>`;
    } else {
        html += list.map(item => `
            <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col justify-between hover:border-indigo-300 hover:shadow-md transition-all">
                <div class="flex items-start gap-4">
                    <div class="w-20 h-20 shrink-0 bg-white border border-slate-200 rounded-xl p-1 flex items-center justify-center overflow-hidden">
                        <img src="/${item.image_path}" class="w-full h-full object-contain" onerror="this.src='https://via.placeholder.com/150?text=Gorsel+Yok'">
                    </div>
                    <div class="flex-1 min-w-0">
                        <h4 class="font-black text-slate-800 text-sm leading-snug line-clamp-2 mb-1" title="${_t(item.name)}">${_t(item.name)}</h4>
                        <div class="text-xs text-indigo-600 font-bold mb-1.5">
                            <span class="bg-indigo-50 px-2 py-0.5 rounded">${_t(item.category)}</span>
                        </div>
                        <div class="text-xs text-slate-500 line-clamp-3 leading-relaxed" title="${_t(item.description).replace(/"/g, '&quot;')}">${_t(item.description)}</div>
                    </div>
                </div>
                <div class="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between">
                    <div>
                        ${item.video_url ? `
                            <a href="${item.video_url}" target="_blank" class="inline-flex items-center gap-1.5 text-xs text-rose-600 bg-rose-50 hover:bg-rose-100 px-2.5 py-1.5 rounded-lg font-bold transition-colors">
                                <i class="fa-brands fa-youtube text-sm"></i> ${_t('Video İzle')}
                            </a>
                        ` : `<span class="text-[11px] text-slate-400 italic">${_t('Video Yok')}</span>`}
                    </div>
                    <button onclick="addPrescribed(${item.id})" class="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all shadow-sm">
                        <i class="fa-solid fa-plus"></i> ${_t('Kütüphaneden Manuel Ekle').split(' ')[0] || 'Ekle'}
                    </button>
                </div>
            </div>
        `).join('');
    }
    container.innerHTML = html;
}

function filterExercises() {
    const q = document.getElementById('exerciseSearch').value.toLowerCase().trim();
    const _t = window.translateText || (s=>s);
    
    // Eğer arama kutusu boşaldıysa kategorilere veya seçili kategoriye dön
    if (q.length < 2) {
        if (activeCategory) {
            selectCategory(activeCategory);
        } else {
            renderCategories();
        }
        return;
    }
    
    // Arama yapılıyorsa hem aktif dilde hem Türkçe başlık/açıklama/kategoride ara
    const filtered = exerciseLibrary.filter(x => {
        const transName = _t(x.name).toLowerCase();
        const transDesc = _t(x.description).toLowerCase();
        const transCat = _t(x.category).toLowerCase();
        const origName = (x.name || '').toLowerCase();
        const origDesc = (x.description || '').toLowerCase();
        const origCat = (x.category || '').toLowerCase();
        return (
            transName.includes(q) ||
            transDesc.includes(q) ||
            transCat.includes(q) ||
            origName.includes(q) ||
            origDesc.includes(q) ||
            origCat.includes(q)
        );
    }).slice(0, 50);
    
    renderExerciseList(filtered, false);
}

async function addPrescribed(exerciseId) {
    const _t = window.translateText || (s=>s);
    try {
        let url = "";
        if (currentExerciseContext === 'posture') {
            url = `/api/posture/${currentAnalysisId}/exercises`;
        } else if (currentExerciseContext === 'scoliosis') {
            url = `/api/scoliosis/${window.currentScoliosisId}/exercises`;
        }
        
        const res = await authFetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ exercise_id: exerciseId, sets: "3", reps: "10" })
        });
        if(res.ok) {
            if (currentExerciseContext === 'posture') {
                loadPrescribedExercises();
            } else if (currentExerciseContext === 'scoliosis') {
                if (typeof window.loadScoliosisAssignedExercises === 'function') window.loadScoliosisAssignedExercises();
            }
            if (typeof showToast === 'function') {
                showToast(_t("Egzersiz başarıyla eklendi."));
            }
            closeExerciseModal();
        }
    } catch(e) {
        console.error("Add error", e);
    }
}

// Dil Değişikliğinde Egzersiz Verilerini Yenileme Dinleyicisi
if (typeof window !== 'undefined') {
    window.addEventListener('cibody:languageChanged', function(e) {
        loadLibrary(true);
        if (typeof currentAnalysisId !== 'undefined' && currentAnalysisId) {
            loadPrescribedExercises();
        }
        if (typeof window.currentScoliosisId !== 'undefined' && window.currentScoliosisId && typeof window.loadScoliosisAssignedExercises === 'function') {
            window.loadScoliosisAssignedExercises();
        }
    });
}

// PDF & QR FUNCTIONS

// ─── Ortak Hasta Bilgisi ve Bilgi Kartı Yardımcıları ────────────────────────
window.getPatientDisplayData = function() {
    // Sipariş önizlemesi: seçili hasta yok, bilgiler siparişin hastasından gelir.
    // Önceki hastanın sessionStorage değerleri karışmasın diye diğer kaynaklara bakılmaz.
    const op = window._orderPreviewPatient;
    if (op) {
        const val = v => (v !== undefined && v !== null && v !== '' && v !== 0 && v !== '0') ? v : null;
        return {
            name: op.name || 'Hasta',
            age: val(op.age) || '-',
            height: val(op.height),
            weight: val(op.weight) || '-',
            shoeSize: val(op.shoe_size),
            gender: op.gender || '-'
        };
    }
    let full =(typeof window.currentPatientFullData !== 'undefined' && window.currentPatientFullData) ? window.currentPatientFullData : null;
    let pInfo = (typeof globalPatientInfo !== 'undefined' && globalPatientInfo) ? globalPatientInfo : null;
    let found = null;
    if (typeof allPatients !== 'undefined' && Array.isArray(allPatients) && typeof currentPatientId !== 'undefined' && currentPatientId) {
        found = allPatients.find(p => p.id == currentPatientId);
    }
    
    const pick = (k, sessK, fullK) => {
        // 1. Doğrudan API'den gelen tam hasta nesnesi
        if (full && full[fullK] !== undefined && full[fullK] !== null && full[fullK] !== '' && full[fullK] !== 0 && full[fullK] !== '0') return full[fullK];
        // 2. globalPatientInfo
        if (pInfo && pInfo[k] !== undefined && pInfo[k] !== null && pInfo[k] !== '' && pInfo[k] !== 0 && pInfo[k] !== '0') return pInfo[k];
        // 3. allPatients listesindeki nesne
        if (found && found[fullK] !== undefined && found[fullK] !== null && found[fullK] !== '' && found[fullK] !== 0 && found[fullK] !== '0') return found[fullK];
        // 4. SessionStorage
        try {
            const sv = sessionStorage.getItem(sessK);
            if (sv !== undefined && sv !== null && sv !== '' && sv !== 0 && sv !== '0' && sv !== 'null' && sv !== 'undefined') return sv;
        } catch(e) {}
        return null;
    };

    let pName = (full && full.name) ? full.name : ((pInfo && pInfo.name) ? pInfo.name : null);
    if (!pName) {
        try { pName = sessionStorage.getItem('cibody_active_patient_name'); } catch(e) {}
    }
    if (!pName && found) pName = found.name;
    if (!pName) {
        const el = document.getElementById('navPatientName');
        if (el && el.innerText && el.innerText.trim()) pName = el.innerText.trim();
    }
    if (!pName) pName = 'Hasta';

    const rawGender = (full && full.gender) || (pInfo && pInfo.gender) || (found && found.gender);
    let cleanGender = rawGender || null;
    if (!cleanGender) {
        try { cleanGender = sessionStorage.getItem('cibody_active_patient_gender'); } catch(e) {}
    }
    if (!cleanGender || cleanGender === 'null' || cleanGender === 'undefined') cleanGender = 'Erkek';

    return {
        name: pName,
        age: pick('age', 'cibody_active_patient_age', 'age') || '-',
        height: pick('height', 'cibody_active_patient_height', 'height'),
        weight: pick('weight', 'cibody_active_patient_weight', 'weight') || '-',
        shoeSize: pick('shoeSize', 'cibody_active_patient_shoe_size', 'shoe_size'),
        gender: cleanGender
    };
};

window.updatePatientInfoBanner = function(containerId, recordDate) {
    const banner = document.getElementById(containerId);
    if (!banner) return;

    // Eğer veriler henüz belleğe düşmediyse backend'den hızlıca çekip tazele
    if ((!window.currentPatientFullData || !window.currentPatientFullData.name) && currentPatientId) {
        authFetch(`/api/patients/${currentPatientId}`).then(r => r.ok ? r.json() : null).then(p => {
            if (p) {
                window.currentPatientFullData = p;
                window.updatePatientInfoBanner(containerId, recordDate);
            }
        }).catch(() => {});
    }
    
    const data = window.getPatientDisplayData();
    const _t = (window.translateText || (s => s));
    
    let dateStr = '';
    if (recordDate) {
        if (typeof formatAppDate === 'function') {
            dateStr = formatAppDate(recordDate, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        } else {
            try {
                dateStr = new Date(recordDate).toLocaleString('tr-TR');
            } catch(e) {
                dateStr = String(recordDate);
            }
        }
    }

    const heightDisplay = (data.height && data.height !== '-' && data.height !== '0' && data.height !== 0) ? `${data.height} cm` : '-';
    const weightDisplay = (data.weight && data.weight !== '-' && data.weight !== '0' && data.weight !== 0) ? `${data.weight} kg` : '-';
    const shoeDisplay = (data.shoeSize && data.shoeSize !== '-' && data.shoeSize !== '0' && data.shoeSize !== 0) ? data.shoeSize : '-';

    banner.innerHTML = `
        <div class="flex flex-col md:flex-row md:items-center justify-between gap-3 border-b border-indigo-100/70 pb-3 mb-3">
            <div class="flex items-center gap-3">
                <div class="w-10 h-10 rounded-xl bg-gradient-to-tr from-indigo-700 to-indigo-500 text-white flex items-center justify-center font-bold text-base shadow-sm">
                    <i class="fa-solid fa-user"></i>
                </div>
                <div>
                    <div class="text-[11px] font-bold text-indigo-600 uppercase tracking-wider">${_t('Hasta Analiz Profili')}</div>
                    <h3 class="text-base font-black text-slate-800 leading-tight">${escapeHtml(data.name)}</h3>
                </div>
            </div>
            ${dateStr ? `
            <div class="inline-flex items-center gap-2 bg-white/90 border border-slate-200 px-3 py-1.5 rounded-xl shadow-xs self-start md:self-auto">
                <i class="fa-regular fa-calendar-check text-indigo-600 text-xs"></i>
                <span class="text-xs font-bold text-slate-700">${dateStr}</span>
            </div>` : ''}
        </div>
        <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2.5">
            <div class="bg-white/90 border border-slate-200/80 rounded-xl p-2.5 text-center shadow-xs">
                <span class="text-[11px] font-bold text-slate-500 block uppercase mb-0.5">${_t('Yaş')}</span>
                <span class="text-sm font-black text-slate-800">${data.age}</span>
            </div>
            <div class="bg-white/90 border border-slate-200/80 rounded-xl p-2.5 text-center shadow-xs">
                <span class="text-[11px] font-bold text-slate-500 block uppercase mb-0.5">${_t('Boy')}</span>
                <span class="text-sm font-black text-slate-800">${heightDisplay}</span>
            </div>
            <div class="bg-white/90 border border-slate-200/80 rounded-xl p-2.5 text-center shadow-xs">
                <span class="text-[11px] font-bold text-slate-500 block uppercase mb-0.5">${_t('Kilo')}</span>
                <span class="text-sm font-black text-slate-800">${weightDisplay}</span>
            </div>
            <div class="bg-indigo-50/70 border border-indigo-200/80 rounded-xl p-2.5 text-center shadow-xs">
                <span class="text-[11px] font-bold text-indigo-700 block uppercase mb-0.5">${_t('Ayak No')}</span>
                <span class="text-sm font-black text-indigo-900">${shoeDisplay}</span>
            </div>
            <div class="bg-white/90 border border-slate-200/80 rounded-xl p-2.5 text-center shadow-xs col-span-2 sm:col-span-1">
                <span class="text-[11px] font-bold text-slate-500 block uppercase mb-0.5">${_t('Cinsiyet')}</span>
                <span class="text-sm font-black text-slate-800">${_t(data.gender)}</span>
            </div>
        </div>
    `;
    banner.classList.remove('hidden');
};

// ─── PDF Yardımcı: header/footer + blob indirme ───────────────────────────────
/**
 * Verilen html2pdf instance'ını çalıştırır, header/footer ekler ve
 * tarayıcı proxy'lerini atlayan blob indirme yöntemiyle kaydeder.
 */
function runPdf(instance, filename, reportSubtitle, opts = {}) {
    return new Promise((resolve, reject) => {
        instance.toPdf().get('pdf').then(function(pdfObj) {
            applyCibodyPdfHeaderFooter(pdfObj, reportSubtitle);
        }).output('blob').then(function(blob) {
            if (opts.qr) { qrDeliverPdf(blob, filename).then(resolve, reject); return; }
            try {
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.style.display = 'none';
                a.href = url;
                a.download = filename;
                document.body.appendChild(a);
                a.click();
                setTimeout(() => { URL.revokeObjectURL(url); a.remove(); resolve(); }, 100);
            } catch(e) {
                reject(e);
            }
        }).catch(reject);
    });
}

function applyCibodyPdfHeaderFooter(pdf, reportSubtitle = "Klinik Biyomekanik Analiz Raporu") {
    const totalPages = pdf.internal.getNumberOfPages();
    const pageWidth = pdf.internal.pageSize.width;
    const pageHeight = pdf.internal.pageSize.height;
    
    const lang = (window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr');
    
    // ASCII/Latin-safe labels for jsPDF helvetica
    const labelsByLang = {
        tr: { age: 'Yas', height: 'Boy', weight: 'Kilo', shoeSize: 'Ayak No', date: 'Tarih', specialist: 'Uzman', page: 'Sayfa', defaultUser: 'Uzman', defaultPatient: 'Hasta' },
        en: { age: 'Age', height: 'Height', weight: 'Weight', shoeSize: 'Shoe Size', date: 'Date', specialist: 'Specialist', page: 'Page', defaultUser: 'Specialist', defaultPatient: 'Patient' },
        ru: { age: 'Age', height: 'Height', weight: 'Weight', shoeSize: 'Shoe Size', date: 'Date', specialist: 'Specialist', page: 'Page', defaultUser: 'Specialist', defaultPatient: 'Patient' },
        ar: { age: 'Age', height: 'Height', weight: 'Weight', shoeSize: 'Shoe Size', date: 'Date', specialist: 'Specialist', page: 'Page', defaultUser: 'Specialist', defaultPatient: 'Patient' },
        de: { age: 'Alter', height: 'Grosse', weight: 'Gewicht', shoeSize: 'Schuhgr.', date: 'Datum', specialist: 'Spezialist', page: 'Seite', defaultUser: 'Spezialist', defaultPatient: 'Patient' },
        fr: { age: 'Age', height: 'Taille', weight: 'Poids', shoeSize: 'Pointure', date: 'Date', specialist: 'Specialiste', page: 'Page', defaultUser: 'Specialiste', defaultPatient: 'Patient' },
        es: { age: 'Edad', height: 'Altura', weight: 'Peso', shoeSize: 'Talla', date: 'Fecha', specialist: 'Especialista', page: 'Pag.', defaultUser: 'Especialista', defaultPatient: 'Paciente' },
        it: { age: 'Eta', height: 'Altezza', weight: 'Peso', shoeSize: 'Misura', date: 'Data', specialist: 'Specialista', page: 'Pag.', defaultUser: 'Specialista', defaultPatient: 'Paziente' },
        pt: { age: 'Idade', height: 'Altura', weight: 'Peso', shoeSize: 'Calcado', date: 'Data', specialist: 'Especialista', page: 'Pag.', defaultUser: 'Especialista', defaultPatient: 'Paciente' }
    };
    const lbl = labelsByLang[lang] || labelsByLang.tr;

    const pData = (typeof window.getPatientDisplayData === 'function') 
        ? window.getPatientDisplayData() 
        : {
            name: (typeof globalPatientInfo !== 'undefined' && globalPatientInfo && globalPatientInfo.name) ? globalPatientInfo.name : lbl.defaultPatient,
            age: (typeof globalPatientInfo !== 'undefined' && globalPatientInfo && globalPatientInfo.age) ? globalPatientInfo.age : '-',
            weight: (typeof globalPatientInfo !== 'undefined' && globalPatientInfo && globalPatientInfo.weight) ? globalPatientInfo.weight : '-',
            height: (typeof globalPatientInfo !== 'undefined' && globalPatientInfo && globalPatientInfo.height) ? globalPatientInfo.height : null,
            shoeSize: (typeof globalPatientInfo !== 'undefined' && globalPatientInfo && globalPatientInfo.shoeSize) ? globalPatientInfo.shoeSize : null
        };

    let pName = pData.name || lbl.defaultPatient;
    const trMap = {'ı':'i','ğ':'g','ş':'s','ç':'c','ö':'o','ü':'u','İ':'I','Ğ':'G','Ş':'S','Ç':'C','Ö':'O','Ü':'U'};
    if (pName) pName = pName.replace(/[ığşçöüİĞŞÇÖÜ]/g, m => trMap[m]);
    
    const patientAge = pData.age || '-';
    const patientWeight = pData.weight || '-';
    const patientHeight = pData.height;
    const patientShoeSize = pData.shoeSize;
    
    // Numeric formatted date (ASCII safe)
    const now = new Date();
    const dStr = String(now.getDate()).padStart(2, '0');
    const mStr = String(now.getMonth() + 1).padStart(2, '0');
    const yStr = now.getFullYear();
    const dateStr = (lang === 'en' || lang === 'ru' || lang === 'ar') ? `${yStr}-${mStr}-${dStr}` : `${dStr}.${mStr}.${yStr}`;
    
    let currentUserName = lbl.defaultUser;
    let currentUserEmail = "";
    let currentUserPhone = "";
    try {
        const storedUser = localStorage.getItem('cibody_user');
        if(storedUser) {
            const parsed = JSON.parse(storedUser);
            if(parsed.name && parsed.name.trim() && parsed.name.trim() !== "Uzman") {
                currentUserName = parsed.name.trim();
            }
            currentUserEmail = parsed.email || "";
            currentUserPhone = parsed.phone || "";
            if(currentUserName) currentUserName = currentUserName.replace(/[ığşçöüİĞŞÇÖÜ]/g, m => trMap[m]);
        }
    } catch(e) {}

    // Translate reportSubtitle if needed
    let cleanSubtitle = reportSubtitle;
    if (window.translateText && lang !== 'tr') {
        const transTarget = (lang === 'ru' || lang === 'ar') ? 'en' : lang;
        const translated = window.translateText(reportSubtitle, transTarget);
        if (translated) cleanSubtitle = translated;
    }
    if (cleanSubtitle) {
        cleanSubtitle = cleanSubtitle.replace(/[ığşçöüİĞŞÇÖÜ]/g, m => trMap[m]);
    }

    // Bilgi satırı: Yaş, Boy, Kilo, Ayak No, Tarih
    let metaParts = [];
    metaParts.push(`${lbl.age}: ${patientAge}`);
    if (patientHeight && patientHeight !== '-' && patientHeight !== '0' && patientHeight !== 0) {
        metaParts.push(`${lbl.height}: ${patientHeight} cm`);
    }
    metaParts.push(`${lbl.weight}: ${patientWeight} kg`);
    if (patientShoeSize && patientShoeSize !== '-' && patientShoeSize !== '0' && patientShoeSize !== 0) {
        metaParts.push(`${lbl.shoeSize}: ${patientShoeSize}`);
    }
    metaParts.push(`${lbl.date}: ${dateStr}`);
    const metaLine = metaParts.join('  |  ');

    for (let i = 1; i <= totalPages; i++) {
        pdf.setPage(i);
        
        // --- HEADER ---
        pdf.setFillColor(30, 27, 75); // indigo-950
        pdf.rect(0, 0, pageWidth, 0.55, 'F');
        
        pdf.setTextColor(255, 255, 255);
        pdf.setFontSize(14);
        pdf.setFont('helvetica', 'bold');
        pdf.text("CIBODY AI", 0.3, 0.25);
        
        pdf.setFontSize(9);
        pdf.setFont('helvetica', 'normal');
        pdf.setTextColor(199, 210, 254); // indigo-200
        pdf.text(cleanSubtitle, 0.3, 0.42);
        
        // Right Side Header (Patient)
        pdf.setTextColor(255, 255, 255);
        pdf.setFontSize(12);
        pdf.setFont('helvetica', 'bold');
        pdf.text(pName, pageWidth - 0.3, 0.25, { align: 'right' });
        
        pdf.setFontSize(8);
        pdf.setFont('helvetica', 'normal');
        pdf.setTextColor(199, 210, 254); // indigo-200
        pdf.text(metaLine, pageWidth - 0.3, 0.42, { align: 'right' });
        
        // --- FOOTER ---
        pdf.setFillColor(248, 250, 252); // slate-50
        pdf.rect(0, pageHeight - 0.4, pageWidth, 0.4, 'F');
        
        pdf.setDrawColor(203, 213, 225); // slate-300
        pdf.setLineWidth(0.01);
        pdf.line(0, pageHeight - 0.4, pageWidth, pageHeight - 0.4);
        
        pdf.setTextColor(100, 116, 139); // slate-500
        pdf.setFontSize(9);
        pdf.setFont('helvetica', 'bold');
        pdf.text(`${lbl.specialist}: ${currentUserName}` + (currentUserEmail ? ` | Mail: ${currentUserEmail}` : '') + (currentUserPhone ? ` | Tel: ${currentUserPhone}` : ''), 0.3, pageHeight - 0.18);
        
        pdf.setFont('helvetica', 'normal');
        pdf.text(`${lbl.page} ${i} / ${totalPages}`, pageWidth - 0.3, pageHeight - 0.18, { align: 'right' });
    }
}
window.applyCibodyPdfHeaderFooter = applyCibodyPdfHeaderFooter;

function downloadPdf() {
    const _trans = (window.translateText || (s => s));
    const lang = (window.getCurrentLanguage ? window.getCurrentLanguage() : "tr");
    const element = document.getElementById('postureTab') || document.getElementById('postureResultsSection');
    if (!element) return;
    
    // Handle clinical notes textarea → static div for PDF
    const notesEl = document.getElementById('clinicalNotesInput');
    let notesDiv = null;
    let notesText = '';
    if(notesEl) {
        notesText = notesEl.value.trim();
        notesEl.style.display = 'none'; 
        notesDiv = document.createElement('div');
        notesDiv.className = 'text-sm text-slate-700 whitespace-pre-wrap p-4 bg-slate-50 rounded-xl border border-slate-200 mt-2 avoid-break';
        notesDiv.innerText = notesText || _trans('Klinik not girilmemiş.');
        notesEl.parentNode.insertBefore(notesDiv, notesEl.nextSibling);
    }
    
    if (window.applyTranslations) {
        window.applyTranslations(element);
    }

    const buttonsToHide = element.querySelectorAll('button, [data-html2canvas-ignore]');
    const bStyles = [];
    buttonsToHide.forEach(el => { bStyles.push({ el, display: el.style.display }); el.style.display = 'none'; });

    const filenamePrefixes = {
        tr: "postur_analiz_raporu",
        en: "posture_analysis_report",
        de: "haltung_analyse_bericht",
        fr: "rapport_analyse_posture",
        es: "informe_analisis_postura",
        it: "referto_analisi_postura",
        pt: "relatorio_analise_postura",
        ru: "posture_analysis_report",
        ar: "posture_analysis_report"
    };
    const prefix = filenamePrefixes[lang] || "postur_analiz_raporu";
    const patientSuffix = (typeof currentPatientId !== 'undefined' && currentPatientId) ? currentPatientId : (lang === 'tr' ? 'hasta' : 'patient');
    const pdfFilename = `${prefix}_${patientSuffix}.pdf`;
    const reportSubtitle = _trans("Klinik Biyomekanik Postur Analizi Raporu");

    const opt = {
      margin:       [0.60, 0.3, 0.5, 0.3],
      filename:     pdfFilename,
      image:        { type: 'jpeg', quality: 1.0 },
      html2canvas:  { scale: 2, useCORS: true, scrollY: 0 },
      jsPDF:        { unit: 'in', format: 'a4', orientation: 'portrait' },
      pagebreak:    { mode: ['css', 'legacy'], avoid: ['.avoid-break', 'tr'] }
    };

    const instance = html2pdf().set(opt).from(element);
    runPdf(instance, pdfFilename, reportSubtitle).then(() => {
        bStyles.forEach(item => item.el.style.display = item.display);
        if(notesEl) { notesEl.style.display = ''; if(notesDiv) notesDiv.remove(); }
        showToast(_trans("Postür analizi PDF raporu indirildi."));
    }).catch(err => {
        bStyles.forEach(item => item.el.style.display = item.display);
        if(notesEl) { notesEl.style.display = ''; if(notesDiv) notesDiv.remove(); }
        console.error("Posture PDF error:", err);
    });
}
window.downloadPdf = downloadPdf;
window.downloadPosturePdf = downloadPdf;

function downloadSpinePdf() {
    const _trans = (window.translateText || (s => s));
    const lang = (window.getCurrentLanguage ? window.getCurrentLanguage() : "tr");
    const section = document.getElementById('spineResultsSection');
    if (!section || section.classList.contains('hidden')) {
        showToast(_trans("Lütfen önce bir omurga analizi yapın veya geçmişten bir analiz seçin."));
        return;
    }

    if (window.applyTranslations) {
        window.applyTranslations(section);
    }

    const filenamePrefixes = {
        tr: "klinik_omurga_raporu",
        en: "clinical_spine_report",
        de: "klinischer_wirbelsaeulenbericht",
        fr: "rapport_rachis_clinique",
        es: "informe_columna_clinica",
        it: "referto_colonna_clinica",
        pt: "relatorio_coluna_clinica",
        ru: "clinical_spine_report",
        ar: "clinical_spine_report"
    };
    const prefix = filenamePrefixes[lang] || "klinik_omurga_raporu";
    const patientSuffix = (typeof currentPatientId !== 'undefined' && currentPatientId) ? currentPatientId : (lang === 'tr' ? 'hasta' : 'patient');
    const pdfFilename = `${prefix}_${patientSuffix}.pdf`;
    const reportSubtitle = _trans("Klinik Omurga & Skolyoz Analiz Raporu");

    const buttonsToHide = section.querySelectorAll('button, [data-html2canvas-ignore]');
    const bStyles = [];
    buttonsToHide.forEach(el => { bStyles.push({ el, display: el.style.display }); el.style.display = 'none'; });

    const opt = {
      margin:       [0.65, 0.3, 0.5, 0.3],
      filename:     pdfFilename,
      image:        { type: 'jpeg', quality: 0.98 },
      html2canvas:  { scale: 2, useCORS: true, scrollY: 0 },
      jsPDF:        { unit: 'in', format: 'a4', orientation: 'portrait' },
      pagebreak:    { mode: ['css', 'legacy'], avoid: ['.avoid-break', 'tr', '.grid'] }
    };

    const instance = html2pdf().set(opt).from(section);
    runPdf(instance, pdfFilename, reportSubtitle).then(() => {
        bStyles.forEach(item => item.el.style.display = item.display);
        showToast(_trans("Omurga analizi PDF raporu indirildi."));
    }).catch(err => {
        bStyles.forEach(item => item.el.style.display = item.display);
        console.error("Spine PDF error:", err);
    });
}
window.downloadSpinePdf = downloadSpinePdf;

function downloadScoliometerPdf() {
    const _trans = (window.translateText || (s => s));
    if (!currentPatientId) {
        showToast(_trans("Lütfen bir hasta seçin."));
        return;
    }

    const reportEl = document.getElementById("scoliometerReportSection");
    if (!reportEl) return;

    const tbody = document.getElementById("scoliometerHistoryList");
    const rows = tbody ? tbody.querySelectorAll("tr") : [];
    const hasData = rows.length > 0 && !tbody.innerText.includes("Henüz ölçüm bulunmuyor") && !tbody.innerText.includes("No records yet") && !tbody.innerText.includes("No scoliometer");

    let latestThoracic = "—";
    let latestLumbar = "—";
    if (hasData && rows[0]) {
        const cells = rows[0].querySelectorAll("td");
        if (cells.length >= 3) {
            latestThoracic = cells[1].innerText.trim();
            latestLumbar = cells[2].innerText.trim();
        }
    }

    const pdfThoracic = document.getElementById("scoliometerPdfThoracic");
    if (pdfThoracic) pdfThoracic.innerText = latestThoracic;
    const pdfLumbar = document.getElementById("scoliometerPdfLumbar");
    if (pdfLumbar) pdfLumbar.innerText = latestLumbar;

    const pdfHistoryBody = document.getElementById("scoliometerPdfHistoryBody");
    if (pdfHistoryBody) {
        if (hasData) {
            pdfHistoryBody.innerHTML = Array.from(rows).map(r => {
                const tds = r.querySelectorAll("td");
                if (tds.length < 3) return "";
                const tVal = parseFloat(tds[1].innerText) || 0;
                const lVal = parseFloat(tds[2].innerText) || 0;
                const maxVal = Math.max(tVal, lVal);
                const status = maxVal >= 7 
                    ? `<span class="text-rose-600 font-bold" data-i18n="İleri İnceleme">${_trans("İleri İnceleme")}</span>` 
                    : (maxVal >= 5 
                        ? `<span class="text-amber-600 font-bold" data-i18n="Takip & Egzersiz">${_trans("Takip & Egzersiz")}</span>` 
                        : `<span class="text-emerald-600 font-bold" data-i18n="Normal">${_trans("Normal")}</span>`);
                return `
                    <tr>
                        <td class="px-3 py-2 font-medium text-slate-700">${tds[0].innerText}</td>
                        <td class="px-3 py-2 text-center font-bold text-slate-800">${tds[1].innerHTML}</td>
                        <td class="px-3 py-2 text-center font-bold text-slate-800">${tds[2].innerHTML}</td>
                        <td class="px-3 py-2 text-center">${status}</td>
                    </tr>
                `;
            }).join("");
        } else {
            pdfHistoryBody.innerHTML = `<tr><td colspan="4" class="text-center py-6 text-slate-400" data-i18n="Henüz kaydedilmiş skolyometre ölçümü bulunmuyor.">${_trans("Henüz kaydedilmiş skolyometre ölçümü bulunmuyor.")}</td></tr>`;
        }
    }

    const lang = (window.getCurrentLanguage ? window.getCurrentLanguage() : "tr");
    const filenamePrefixes = {
        tr: "skolyometre_raporu",
        en: "scoliometer_atr_report",
        de: "skoliometer_atr_bericht",
        fr: "rapport_scoliometre_atr",
        es: "informe_escoliometro_atr",
        it: "referto_scoliometro_atr",
        pt: "relatorio_escoliometro_atr",
        ru: "scoliometer_atr_report",
        ar: "scoliometer_atr_report"
    };
    const prefix = filenamePrefixes[lang] || "skolyometre_raporu";
    const pdfFilename = `${prefix}_${currentPatientId || "hasta"}.pdf`;
    const transSubtitle = _trans("Dijital Skolyometre (ATR) Analiz Raporu");

    // Unhide and enable pdf mode
    reportEl.classList.remove("hidden");
    reportEl.classList.add("scoliometer-pdf-mode");
    if (lang === 'ar') {
        reportEl.setAttribute('dir', 'rtl');
    }

    if (window.applyTranslations) {
        window.applyTranslations(reportEl);
    }

    const opt = {
      margin:       [0.45, 0.35, 0.4, 0.35],
      filename:     pdfFilename,
      image:        { type: "jpeg", quality: 0.98 },
      html2canvas:  { scale: 2, useCORS: true, scrollY: 0, scrollX: 0, logging: false },
      jsPDF:        { unit: "in", format: "a4", orientation: "portrait" },
      pagebreak:    { mode: ["css", "legacy"], avoid: [".avoid-break"] }
    };

    const cleanup = () => {
        reportEl.classList.remove("scoliometer-pdf-mode");
        reportEl.classList.add("hidden");
        if (lang === 'ar') reportEl.removeAttribute('dir');
    };

    const instance = html2pdf().set(opt).from(reportEl);
    if(typeof runPdf === "function") {
        runPdf(instance, pdfFilename, transSubtitle).then(() => {
            cleanup();
            showToast(_trans("Skolyometre PDF raporu indirildi."));
        }).catch(err => {
            cleanup();
            console.error("Scoliometer PDF error:", err);
            showToast(_trans("PDF indirilirken hata oluştu."));
        });
    } else {
        instance.toPdf().get("pdf").then(function(pdf) {
            if (typeof applyCibodyPdfHeaderFooter === "function") {
                applyCibodyPdfHeaderFooter(pdf, transSubtitle);
            }
        }).save().then(() => {
            cleanup();
            showToast(_trans("Skolyometre PDF raporu indirildi."));
        }).catch(err => {
            cleanup();
            console.error("Scoliometer PDF error:", err);
            showToast(_trans("PDF indirilirken hata oluştu."));
        });
    }
}

async function downloadSimulationPdf() {
    const _trans = (window.translateText || (s => s));
    if (!currentPatientId) {
        showToast(_trans("Lütfen bir hasta seçin."));
        return;
    }

    const reportEl = document.getElementById('simulationReportSection');
    if (!reportEl) return;

    // Capture Three.js WebGL canvas snapshot
    let simImgData = null;
    const simCanvas = document.getElementById('simCanvas');
    if (simCanvas) {
        try {
            if (typeof simRenderer !== 'undefined' && simRenderer && typeof simScene !== 'undefined' && typeof simCamera !== 'undefined') {
                const curW = simCanvas.clientWidth || simCanvas.width || 640;
                const curH = simCanvas.clientHeight || simCanvas.height || 480;
                const targetW = curW > 100 ? curW : 640;
                const targetH = curH > 100 ? curH : 480;
                
                simRenderer.setSize(targetW, targetH, false);
                simCamera.aspect = targetW / targetH;
                simCamera.updateProjectionMatrix();
                simRenderer.render(simScene, simCamera);
            }
            simImgData = simCanvas.toDataURL('image/png');
        } catch(e) {
            console.warn("Sim canvas snapshot error:", e);
        }
    }

    const cobb = document.getElementById('sim_cobb') ? document.getElementById('sim_cobb').value : '0';
    const rot = document.getElementById('sim_rot') ? document.getElementById('sim_rot').value : '0';
    const torsion = document.getElementById('sim_torsion') ? document.getElementById('sim_torsion').value : '0';
    const shift = document.getElementById('sim_shift') ? document.getElementById('sim_shift').value : '0';
    
    const startSel = document.getElementById('sim_start');
    const endSel = document.getElementById('sim_end');
    const startVertebra = startSel && startSel.selectedIndex >= 0 ? startSel.options[startSel.selectedIndex].text : 'C6';
    const endVertebra = endSel && endSel.selectedIndex >= 0 ? endSel.options[endSel.selectedIndex].text : 'T9';
    
    const methodSel = document.getElementById('sim_method');
    const method = methodSel ? methodSel.value : 'Nash-Moe Sınıflandırması';

    // Populate data
    const imgEl = document.getElementById('simPdfImg');
    const fallbackEl = document.getElementById('simPdfImgFallback');
    if (simImgData && simImgData.length > 100) {
        if (imgEl) {
            imgEl.src = simImgData;
            imgEl.classList.remove('hidden');
        }
        if (fallbackEl) fallbackEl.classList.add('hidden');
    } else {
        if (imgEl) imgEl.classList.add('hidden');
        if (fallbackEl) fallbackEl.classList.remove('hidden');
    }

    const segEl = document.getElementById('simPdfSegmentText');
    if (segEl) segEl.innerText = `${startVertebra} - ${endVertebra}`;
    const cobbEl = document.getElementById('simPdfCobb');
    if (cobbEl) cobbEl.innerText = `${cobb}°`;
    const rotEl = document.getElementById('simPdfRot');
    if (rotEl) rotEl.innerText = `${rot}°`;
    const torsionEl = document.getElementById('simPdfTorsion');
    if (torsionEl) torsionEl.innerText = `${torsion}°`;
    const shiftEl = document.getElementById('simPdfShift');
    if (shiftEl) shiftEl.innerText = `${shift} mm`;
    const curveSegEl = document.getElementById('simPdfCurveSegment');
    if (curveSegEl) curveSegEl.innerText = `${startVertebra} - ${endVertebra}`;
    const methodEl = document.getElementById('simPdfMethod');
    if (methodEl) methodEl.innerText = method;

    // History table
    const simTbody = document.getElementById('simHistoryList');
    const simRows = simTbody ? simTbody.querySelectorAll('tr') : [];
    const hasHistory = simRows.length > 0 && !simTbody.innerText.includes('Henüz kayıt bulunmuyor') && !simTbody.innerText.includes('No records yet');
    const historyCard = document.getElementById('simPdfHistoryCard');
    const pdfHistoryBody = document.getElementById('simPdfHistoryBody');

    if (hasHistory && pdfHistoryBody) {
        if (historyCard) historyCard.classList.remove('hidden');
        pdfHistoryBody.innerHTML = Array.from(simRows).slice(0, 5).map(r => {
            const cells = r.querySelectorAll('td');
            if (cells.length < 7) return '';
            return `
                <tr>
                    <td class="px-3 py-1.5 font-medium text-slate-700">${cells[0].innerText}</td>
                    <td class="px-3 py-1.5 font-bold text-indigo-700">${cells[1].innerText}</td>
                    <td class="px-3 py-1.5 text-center font-bold">${cells[2].innerText}</td>
                    <td class="px-3 py-1.5 text-center">${cells[3].innerText}</td>
                    <td class="px-3 py-1.5 text-center">${cells[4].innerText}</td>
                    <td class="px-3 py-1.5 text-center">${cells[5].innerText}</td>
                    <td class="px-3 py-1.5 text-slate-500">${cells[6].innerText}</td>
                </tr>
            `;
        }).join('');
    } else if (historyCard) {
        historyCard.classList.add('hidden');
    }

    const lang = (window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr');
    const filenamePrefixes = {
        tr: '3d_omurga_simulasyon_raporu',
        en: '3d_spine_simulation_report',
        de: '3d_wirbelsaeulen_simulationsbericht',
        fr: 'rapport_simulation_rachis_3d',
        es: 'informe_simulacion_columna_3d',
        it: 'referto_simulazione_colonna_3d',
        pt: 'relatorio_simulacao_coluna_3d',
        ru: '3d_spine_simulation_report',
        ar: '3d_spine_simulation_report'
    };
    const prefix = filenamePrefixes[lang] || '3d_omurga_simulasyon_raporu';
    const pdfFilename = `${prefix}_${currentPatientId || 'hasta'}.pdf`;
    const transSubtitle = _trans("3D Omurga Simülasyon Raporu");

    // Unhide and set mode
    reportEl.classList.remove('hidden');
    reportEl.classList.add('simulation-pdf-mode');

    if (window.applyTranslations) {
        window.applyTranslations(reportEl);
    }

    if (imgEl && simImgData && simImgData.length > 100) {
        await new Promise((resolve) => {
            if (imgEl.complete && imgEl.naturalWidth > 0) {
                resolve();
            } else {
                imgEl.onload = resolve;
                imgEl.onerror = resolve;
                setTimeout(resolve, 400);
            }
        });
    }
    await new Promise(r => setTimeout(r, 200));

    const opt = {
      margin:       [0.45, 0.35, 0.4, 0.35],
      filename:     pdfFilename,
      image:        { type: 'jpeg', quality: 0.98 },
      html2canvas:  { scale: 2, useCORS: true, scrollY: 0, scrollX: 0, logging: false },
      jsPDF:        { unit: 'in', format: 'a4', orientation: 'portrait' },
      pagebreak:    { mode: ['css', 'legacy'], avoid: ['.avoid-break'] }
    };

    const cleanup = () => {
        reportEl.classList.remove('simulation-pdf-mode');
        reportEl.classList.add('hidden');
    };

    const instance = html2pdf().set(opt).from(reportEl);
    if(typeof runPdf === 'function') {
        runPdf(instance, pdfFilename, transSubtitle).then(() => {
            cleanup();
            showToast(_trans("3D simülasyon PDF raporu indirildi."));
        }).catch(err => {
            cleanup();
            console.error("Simulation PDF error:", err);
            showToast("PDF indirilirken hata oluştu.");
        });
    } else {
        instance.toPdf().get('pdf').then(function(pdf) {
            if (typeof applyCibodyPdfHeaderFooter === 'function') {
                applyCibodyPdfHeaderFooter(pdf, transSubtitle);
            }
        }).save().then(() => {
            cleanup();
            showToast(_trans("3D simülasyon PDF raporu indirildi."));
        }).catch(err => {
            cleanup();
            console.error("Simulation PDF error:", err);
            showToast("PDF indirilirken hata oluştu.");
        });
    }
}

async function showPatientQr() {
    if(!currentAnalysisId) return;
    
    showToast("Karekod hazırlanıyor, lütfen bekleyin...");
    
    const element = document.getElementById('postureTab');
    const notesEl = document.getElementById('clinicalNotesInput');
    let notesText = '';
    let oldNotesDisplay = '';
    let notesDiv = null;
    if(notesEl) {
        notesText = notesEl.value.trim();
        oldNotesDisplay = notesEl.style.display;
        notesEl.style.display = 'none'; 
        notesDiv = document.createElement('div');
        notesDiv.className = 'text-sm text-slate-700 whitespace-pre-wrap p-4 bg-slate-50 rounded-xl border border-slate-200 mt-2 avoid-break';
        notesDiv.innerText = notesText || 'Klinik not girilmemiş.';
        notesEl.parentNode.insertBefore(notesDiv, notesEl.nextSibling);
    }
    
    const buttonsToHide = element.querySelectorAll('button, [data-html2canvas-ignore]');
    const bStyles = [];
    buttonsToHide.forEach(el => {
        bStyles.push({ el, display: el.style.display });
        el.style.display = 'none';
    });

    const opt = {
      margin:       [0.60, 0.3, 0.5, 0.3],
      filename:     `postur.pdf`,
      image:        { type: 'jpeg', quality: 1.0 },
      html2canvas:  { scale: 2, useCORS: true, scrollY: 0 },
      jsPDF:        { unit: 'in', format: 'a4', orientation: 'portrait' },
      pagebreak:    { mode: ['css', 'legacy'], avoid: ['.avoid-break', 'tr'] }
    };

    html2pdf().set(opt).from(element).toPdf().get('pdf').then(async function(pdf) {
        try {
            applyCibodyPdfHeaderFooter(pdf, "Klinik Biyomekanik Postür Analizi Raporu");
            const pdfBlob = pdf.output('blob'); // sync call to jsPDF
            
            // Restore DOM
            bStyles.forEach(item => item.el.style.display = item.display);
            if(notesEl) {
                notesEl.style.display = oldNotesDisplay;
                if(notesDiv) notesDiv.remove();
            }
            
            // PDF sunucuda saklanmaz: şifrelenip tek kullanımlık karekodla hastanın telefonuna teslim edilir
            await qrDeliverPdf(pdfBlob, "postur_raporu.pdf");
        } catch (err) {
            console.error(err);
            showToast("Karekod işlemi sırasında hata oluştu.");
        }
    });
}


function downloadFootPdf(opts = {}) {
    const element = document.getElementById('footResultsSection');
    if(!element) return;
    
    // PDF için: uzun text bloklarında avoid-break kullanmıyoruz (boşluk yapmaması için)
    const footLis = []; // Disabled explicitly
    
    const opt = {
      margin:       [0.75, 0.3, 0.5, 0.3],
      filename:     `ayak_raporu_${currentPatientId}.pdf`,
      image:        { type: 'jpeg', quality: 1.0 },
      html2canvas:  { scale: 2, useCORS: true, scrollY: 0 },
      jsPDF:        { unit: 'in', format: 'a4', orientation: 'portrait' },
      pagebreak:    { mode: ['css', 'legacy'], avoid: ['.avoid-break', 'tr'] }
    };

    const instance = html2pdf().set(opt).from(element);
    runPdf(instance, `ayak_raporu_${currentPatientId}.pdf`, "Klinik Ayak Basinc & Biyomekanik Raporu", opts).then(() => {
        if (!opts.qr) showToast("Statik Ayak PDF raporu indirildi.");
    }).catch(err => { console.error(err); showToast("PDF / karekod oluşturulamadı."); });
}

function showFootQr() {
    if (!window.currentFootAnalysisId) {
         showToast("QR oluşturulacak bir ayak analizi bulunamadı.");
         return;
    }
    showToast("Karekod hazırlanıyor…");
    downloadFootPdf({ qr: true });   // PDF tarayıcıda üretilir, şifrelenip tek kullanımlık karekodla teslim edilir
}


function openProfileModal() {
    const user = getUser();
    if(user) {
        document.getElementById('profileName').value = user.name || '';
        document.getElementById('profileEmail').value = user.email || '';
        document.getElementById('profilePhone').value = user.phone || '';
        document.getElementById('profileAddress').value = user.address || '';
    }
    document.getElementById('profilePassword').value = '';
    document.getElementById('profileSaveMsg').classList.add('hidden');
    document.getElementById('profileModal').classList.remove('hidden');
}

async function saveProfile(e) {
    e.preventDefault();
    const name = document.getElementById('profileName').value.trim();
    const email = document.getElementById('profileEmail').value.trim();
    const phone = document.getElementById('profilePhone').value.trim();
    const address = document.getElementById('profileAddress').value.trim();
    const password = document.getElementById('profilePassword').value;
    
    const body = { name, email, phone, address };
    if(password) body.password = password;
    
    try {
        const res = await authFetch('/api/me', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        if(!res.ok) {
            const d = await res.json();
            throw new Error(d.detail || 'Güncelleme başarısız');
        }
        const updated = await res.json();
        // Update stored user
        const user = getUser();
        if(user) {
            user.name = updated.name || name;
            user.email = updated.email || email;
            user.phone = phone;
            user.address = address;
            localStorage.setItem('cibody_user', JSON.stringify(user));
        }
        const navUserName = document.getElementById('navUserName');
        if(navUserName) navUserName.textContent = name;
        const msgEl = document.getElementById('profileSaveMsg');
        msgEl.textContent = 'Bilgileriniz başarıyla güncellendi!';
        msgEl.classList.remove('hidden');
        setTimeout(() => document.getElementById('profileModal').classList.add('hidden'), 1500);
    } catch(err) {
        showToast(err.message);
    }
}

// ═══════════════════════════════════════════════════
//  KAMERA TARAMA MOD FOTOS
// ═══════════════════════════════════════════════════

let _scannerCurrentView = null;    // 'front' | 'right' | 'back' | 'left'
let _webcamStream       = null;
let _scannerRotation    = 0;

const VIEW_LABELS = { front: 'Ön', right: 'Sağ Yan', back: 'Arka', left: 'Sol Yan' };
const ROTATION_PREF_KEY = 'cibody_cam_rotation';
const CAMERA_PREF_KEY   = 'cibody_cam_id';

async function openScanner(view) {
    _scannerCurrentView = view;
    document.getElementById('scannerModal').classList.remove('hidden');
    document.getElementById('scannerViewName').textContent = VIEW_LABELS[view] || view;

    // Restore saved rotation preference
    const savedRot = localStorage.getItem(ROTATION_PREF_KEY) || '90';
    document.getElementById('cameraRotation').value = savedRot;
    _scannerRotation = parseInt(savedRot);

    // Show reference guide for front/back
    if(typeof showRefGuide === 'function') showRefGuide(view);

    await populateCameraList();
    await startCamera();
}

async function populateCameraList() {
    const sel = document.getElementById('cameraSelect');
    sel.innerHTML = '';
    try {
        // Request permission first so labels appear
        const tmp = await navigator.mediaDevices.getUserMedia({ video: true });
        tmp.getTracks().forEach(t => t.stop());

        const devices = await navigator.mediaDevices.enumerateDevices();
        const videoDevices = devices.filter(d => d.kind === 'videoinput');
        const savedId = localStorage.getItem(CAMERA_PREF_KEY);

        videoDevices.forEach((d, i) => {
            const opt = document.createElement('option');
            opt.value = d.deviceId;
            opt.text  = d.label || `Kamera ${i + 1}`;
            if (d.deviceId === savedId) opt.selected = true;
            sel.appendChild(opt);
        });
    } catch(e) {
        const opt = document.createElement('option');
        opt.text = 'Kameraya erişilemiyor';
        sel.appendChild(opt);
    }
}

async function startCamera() {
    if (_webcamStream) {
        _webcamStream.getTracks().forEach(t => t.stop());
        _webcamStream = null;
    }
    const loading = document.getElementById('scannerLoading');
    loading.classList.remove('hidden');

    const deviceId = document.getElementById('cameraSelect').value;
    const constraints = {
        video: deviceId
            ? { deviceId: { exact: deviceId }, width: { ideal: 1920 }, height: { ideal: 1080 } }
            : { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }
    };

    try {
        _webcamStream = await navigator.mediaDevices.getUserMedia(constraints);
        localStorage.setItem(CAMERA_PREF_KEY, document.getElementById('cameraSelect').value);
        const video = document.getElementById('webcamVideo');
        video.srcObject = _webcamStream;
        video.onloadedmetadata = () => {
            loading.classList.add('hidden');
            applyCameraRotation();
            // Kamera hazır → otomatik geri sayımı başlat
            const statusEl = document.getElementById('scanStatusText');
            if(statusEl) statusEl.classList.add('hidden');
            startScanCountdown();
        };
    } catch(e) {
        loading.innerHTML = '<i class="fa-solid fa-triangle-exclamation text-red-400 text-2xl"></i><span class="text-sm text-red-300 mt-2">Kamera açılamadı: ' + e.message + '</span>';
    }
}

function applyCameraRotation() {
    _scannerRotation = parseInt(document.getElementById('cameraRotation').value);
    localStorage.setItem(ROTATION_PREF_KEY, String(_scannerRotation));

    const video = document.getElementById('webcamVideo');
    video.className = "absolute top-1/2 left-1/2 object-contain transition-transform duration-300";

    const container = video.parentElement;

    if (_scannerRotation === 90 || _scannerRotation === 270) {
        // Tam ebatları konteynerin tersine göre ayarlayalım
        // Böylece 90 derece dönünce kutuya tam oturur, devasa zoom (150vw) yapmaz.
        video.style.width = container.clientHeight + 'px';
        video.style.height = container.clientWidth + 'px';
        video.style.transform = `translate(-50%, -50%) rotate(${_scannerRotation}deg)`;
    } else {
        video.style.width = '100%';
        video.style.height = '100%';
        video.style.transform = `translate(-50%, -50%) rotate(${_scannerRotation}deg)`;
    }
}

// Pencere boyutu değiştiğinde rotasyonu tekrar uygula ki piksel hesapları güncellensin
window.addEventListener('resize', () => {
    if(!document.getElementById('scannerModal').classList.contains('hidden')) {
        applyCameraRotation();
    }
});


function capturePhoto() {
    const video  = document.getElementById('webcamVideo');
    const canvas = document.getElementById('webcamCanvas');

    const vw = video.videoWidth;
    const vh = video.videoHeight;

    // Apply rotation on canvas
    const rotated = (_scannerRotation === 90 || _scannerRotation === 270);
    canvas.width  = rotated ? vh : vw;
    canvas.height = rotated ? vw : vh;

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate((_scannerRotation * Math.PI) / 180);
    ctx.drawImage(video, -vw / 2, -vh / 2, vw, vh);
    ctx.restore();

    canvas.toBlob(blob => {
        const view  = _scannerCurrentView;
        const inputMap = { front: 'img_front', right: 'img_right', back: 'img_back', left: 'img_left' };
        const prevMap  = { front: 'preview_front', right: 'preview_right', back: 'preview_back', left: 'preview_left' };
        const phMap    = { front: 'placeholder_front', right: 'placeholder_right', back: 'placeholder_back', left: 'placeholder_left' };

        const file   = new File([blob], `${view}_scan.jpg`, { type: 'image/jpeg' });
        const input  = document.getElementById(inputMap[view]);
        const preview = document.getElementById(prevMap[view]);
        const ph      = document.getElementById(phMap[view]);

        // Assign file to input via DataTransfer
        const dt = new DataTransfer();
        dt.items.add(file);
        input.files = dt.files;

        // Show preview
        const url = URL.createObjectURL(blob);
        preview.src = url;
        preview.classList.remove('hidden');
        if(ph) ph.classList.add('hidden');

        // Store in globalPostureState
        const stateKey = view === 'front' ? 'front' : view === 'right' ? 'right' : view === 'back' ? 'back' : 'left';
        globalPostureState[stateKey] = file;

        closeScanner();
        showToast('✅ ' + VIEW_LABELS[view] + ' taraması kaydedildi!');
    }, 'image/jpeg', 0.95);
}

function closeScanner() {
    if (_webcamStream) {
        _webcamStream.getTracks().forEach(t => t.stop());
        _webcamStream = null;
    }
    document.getElementById('webcamVideo').srcObject = null;
    document.getElementById('scannerLoading').classList.remove('hidden');
    document.getElementById('scannerLoading').innerHTML = '<i class="fa-solid fa-spinner fa-spin text-3xl"></i><span class="text-sm">Kamera başlatılıyor...</span>';
    document.getElementById('scannerModal').classList.add('hidden');
    _scannerCurrentView = null;
}

// ═══════════════════════════════════════════════════
//  KAMERA TARAMA — GERİ SAYIM + SES
// ═══════════════════════════════════════════════════

function speakTR(text) {
    if (!('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel(); // önceki varsa iptal et
    const utt = new SpeechSynthesisUtterance(text);
    utt.lang = 'tr-TR';
    utt.rate = 0.95;
    utt.pitch = 1.05;
    // Türkçe ses varsa kullan, yoksa varsayılan
    const voices = window.speechSynthesis.getVoices();
    const trVoice = voices.find(v => v.lang.startsWith('tr'));
    if (trVoice) utt.voice = trVoice;
    window.speechSynthesis.speak(utt);
}

function startScanCountdown() {
    const overlay = document.getElementById('countdownOverlay');
    const numEl   = document.getElementById('countdownNum');
    
    if (!overlay || !numEl) { capturePhoto(); return; }

    // Sesi hemen çal
    speakTR('Tarama başlandı. Lütfen hareketsiz durun.');

    overlay.classList.remove('hidden');

    let count = 5;
    numEl.textContent = count;
    numEl.style.transform = 'scale(1)';

    const interval = setInterval(() => {
        count--;
        if (count > 0) {
            numEl.textContent = count;
            numEl.style.transform = 'scale(1.3)';
            setTimeout(() => { numEl.style.transform = 'scale(1)'; }, 200);
        } else {
            clearInterval(interval);
            numEl.style.fontSize = '2rem';
            numEl.textContent = 'Tarama\nTamamlandı';
            numEl.style.whiteSpace = 'pre';
            numEl.style.lineHeight = '1.3';
            setTimeout(() => {
                overlay.classList.add('hidden');
                numEl.style.fontSize = '8rem';
                numEl.style.whiteSpace = 'normal';
                capturePhoto();
            }, 700);
        }
    }, 1000);
}

// ═══════════════════════════════════════════════════
//  REFERANS GÖRSELLER — Ön ve Arka Pozisyon SVG
// ═══════════════════════════════════════════════════

const POSTURE_REF_SVG = {
  right: `    <svg viewBox="0 -30 220 380" xmlns="http://www.w3.org/2000/svg" style="max-height:250px;width:auto">
      <circle cx="110" cy="46" r="22" fill="none" stroke="#0ea5e9" stroke-width="3"/>
      <line x1="131" y1="44" x2="139" y2="50" stroke="#0ea5e9" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="68" x2="110" y2="290" stroke="#0ea5e9" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="92" x2="122" y2="140" stroke="#38bdf8" stroke-width="3" stroke-linecap="round"/>
      <line x1="122" y1="140" x2="127" y2="184" stroke="#38bdf8" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="290" x2="136" y2="290" stroke="#0ea5e9" stroke-width="3" stroke-linecap="round"/>
    </svg>`,
  left: `    <svg viewBox="0 -30 220 380" xmlns="http://www.w3.org/2000/svg" style="max-height:250px;width:auto">
      <circle cx="110" cy="46" r="22" fill="none" stroke="#a855f7" stroke-width="3"/>
      <line x1="89" y1="44" x2="81" y2="50" stroke="#a855f7" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="68" x2="110" y2="290" stroke="#a855f7" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="92" x2="98" y2="140" stroke="#c084fc" stroke-width="3" stroke-linecap="round"/>
      <line x1="98" y1="140" x2="93" y2="184" stroke="#c084fc" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="290" x2="84" y2="290" stroke="#a855f7" stroke-width="3" stroke-linecap="round"/>
    </svg>`,
  front: `
    <svg viewBox="0 -30 220 380" xmlns="http://www.w3.org/2000/svg" style="max-height:250px;width:auto">
      
      <circle cx="110" cy="46" r="22" fill="none" stroke="#6366f1" stroke-width="3"/>
      <line x1="110" y1="68" x2="110" y2="180" stroke="#6366f1" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="90" x2="50" y2="140" stroke="#6366f1" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="90" x2="170" y2="140" stroke="#6366f1" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="180" x2="70" y2="290" stroke="#6366f1" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="180" x2="150" y2="290" stroke="#6366f1" stroke-width="3" stroke-linecap="round"/>
      
      
    </svg>`,
  back: `
    <svg viewBox="0 -30 220 380" xmlns="http://www.w3.org/2000/svg" style="max-height:250px;width:auto">
      
      <circle cx="110" cy="46" r="22" fill="none" stroke="#f59e0b" stroke-width="3"/>
      <line x1="110" y1="68" x2="110" y2="180" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="90" x2="50" y2="140" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="90" x2="170" y2="140" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="180" x2="70" y2="290" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/>
      <line x1="110" y1="180" x2="150" y2="290" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/>
      
      
    </svg>`
};

// Override openScanner to show reference panel for front/back
const _originalOpenScanner = openScanner;
// We'll patch by modifying the startCamera flow instead — update showRefGuide call
function showRefGuide(view) {
    const panel = document.getElementById('refGuidePanel');
    const svgEl = document.getElementById('refGuideSvg');
    const label = document.getElementById('refGuideLabel');
    const camPanel = document.getElementById('cameraFeedPanel');
    const title = panel.querySelector('p');

    if (POSTURE_REF_SVG[view]) {
        svgEl.innerHTML = POSTURE_REF_SVG[view];
        if (view === 'front') { label.innerHTML = 'Kollar ve bacaklar hafif açık<br>Kameraya bakın'; title.innerHTML = '<i class="fa-solid fa-circle-check text-emerald-400"></i> ÖN CEPHE'; }
        else if (view === 'back') { label.innerHTML = 'Kollar ve bacaklar hafif açık<br>Kameraya sırtınızı dönün'; title.innerHTML = '<i class="fa-solid fa-circle-check text-emerald-400"></i> ARKA CEPHE'; }
        else if (view === 'right') { label.innerHTML = 'Kollar yanda, serbest sarkık<br>Sağ profiliniz kameraya dönük olsun'; title.innerHTML = '<i class="fa-solid fa-circle-check text-emerald-400"></i> SAĞ YAN CEPHE'; }
        else if (view === 'left') { label.innerHTML = 'Kollar yanda, serbest sarkık<br>Sol profiliniz kameraya dönük olsun'; title.innerHTML = '<i class="fa-solid fa-circle-check text-emerald-400"></i> SOL YAN CEPHE'; }
        
        panel.classList.remove('hidden');
    } else {
        panel.classList.add('hidden');
    }
}

// --- INFO POPUP LOGIC ---
const POSTURE_METRIC_INFO = {
    // ── X-Ray standart testleri (kamera ile 2B ölçüm) ──
    xray_postureFront: {
        title: "Duruş Analizi – Önden (Koronal Düzlem)",
        desc: "Hasta kameraya önden, kollar yanda, rahat ve dik durur; 4 saniye kıpırdamadan durduğu süredeki ortalama alınır. Ölçülenler: (1) Omuz yükseklik farkı – iki omuz noktasını birleştiren çizginin yatayla yaptığı açı; (2) Pelvis yükseklik farkı – iki kalça noktası arasındaki eğim; (3) Gövdenin yana eğimi – omuz ortası ile kalça ortası çizgisinin dikeyden sapması; (4) Ayakta diz hizası (FPPA) – her bacakta kalça–diz–ayak bileği açısı, + değer valgus (diz içe), − değer varus (diz dışa). Klinik yorum: Omuz veya pelvis farkının yaklaşık 3°'nin üzerinde olması skolyoz, fonksiyonel bacak uzunluk farkı ya da kas dengesizliği açısından ileri değerlendirme gerektirebilir; tek başına tanı koydurmaz. Doğru ölçüm için kamera göğüs hizasında ve düz olmalı, bol kıyafet giyilmemelidir."
    },
    xray_postureSide: {
        title: "Duruş Analizi – Yandan (Sagital Düzlem)",
        desc: "Hasta kameraya tam yan döner, rahat ve dik durur; 4 saniyelik ortalama alınır. Ölçülenler: (1) Baş–omuz açısı (yaklaşık kraniovertebral açı, CVA) – kulak ile omuz noktasını birleştiren çizginin yatayla yaptığı açı; yaklaşık 50°'nin altı ileri baş postürü (forward head posture) ile ilişkilendirilir. (2) Gövdenin öne/geriye eğimi – omuz ile kalça noktası çizgisinin dikeyden sapması. (3) Diz – kalça–ayak bileği çizgisine göre dizin konumu; geride kalması hiperekstansiyon (genu recurvatum), önde olması fleksiyon postürü anlamına gelir. Not: Klinik CVA tragus ile C7 spinöz çıkıntısı arasından ölçülür; burada omuz noktası kullanıldığı için değer yaklaşıktır ve takip amaçlı kullanılmalıdır."
    },
    xray_shoulderFlex: {
        title: "Omuz Fleksiyonu (Sagital Düzlem)",
        desc: "Hasta kameraya yan döner, test edilen kol kameraya yakın taraftadır. Kol dirsek düz, başparmak yukarı bakacak şekilde önden yukarı kaldırılır; en üstte 1 saniye beklenir. Ölçülen açı kol (humerus) ile gövde çizgisi arasıdır: kol yanda 0°, tam yukarıda 180°. Normal değer (AAOS): 180°. Kısıtlılık; donuk omuz (adeziv kapsülit), subakromiyal sıkışma, rotator manşet patolojileri ve torakal kifozda görülür. Dikkat: Hasta gövdesini geriye atarak (lomber ekstansiyon) açıyı olduğundan büyük gösterebilir; gövdenin dik tutulması istenmelidir. Sol ve sağ ayrı ayrı ölçülür; 10° ve üzeri fark klinik açıdan anlamlı kabul edilir."
    },
    xray_shoulderAbd: {
        title: "Omuz Abdüksiyonu (Koronal Düzlem)",
        desc: "Hasta kameraya önden döner; iki kol dirsek düz, avuç içi öne bakacak şekilde yandan yukarı kaldırılır. İki taraf aynı anda ölçülür. Ölçülen açı kol ile gövde çizgisi arasıdır. Normal değer (AAOS): 180°. 60°–120° arasında ağrı (ağrılı ark) subakromiyal sıkışmayı düşündürür. Dikkat: Gövdenin yana eğilmesi veya omzun kulağa doğru kalkması (skapular elevasyon) telafi hareketidir; ölçüm bu durumda olduğundan iyi çıkabilir. Sağ–sol karşılaştırması asimetrinin takibi için özellikle değerlidir."
    },
    xray_elbowFlex: {
        title: "Dirsek Fleksiyonu",
        desc: "Hasta kameraya yan döner, kol gövdenin yanında, avuç içi yukarı bakar; dirsek sonuna kadar bükülür. Ölçülen değer, kol ile önkol arasındaki açının 180°'den farkıdır: düz kolda 0°, tam bükülü kolda yaklaşık 150°. Normal değer (AAOS): 150°. Dirsek düzken 0°'ye ulaşılamaması ekstansiyon kaybı (fleksiyon kontraktürü) anlamına gelir; kırık ve cerrahi sonrası takipte önemlidir. Bileğin kameraya görünür olması ölçüm güvenilirliğini artırır."
    },
    xray_hipFlex: {
        title: "Kalça Fleksiyonu (Ayakta, Diz Bükülü)",
        desc: "Hasta kameraya yan döner ve dengesi için bir yere tutunur; diz bükülü olarak kalça göğse doğru kaldırılır. Ölçülen değer gövde çizgisi ile uyluk arasındaki açının 180°'den farkıdır. Normal değer (AAOS, diz bükülü): 120°. Dikkat: Ayakta ölçümde pelvisin geriye devrilmesi ve belin bükülmesi (lomber fleksiyon) açıyı olduğundan büyük gösterir; değer, sırtüstü gonyometrik ölçümden farklı olabilir. Kalça osteoartriti, femoroasetabular sıkışma ve iliopsoas/hamstring kısalığında kısıtlılık görülür."
    },
    xray_kneeFlex: {
        title: "Diz Fleksiyonu (Ayakta)",
        desc: "Hasta kameraya yan döner ve bir yere tutunur; topuk kalçaya doğru getirilir, uyluk dik kalır. Ölçülen değer uyluk ile bacak (tibia) arasındaki açının 180°'den farkıdır: düz dizde 0°. Normal değer (AAOS): 135°. Ayakta aktif ölçüm, yüzüstü pasif ölçümden genellikle daha düşük çıkar; takipte aynı pozisyonun kullanılması önemlidir. Ön çapraz bağ ve menisküs cerrahisi sonrası rehabilitasyonun izlenmesinde, patellofemoral ağrı ve diz osteoartritinde kullanılır."
    },
    xray_ankleDF: {
        title: "Ayak Bileği Dorsifleksiyonu (Yük Altında)",
        desc: "Hasta kameraya yan döner; test edilen ayak önde, topuk yerden kalkmadan diz öne doğru itilir (lunge benzeri, ağırlık aktarımlı test). Ölçülen değer bacak ile ayak (topuk–parmak çizgisi) arasındaki açının 90°'den farkıdır. Normal değer (AAOS, pasif): 20°; yük altındaki değer genellikle daha yüksektir. Kısıtlılık; aşil ve baldır kası gerginliği, ayak bileği burkulması sonrası ve plantar fasiitte sık görülür; squat ve yürüme mekaniğini etkiler. Ayak noktaları küçük olduğu için kameranın ayak hizasına yakın olması ve ayakların net görünmesi gerekir."
    },
    xray_squat: {
        title: "Squat – Diz Hizası (FPPA)",
        desc: "Hasta kameraya önden döner, kollar önde, 5 kez yavaşça çömelip kalkar. FPPA (Frontal Plane Projection Angle), önden bakıldığında kalça–diz–ayak bileği arasındaki açıdır: + değer dizin içe kaçması (dinamik valgus), − değer dışa kaçması (varus). Test boyunca en büyük sapma kaydedilir. Yaklaşık 10°'nin üzerindeki valgus; kalça abduktör ve dış rotator zayıflığı, ayak pronasyonu ile ilişkilidir ve ön çapraz bağ yaralanması ile patellofemoral ağrı riskiyle bağlantılı bulunmuştur. FPPA'nın 2 boyutlu video ile ölçümünün literatürde güvenilir olduğu gösterilmiştir. Kesin eşik değerler çalışmalar arasında farklılık gösterir; değer takip ve karşılaştırma amacıyla yorumlanmalıdır."
    },
    xray_slSquat: {
        title: "Tek Bacak Squat (FPPA)",
        desc: "Hasta kameraya önden döner ve test edilen bacağın üzerinde durarak 5 kez yarım çömelir; diğer bacak hafifçe öne alınır. Ölçüm ve yorum çift bacak squat ile aynıdır (FPPA, + valgus), ancak tek bacak testi kalça abduktörleri ve gövde kontrolündeki zayıflığı çok daha belirgin ortaya çıkarır. Sol ve sağ ayrı ayrı ölçülür; iki taraf arasındaki belirgin fark, rehabilitasyonda hedef alınacak tarafı gösterir. Spor yaralanmalarının önlenmesi ve diz rehabilitasyonunda sık kullanılan bir tarama testidir."
    },

    quality: {
        title: "Genel Postür Skoru",
        desc: "Takip amaçlı bir göstergedir: 100 puandan, normal sınırı aşan her bulgunun sapma derecesinin 0,7 katı düşülür (önden/arkadan sınır 2°, yandan sınır 5°). Aynı kişinin zaman içindeki değişimini izlemek için kullanılır. Standart bir klinik ölçek değildir ve tek başına tanı amacıyla yorumlanmamalıdır."
    },
    findings: {
        title: "Tespit Edilen Bulgu",
        desc: "Normal sınırı aşan ölçüm sayısıdır. Önden/arkadan taramada omuz, kalça veya diz seviye farkının 2° ve üzeri olması; yandan taramada baş, gövde veya vücut hizasındaki sapmanın 5°'yi aşması bulgu sayılır. Ön ve arka (veya sol ve sağ yan) taramaların ortak sonucu kullanılır; yalnızca tek taramada görülüp diğerinde doğrulanmayan sapmalar bulgu sayılmaz. Bulgu bir tanı değildir; klinik muayene ile değerlendirilmelidir."
    },
    stability: {
        title: "Postür Hizalama Endeksi",
        desc: "Ölçülen altı parametrenin (omuz, kalça, diz seviyesi; baş, gövde ve vücut hizası) normal sınıra göre ne kadar hizalı olduğunun ortalamasıdır. Normal sınır içindeki her parametre %100 alır; sınırı aştıkça puanı doğrusal olarak düşer ve sınırın 3 katında %0 olur (önden/arkadan sınır 2°, yandan sınır 5°). Endeks, ölçülebilen parametrelerin ortalamasıdır. Statik duruş hizasını gösterir; denge veya hareket sırasındaki stabilite ölçümü değildir."
    },
    shoulder_symmetry: {
        title: "Omuz Simetrisi (Shoulder Symmetry)",
        desc: "Önden ve arkadan taramada sağ ve sol omuz eklemi noktalarını birleştiren çizginin yatayla yaptığı açıdır. Ön ve arka taramalar birlikte değerlendirilerek kamera eğimi düzeltilir. 1°'nin altı simetrik, 1–2° normal varyasyon, 2° ve üzeri belirgin omuz seviye farkı olarak raporlanır ve yüksek olan taraf belirtilir. Kas dengesizliği, postüral alışkanlık veya skolyoz gibi nedenlerle ilişkili olabilir; ayırıcı tanı için klinik muayene gerekir. Not: Model omuz eklem merkezini tahmin eder; akromiyon palpasyonuyla yapılan ölçümle birebir aynı değildir."
    },
    hip_symmetry: {
        title: "Kalça Simetrisi (Pelvic Symmetry)",
        desc: "Önden ve arkadan taramada sağ ve sol kalça eklemi noktalarını birleştiren çizginin yatayla yaptığı açıdır. Ön ve arka taramalar birlikte değerlendirilerek kamera eğimi düzeltilir. 1°'nin altı simetrik, 1–2° normal varyasyon, 2° ve üzeri belirgin seviye farkı olarak raporlanır. Bacak boyu farkı veya fonksiyonel nedenlerle ilişkili olabilir. Not: Model kalça eklem merkezini tahmin eder; krista iliaka, SIAS ve SIPS noktaları ölçülmez. Pelvik oblikliğin kesin değerlendirmesi için palpasyon ve bacak boyu ölçümü gerekir."
    },
    knee_symmetry: {
        title: "Diz Simetrisi (Knee Symmetry)",
        desc: "Önden ve arkadan taramada sağ ve sol diz eklemi noktalarını birleştiren çizginin yatayla yaptığı açıdır. 1°'nin altı simetrik, 1–2° normal varyasyon, 2° ve üzeri belirgin seviye farkı olarak raporlanır; bacak uzunluk farkıyla ilişkili olabilir. Diz noktaları arasındaki mesafe kısa olduğu için küçük nokta kaymaları dereceye büyük yansır; bu nedenle tek taramada görülen fark diğer taramada doğrulanmadıkça bulgu sayılmaz. Not: Bu ölçüm dizlerin içe/dışa açılanmasını (valgus/varus) göstermez; dinamik diz hizası için Squat (FPPA) testi kullanılmalıdır."
    },
    forward_head: {
        title: "Baş Öne Eğikliği (Kulak–Omuz Hizası)",
        desc: "Yan taramada omuz ile kulağı birleştiren çizginin dikeyden sapmasıdır; + değer başın omuz hattının önünde, − değer gerisinde olduğunu gösterir. Sol ve sağ yan taramaların değerleri birleştirilerek kamera eğimi otomatik düzeltilir. ±5°’nin üzerinde öne sapma ileri baş postürü (forward head) ile ilişkilendirilir. Not: Klinik kraniovertebral açı (CVA) tragus–C7 arasından ölçülür; bu değer yaklaşık bir göstergedir ve takip amaçlı yorumlanmalıdır."
    },
    thoracic_kyphosis: {
        title: "Gövde Öne/Geri Eğimi",
        desc: "Yan taramada omuz ile kalça eklemini birleştiren çizginin dikeyden sapmasıdır (+ öne, − geriye). Gövdenin bütün olarak öne ya da geriye eğik durduğunu gösterir. Sol ve sağ yan taramalar birleştirilerek kamera eğimi otomatik düzeltilir. Önemli: İki noktadan sırt eğriliği (torakal kifoz) ölçülemez; bu değer kifoz yerine gövde eğimini gösterir. Normal duruşta değer 0°’a yakındır; ±5°’nin üzeri dikkat gerektirir."
    },
    pelvic_tilt: {
        title: "Vücut Dikey Hizası (Kulak–Kalça)",
        desc: "Yan taramada kulak ile kalça eklemini birleştiren çizginin dikeyden sapmasıdır (+ öne, − geriye). Vücudun bütün olarak öne veya geriye yaslanmasını (postüral sway) gösterir. Sol ve sağ yan taramalar birleştirilerek kamera eğimi otomatik düzeltilir. Önemli: Bu değer pelvik tilt değildir; leğen kemiğinin öne/arkaya dönmesi SIAS ve SIPS noktaları gerektirir ve kullanılan modelde bu noktalar yoktur."
    },
    spine_kyphosis: {
        title: "Kifoz Açısı (Thoracic Kyphosis)",
        desc: "Kifoz Açısı, sagital (yan) düzlemde sırt bölgesindeki torakal omurganın arkaya doğru oluşturduğu fizyolojik dışbükey kavisin açısal büyüklüğünü ölçer. Biyomekanik hesaplama, üst torakal teğet çizgisi (T1-T4) ile torakolomber geçiş ekseni (T11-T12) arasındaki açısal yönelimin sagital profil üzerinden trigonometrik olarak türetilmesiyle elde edilir. 20° ile 45° arası değerler biyomekanik ve klinik normatif sınırlar (fizyolojik kifoz) olarak kabul edilirken, 45° üzerindeki değerler hiperkifoz (sırt kamburluğu artışı), 20° altındaki değerler ise düzleşmiş torakal omurga (hipokifoz) olarak değerlendirilir."
    },
    spine_lordosis: {
        title: "Lordoz Açısı (Lumbar Lordosis)",
        desc: "Lordoz Açısı, sagital düzlemde bel bölgesindeki lomber omurganın öne doğru oluşturduğu fizyolojik içbükey kavisi ifade eder. Biyomekanik analizde, torakolomber bileşke (L1) teğeti ile lumbosakral açı (L5-S1) arasındaki açısal eğim sagital omurga profili üzerinden trigonometrik yöntemlerle hesaplanır. 20° ile 45° arasındaki açılar fizyolojik normatif aralıkta kabul edilir; 45° üzeri aşırı anterior pelvik tiltle ilişkili hiperlordoz (artmış bel çukurluğu), 20° altı ise lumbosakral düzleşme ve posterior pelvik eğilim (hipolordoz) olarak klinik sınıflandırmaya tabi tutulur."
    },
    spine_fhp: {
        title: "Boyun Sapması / İleri Baş Postürü (Forward Head Posture - FHP)",
        desc: "Boyun Sapması (Forward Head), sagital düzlemde başın ağırlık merkezinin gövde yerçekimi hattına göre öne doğru kaymasını (anterior translasyonunu) milimetrik olarak değerlendirir. Ölçüm, kulak tragus referans noktasından indirilen dikey eksen ile servikotorakal bileşke (C7 spinöz çıkıntısı) arasındaki horizontal mesafe hesaplanarak milimetre (mm) cinsinden belirlenir. 0-15 mm arası sapmalar fizyolojik tolerans sınırları içinde normal kabul edilirken, 15 mm üzerindeki değerler servikal omurga disklerine ve suboksipital kaslara binen mekanik yükün katlanarak arttığını gösterir."
    },
    spine_scoliosis_risk: {
        title: "Skolyoz Riski Değerlendirmesi",
        desc: "Skolyoz Riski, koronal (arka) düzlemde omurganın merkezi dikey çekül ekseninden (C7-S1 hattı) gösterdiği lateral eğriliklerin ve rotasyonel asimetrilerin biyomekanik risk derecesini ifade eder. Sistem; servikal (C7), torakal (T7), lomber (L3) ve sakral (S1) nirengi noktalarının dikey referans hattından milimetrik sapma miktarlarını, omuz kuşağı seviye farkını ve pelvik obliklik katsayılarını kombine bir kinematik formülle analiz ederek hastayı Düşük, Orta veya Belirgin Skolyoz Riski kategorilerinde sınıflandırır."
    },
    spine_coronal_deviation: {
        title: "Koronal Düzlem Omurga Sapma Analizi (C7-S1 Çekül Hattı)",
        desc: "Koronal Düzlem Omurga Sapma Analizi, omurganın frontal düzlemdeki global dengesini ve yana doğru eğrilik paternini değerlendirir. Analiz, C7 vertebra spinöz çıkıntısından sacrum orta noktasına (S1) indirilen dikey aksı (C7-S1 Plumb Line / Çekül Hattı) merkezi referans kabul eder. Omurganın T7 (torakal zirve) ve L3 (lomber tepe) gibi kilit segmentlerinin bu merkezi eksenden sağa (+) veya sola (-) olan dik uzaklıkları milimetre cinsinden hesaplanır; 5 mm altı normal denge, 5-15 mm hafif kompanse eğrilik, 15 mm üzeri ise belirgin koronal dengesizlik olarak tanımlanır."
    },
    spine_shoulder_diff: {
        title: "Omuz Seviye Farkı (Shoulder Level Difference)",
        desc: "Omuz Seviye Farkı, koronal düzlemde sağ ve sol omuz akromion tepe noktalarının birbirine göre dikey kot (yükseklik) farkını milimetre cinsinden ifade eder. Kalibre edilmiş koordinat düzleminde iki omuz nirengi noktası arasındaki dikey mesafe farkı hesaplanır; 5 mm üzerindeki farklar omuz asimetrisi, skolyotik eğriliklere eşlik eden kompansatuar omuz elevasyonu veya trapez kas tonusu dengesizliğine işaret eden klinik uyarı eşiğidir."
    },
    spine_pelvis_tilt: {
        title: "Pelvis Tilt / Obliklik (Pelvic Obliquity)",
        desc: "Pelvis Tilt (Pelvik Obliklik), koronal düzlemde leğen kemiğinin sağ ve sol krista iliaka tepe noktaları arasındaki dikey seviye farkını milimetre cinsinden ölçer. Horizontal zemin paraleline göre pelvik tabanın dikey sapması hesaplanır; 8 mm üzerindeki seviye farkları anatomik veya fonksiyonel bacak boyu eşitsizliği (LLD), sakroiliak eklem rotasyonu veya lumbal skolyoz kompansasyonu açısından önemli bir klinik biyomekanik belirteçtir."
    },
    foot_lr_dist: {
        title: "Sol / Sağ Yük Dağılımı (Bilateral Simetri)",
        desc: "Sol ve Sağ Yük Dağılımı, dik duruşta vücut ağırlığının sağ ve sol alt ekstremiteler arasındaki yüzdesel paylaşımını gösteren statik simetri parametresidir. Baropodometrik sensör platformu üzerindeki toplam dikey yer reaksiyon kuvvetinin (GRF) sagittal orta eksene göre sağ ve sol ayak sensör hücrelerine düşen basınç integrallerinin oranlanmasıyla hesaplanır. Sağlıklı bireylerde biyomekanik normatif aralık %50 - %50 (±%5 tolerans) kabul edilir; %5'in üzerindeki asimetriler antalgik kompansasyon, bacak boyu farkı veya tek taraflı kas-iskelet yüklenmelerine işaret eder."
    },
    foot_ap_dist: {
        title: "Ön / Arka Yük Dağılımı (Anterior / Posterior Denge)",
        desc: "Ön ve Arka Yük Dağılımı, ayak tabanında ön ayak (metatars başları ve parmaklar) ile arka ayak (kalkaneus / topuk) arasındaki ağırlık aktarım oranını değerlendirir. Sensör matrisinde ayağın anatomik transvers ekseni boyunca ön ve arka bölge hücrelerindeki kümülatif basınç değerlerinin toplam basınca oranlanmasıyla hesaplanır. İnsan anatomisinde yerçekimi çizgisinin topuğa daha yakın geçmesi nedeniyle fizyolojik denge normu %40 Ön - %60 Arka (±%5) şeklindedir; ön ayağa aşırı yük binmesi metatarsalji veya anterior postür eğilimini, topuğa aşırı yük ise aşil/kalkaneal aşırı yüklenmeyi gösterir."
    },
    foot_biomechanical_params: {
        title: "Ayak Biyomekanik Parametreleri",
        desc: "Ayak Biyomekanik Parametreleri paneli; ayak taban morfolojisini, medial longitudinal ark (iç kavis) stabilitesini ve taban temas paternini kantitatif olarak analiz eden Clarke Açısı ve Cavanagh & Rodgers Ark İndeksi ölçümlerini içerir. Platform üzerindeki basınç dağılımından ayak nirengi noktaları (topuk, 1. metatars ve ark zirvesi) belirlenerek açısal ve alansal oranlar otomatik olarak türetilir."
    },
    foot_clarke_angle: {
        title: "Clarke Açısı (Ayak Medial Ark Açısı)",
        desc: "Clarke Açısı, ayak tabanının iç boyuna kavisinin (medial longitudinal ark) morfolojik yüksekliğini ve çökme derecesini değerlendiren uluslararası kabul görmüş bir podometrik parametredir. Topuk iç sınırı (kalkaneus) ile 1. metatars başı iç sınırını birleştiren referans çizgisi ile topuktan medial arkın en derin noktasına çizilen teğet arasındaki trigonometrik açı hesaplanır. Klinik sınıflamada 42° ve üzeri normal ark, 30° altı Pes Planus (düz tabanlık), 45° üzeri ise Pes Cavus (yüksek kavis / çukur ayak) olarak tanımlanır."
    },
    foot_arch_index: {
        title: "Ark İndeksi (Cavanagh & Rodgers Arch Index)",
        desc: "Ark İndeksi (Arch Index), ayak taban temas alanının ve orta ayak bölgesine binen relatif yükün kantitatif bir biyomekanik ölçümüdür. Parmaklar hariç tutularak ayak tabanı uzunlamasına üç eşit bölgeye (ön, orta, arka ayak) ayrılır; orta ayak bölgesine (medial ark) düşen basınç/alan toplam taban basıncına oranlanarak hesaplanır. Normatif klinik referans aralığı 0.21 ile 0.26 arasıdır; 0.26'dan büyük değerler medial arkın çöktüğünü (Pes Planus / Düz Taban), 0.21'den küçük değerler ise temasın azaldığı yüksek kemerli yapıyı (Pes Cavus / Çukur Ayak) gösterir."
    },
    foot_cop: {
        title: "Basınç Merkezi (Center of Pressure - COP)",
        desc: "Basınç Merkezi (COP), dik duruş sırasında iki ayak tabanına dağılan tüm dikey yer tepki kuvvetlerinin anlık vektörel merkez noktasını (ağırlık merkezinin zemin projeksiyonunu) ifade eder. Sensör matrisindeki her bir aktif hücrenin koordinatları ve algıladığı basınç şiddeti kullanılarak ağırlıklı kütle merkezi formülüyle (weighted centroid) hesaplanır. COP koordinatlarının ideal geometrik merkezden sapması, hastanın duruş stabilitesi, postural salınımı ve gövdenin dengeyi korumak için hangi yöne kompansasyon uyguladığı hakkında doğrudan nesnel veri sağlar."
    },
    gait_stance_time: {
        title: "Duruş Süresi (Stance Duration)",
        desc: "Duruş Süresi (Stance Duration), yürüme döngüsü sırasında ayağın zeminle ilk temasından (Initial Contact) parmakların zeminden ayrıldığı ana (Toe-Off) kadar geçen toplam süreyi milisaniye (ms) cinsinden ifade eder. Normal fizyolojik yürüyüşte duruş fazı toplam yürüme siklusunun yaklaşık %60-62'sini kapsar. Sağ ve sol ekstremite arasındaki süre farkı, bacaklardan birinin yük taşımaktan kaçındığı antalgik yürüme kompansasyonlarını, alt ekstremite ağrılarını veya nöromüsküler asimetrileri doğrudan yansıtır."
    },
    gait_stance_asym: {
        title: "Duruş Süresi Asimetrisi",
        desc: "Duruş Süresi Asimetrisi, sağ ve sol ayakların yerle temas halinde geçirdiği duruş süreleri arasındaki oransal dengesizliği gösteren kinematik bir parametredir. İki taraf arasındaki duruş süresi farkının ortalama duruş süresine oranlanmasıyla hesaplanır. %3-5 altındaki asimetriler fizyolojik sınırlar içinde simetrik kabul edilirken, %5 üzerindeki değerler bir tarafta erken salınıma geçişi ve belirgin fonksiyonel veya yapısal asimetriyi (örneğin tek taraflı diz/kalça patolojisi veya bacak boyu eşitsizliği) gösterir."
    },
    gait_peak_asym: {
        title: "Tepe Kuvvet Asimetrisi (Peak Force Asymmetry)",
        desc: "Tepe Kuvvet Asimetrisi, yürüme esnasında sağ ve sol ayakların platform zeminine uyguladığı maksimum dikey kuvvetlerin (Fmax) birbirine oranını ifade eder. Dinamik temas boyunca sensörlerden okunan tepe dikey yer tepki kuvvetleri karşılaştırılarak hesaplanır. Bireyin bir ekstremiteye diğerinden belirgin derecede daha fazla tepe darbe yükü bindirip bindirmediğini ortaya koyarak tek taraflı aşırı yüklenmeleri ve kompanse edici yürüyüş modellerini açığa çıkarır."
    },
    gait_rsi: {
        title: "Genel Asimetri / Simetri İndeksi (Robinson Symmetry Index - RSI)",
        desc: "Genel Simetri İndeksi (RSI), dinamik yürümede sağ ve sol ekstremitelerin biyomekanik kuvvet profilleri arasındaki toplam simetri düzeyini evrensel Robinson Simetri formülü [2*(Sağ-Sol)/(Sağ+Sol)*100] ile ölçen altın standart bir indekstir. %0 değeri kusursuz iki taraflı mekanik simetriyi gösterir. %5'e kadar olan değerler normal fizyolojik varyans kabul edilirken, %10'u aşan RSI skoru belirgin patolojik asimetriye, nörolojik dengesizliklere veya tek taraflı ortopedik yük aktarım kusurlarına işaret eder."
    },
    gait_phases: {
        title: "Yürüme Fazları Analizi (Rancho Los Amigos Standardı)",
        desc: "Yürüme Fazları Analizi, ayağın yerle temas halinde olduğu duruş süresini biyomekanik olarak üç ana alt evreye ayırarak inceler: Topuk Teması (Initial Contact / Loading Response - darbe emilimi evresi), Tam Basış (Midstance - tek bacak üzerinde vücut ağırlığının aktarımı) ve Parmak İtme (Terminal Stance / Preswing - ileriye doğru itiş evresi). Her bir fazın duruş süresi içerisindeki yüzdesel dağılımı ölçülerek aşil tendinopatisi, düşük ayak, pes planus veya itiş gücü yetersizliği gibi fonksiyonel disfonksiyonlar tespit edilir."
    },
    gait_five_regions: {
        title: "5 Bölge Anatomik Yük Dağılımı (Cavanagh & Ulbrecht)",
        desc: "5 Bölge Yük Dağılımı Analizi, ayak tabanını uluslararası literatürde (Cavanagh & Ulbrecht) kabul görmüş beş temel fonksiyonel anatomi bölgesine (Başparmak/Hallux, Küçük Parmaklar, Ön Ayak/Metatarslar, Orta Ayak ve Topuk) ayırarak her bölgenin taşıdığı dinamik basınç ve kuvvet payını hesaplar. Bu analiz; diyabetik ayak ülseri riski taşıyan fokal basınç noktalarını, metatarsalji odalarını, hallux rigidus/valgus kompansasyonlarını ve kişiye özel tabanlık tasarımında desteklenmesi veya boşaltılması gereken kilit bölgeleri belirler."
    },
    gait_grf: {
        title: "Yer Tepki Kuvveti (GRF - Ground Reaction Force) Analizi",
        desc: "Yer Tepki Kuvveti (GRF), adım atma esnasında ayak tabanının zemine uyguladığı kuvvete karşılık zeminin ayağa uyguladığı dikey reaksiyon kuvvetinin zamana bağlı dinamik eğrisidir (M-şekilli çift tepe eğrisi: F1 darbe sönümleme, F2 itiş zirvesi). Kuvvet-Zaman İntegrali (FTI / Impuls) dokuların toplam maruz kaldığı kümülatif yükü, Yüklenme Hızı (Loading Rate) ise topuk vuruşundaki darbe şiddetini gösterir; yüksek yüklenme hızı eklem kıkırdak aşınması ve stres kırığı risk faktörüdür."
    },
    gait_cop_trajectory: {
        title: "Dinamik Basınç Merkezi (COP) Trajektorisi",
        desc: "Dinamik Basınç Merkezi (COP) Trajektorisi, adım boyunca ayağın altındaki bileşke basınç noktasının topuğun dış-arka kenarından başlayıp orta ayak ve metatarslardan geçerek başparmaktan ayrılışına kadar çizdiği dinamik yolu (Gait Line) gösterir. COP hattının eğimi ve simetrisi; ayağın dinamik pronasyon/supinasyon paternini, torsiyonel omurga salınımlarını ve ağırlık merkezinin dinamik dengesini nesnel olarak belgeler."
    },
    gait_video_replay: {
        title: "Dinamik Yürüyüş Replay ve Basınç Transferi",
        desc: "Dinamik Yürüyüş Replay sistemi, hastanın sensör matrisi üzerinden geçerken oluşturduğu tüm basınç değişimlerini milisaniye çözünürlüğünde kare kare kaydederek ağır çekimde oynatılmasını sağlar. Adım anındaki temas alanının büyümesi, pik basınç odaklarının yer değiştirmesi ve COP hattının anlık ilerleyişi incelenerek tabanlık tasarımında ortopedik kama veya metatarsal ped yerleşimi için hassas kinematik geri bildirim sunar."
    },
    balance_path: {
        title: "Yol Uzunluğu (COP Sway Path Length)",
        desc: "Yol Uzunluğu (Path Length), test süresi boyunca vücut ağırlık merkezinin (COP) iki boyutlu düzlemde katettiği toplam kümülatif yörünge mesafesini santimetre (cm) cinsinden ifade eder. Art arda kaydedilen her bir anlık COP koordinatı arasındaki öklid mesafelerinin toplamı alınarak hesaplanır. Düşük yol uzunluğu yüksek postüral stabiliteyi ve minimum kas eforuyla dengenin korunduğunu gösterirken, yolun uzaması postüral salınımın arttığını ve vestibüler, görsel veya propriyoseptif sistemlerde telafi edici efor harcandığını belgeler."
    },
    balance_sway_area: {
        title: "Sallantı / Salınım Alanı (COP Sway Area - 95% Ellipse)",
        desc: "Sallantı Alanı (Sway Area), bireyin dik duruş esnasında vücut ağırlık merkezini sabit tutabilmek için kapladığı yüzey alanını santimetrekare (cm²) cinsinden ölçer. Biyomekanik postürografide, COP salınım noktalarının %95'ini içine alan en küçük güven elipsi (95% Confidence Ellipse Area) temel bileşen analizi (PCA) ve kovaryans matrisi kullanılarak trigonometrik yöntemle hesaplanır. Alanın genişlemesi gövdenin denge konisi içerisinde aşırı salındığını, propriyoseptif duyu kaybını veya düşme riskinin yükseldiğini yansıtır."
    },
    balance_velocity: {
        title: "COP Ortalama Hızı (Mean Sway Velocity)",
        desc: "COP Ortalama Hızı (Mean Velocity), vücut ağırlık merkezinin dengeyi sağlamak amacıyla birim zamanda yer değiştirme hızını (cm/s) ifade eder. Toplam katedilen yol uzunluğunun test süresine bölünmesiyle hesaplanır. Postüral kontrolde hız, nöromüsküler düzeltici reflekslerin sıklığını ve harcanan enerji maliyetini temsil eder; yüksek COP hızları kas-iskelet sisteminin sürekli ani düzeltici mikro kasılmalar yapmak zorunda kaldığını ve yorgunluk/dengesizlik riskini ortaya koyar."
    },
    balance_romberg: {
        title: "Romberg Endeksi (Göz Kapalı / Göz Açık Oranı)",
        desc: "Romberg Endeksi, postüral dengenin korunmasında görsel sistemin (vizüel girdi) nörolojik katkısını ve somatosensoriyel/vestibüler rezervi ölçen klasik nöro-fizyolojik orandır. Gözler kapalı yapılan testteki salınım parametresinin (alan veya yol) gözler açık test değerine bölünmesiyle elde edilir. 1.0 değeri görsel girdiden bağımsız kusursuz propriyoseptif dengeyi simgeler; oranın belirgin şekilde yükselmesi hastanın dengesini sağlayabilmek için aşırı derecede görme duyusuna bağımlı olduğunu ve derin duyu/vestibüler disfonksiyon varlığını işaret eder."
    },
    balance_statokinesigram: {
        title: "Statokinezigram (2D COP Yörüngesi)",
        desc: "Statokinezigram, iki boyutlu kartezyen koordinat düzleminde (X: Mediolateral, Y: Anteroposterior) vücut ağırlık merkezinin anlık salınım noktalarının oluşturduğu saçılım haritasıdır. Geometrik merkezden sapma yönü, bireyin ağırlığını sağ/sol veya ön/arka eksende hangi tarafa eğilimle taşıdığını görselleştirir; asimetrik elips yönelimi tek taraflı ortopedik kaçınmaları ve yapısal duruş eğriliklerini gösterir."
    },
    balance_stabilogram: {
        title: "Stabilogram (ML ve AP Zaman Dalgaları)",
        desc: "Stabilogram, Mediolateral (ML / Sağ-Sol) ve Anteroposterior (AP / Ön-Arka) düzlemlerdeki salınımların zaman ekseni üzerindeki frekans ve genlik dalgalarını ayrı ayrı inceler. AP yönündeki salınımlar temel olarak ayak bileği stratejisi (triceps surae ve tibialis anterior) ile kontrol edilirken, ML yönündeki salınımlar kalça abdüktör/addüktör stratejisiyle yönetilir; dalgaların genlik artışı hangi eklem motor stratejisinin yetersiz kaldığını ayırt eder."
    },
    balance_ref_table: {
        title: "Referans Aralıkları ile Klinik Karşılaştırma",
        desc: "Bu tablo, hastanın statik postürografi (denge) testi sırasında kaydedilen Basınç Merkezi (COP) salınım parametrelerini uluslararası klinik stabilometri normlarıyla karşılaştırır. Çift ayak ve tek ayak duruş testleri için ayrı eşik değerleri kullanılarak her bir parametre İyi (optimal nöromüsküler kontrol), Orta (hafif kompansasyon) ve Yüksek Risk (belirgin postüral instabilite / düşme riski) olarak sınıflandırılır."
    },
    balance_ml_range: {
        title: "ML Salınım Genliği (Mediolateral Sway Range - mm)",
        desc: "ML Salınım Genliği, test süresince Basınç Merkezinin (COP) sağ-sol (frontal/mediolateral) eksende ulaştığı en uç iki nokta arasındaki maksimum mesafeyi milimetre (mm) cinsinden ifade eder. Mediolateral denge ağırlıklı olarak kalça abdüktör/addüktör kas grubu (kalça stratejisi) ve subtalar eklem stabilizatörleri tarafından kontrol edilir. Yüksek ML genliği; kalça çevresi kas zayıflığını, ayak bileği kronik instabilitesini veya tek taraflı yük aktarım asimetrisini işaret eder."
    },
    balance_ap_range: {
        title: "AP Salınım Genliği (Anteroposterior Sway Range - mm)",
        desc: "AP Salınım Genliği, test süresince Basınç Merkezinin (COP) ön-arka (sagittal/anteroposterior) eksende ulaştığı en ileri ve en geri noktalar arasındaki maksimum mesafeyi milimetre (mm) cinsinden ölçer. Anteroposterior stabilite temel olarak ayak bileği stratejisi (gastrocnemius-soleus ve tibialis anterior kaslarının resiprokal aktivasyonu) ile sağlanır. Artmış AP salınımı; ayak bileği propriyosepsiyon kaybını, plantar fleksör/dorsifleksör kas yorgunluğunu veya sagittal postür bozukluklarını gösterir."
    },
    balance_rms_sway: {
        title: "RMS Salınım (Kök Ortalama Kare / Root Mean Square - mm)",
        desc: "RMS Salınım, Basınç Merkezinin (COP) ortalama denge noktasından olan anlık sapmalarının karekök ortalamasını (standart sapma eşdeğeri) AP ve ML yönlerinde ayrı ayrı milimetre (mm) olarak hesaplar. Tek bir ani sıçramadan etkilenebilen maksimum genlikten (Range) farklı olarak, tüm test süresi boyunca salınımın gerçek enerjisini ve ortalama kararsızlık şiddetini yansıtan en güvenilir biyomekanik istatistiktir."
    },
    balance_sampling_rate: {
        title: "Örnekleme Frekansı (Sampling Rate - Hz)",
        desc: "Örnekleme Frekansı, basınç platformunun saniyede kaç kez (Hz) tüm sensör matrisini tarayarak COP koordinatı hesapladığını gösterir. Postüral mikro-salınımların ve nöromüsküler düzeltici reflekslerin yüksek doğrulukla yakalanabilmesi için zaman çözünürlüğünün stabil olması gerekir."
    }
};

function showInfoPopup(type) {
    const modal = document.getElementById('infoModal');
    const title = document.getElementById('infoModalTitle');
    const content = document.getElementById('infoModalContent');
    
    if(!modal || !title || !content) return;

    const data = POSTURE_METRIC_INFO[type];
    const _t = window.translateText || (s => s);

    if (data) {
        title.textContent = _t(data.title);
        content.textContent = _t(data.desc);
    } else {
        title.textContent = _t('Biyomekanik Metrik Bilgisi');
        content.textContent = _t('Bu alan için detaylı biyomekanik açıklama hazırlanmaktadır.');
    }
    
    modal.classList.remove('hidden');
}

// === SCOLIOMETER DESKTOP LOGIC ===
let scoliometerPollInterval = null;

async function generateScoliometerQR() {
    if(!currentPatientId) {
        alert("Lütfen önce bir hasta seçin veya profilini açın.");
        return;
    }
    const patientId = currentPatientId; // Assuming this exists globally, else use window.location logic
    if(!patientId) return;

    const btn = document.getElementById('btnGenerateQR');
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i> Oluşturuluyor...';
    btn.disabled = true;

    try {
        const res = await authFetch(`/api/scoliometer/token/${patientId}`, { method: 'POST' });
        if(res.ok) {
            const data = await res.json();
            
            // Generate QR Code with synchronized language
            let targetUrl = data.url;
            const currentAppLang = (typeof getCurrentLanguage === 'function') ? getCurrentLanguage() : (localStorage.getItem('cibody_lang') || 'tr');
            if (targetUrl && currentAppLang) {
                targetUrl += (targetUrl.includes('?') ? '&' : '?') + `lang=${encodeURIComponent(currentAppLang)}`;
            }

            const qrContainer = document.getElementById('scoliometerQR');
            qrContainer.innerHTML = '';
            new QRCode(qrContainer, {
                text: targetUrl,
                width: 192,
                height: 192,
                colorDark : "#4f46e5", // Indigo-600
                colorLight : "#f8fafc",
                correctLevel : QRCode.CorrectLevel.H
            });
            
            btn.innerHTML = '<i class="fa-solid fa-qrcode mr-2"></i> Yeni QR Kod Oluştur';
            btn.disabled = false;
            
            document.getElementById('scoliometerStatus').classList.remove('hidden');
            
            // Start polling for new data
            if(scoliometerPollInterval) clearInterval(scoliometerPollInterval);
            scoliometerPollInterval = setInterval(() => loadScoliometerHistory(patientId), 3000);
            
        }
    } catch (e) {
        console.error(e);
        btn.innerHTML = '<i class="fa-solid fa-qrcode mr-2"></i> QR Kod Oluştur';
        btn.disabled = false;
    }
}

async function loadScoliometerHistory(patientId) {
    if(!patientId) return;
    try {
        const res = await authFetch(`/api/scoliometer/patient/${patientId}`);
        if(res.ok) {
            const data = await res.json();
            const tbody = document.getElementById('scoliometerHistoryList');
            
            if(data.history.length === 0) {
                tbody.innerHTML = '<tr><td colspan="3" class="text-center py-8 text-slate-400">Henüz ölçüm bulunmuyor.</td></tr>';
            } else {
                tbody.innerHTML = '';
                data.history.forEach(row => {
                    let d = new Date(row.date).toLocaleString('tr-TR');
                    let tStr = row.thoracic !== null ? `<span class="bg-orange-100 text-orange-700 px-3 py-1 rounded-lg font-bold">${row.thoracic}&deg;</span>` : '-';
                    let lStr = row.lumbar !== null ? `<span class="bg-emerald-100 text-emerald-700 px-3 py-1 rounded-lg font-bold">${row.lumbar}&deg;</span>` : '-';
                    
                    tbody.innerHTML += `
                        <tr class="hover:bg-slate-50 transition-colors">
                            <td class="px-4 py-3 text-slate-600 font-medium">${d}</td>
                            <td class="px-4 py-3 text-center">${tStr}</td>
                            <td class="px-4 py-3 text-center">${lStr}</td>
                        </tr>
                    `;
                });
            }
        }
    } catch(e) { console.error(e); }
}

// ==========================================
// 3D FOOT SCAN (IPHONE TRUEDEPTH) DESKTOP LOGIC
// ==========================================
let footScanPollInterval = null;
let currentFootScanToken = null;

async function generateFootScanQR() {
    if(!currentPatientId) {
        alert("Lütfen önce bir hasta seçin veya profilini açın.");
        return;
    }
    const patientId = currentPatientId;
    const btn = document.getElementById('btnGenerateFootScanQR');
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin mr-2"></i> Oluşturuluyor...';
    btn.disabled = true;

    try {
        const res = await authFetch(`/api/foot_scan/token/${patientId}`, { method: 'POST' });
        if(res.ok) {
            const data = await res.json();
            currentFootScanToken = data.token;
            let targetUrl = data.url;

            const qrContainer = document.getElementById('footScanQR');
            qrContainer.innerHTML = '';
            new QRCode(qrContainer, {
                text: targetUrl,
                width: 192,
                height: 192,
                colorDark : "#059669", // Emerald-600
                colorLight : "#f8fafc",
                correctLevel : QRCode.CorrectLevel.H
            });

            btn.innerHTML = '<i class="fa-solid fa-rotate mr-2"></i> Yeni QR Üret';
            btn.disabled = false;
            
            const statusEl = document.getElementById('footScanStatus');
            if (statusEl) {
                statusEl.className = "mt-3 p-2 bg-slate-100 text-slate-700 rounded-xl text-xs font-semibold flex items-center border border-slate-200 w-fit mx-auto lg:mx-0";
                statusEl.innerHTML = '<i class="fa-solid fa-qrcode text-slate-500 mr-2"></i><span>iPhone uygulamasını açıp bu QR kodu okutun...</span>';
                statusEl.classList.remove('hidden');
            }

            // Polling başlat (2 saniyede bir telefondan eşleşme veya yükleme geldi mi kontrol et)
            if(footScanPollInterval) clearInterval(footScanPollInterval);
            footScanPollInterval = setInterval(() => checkFootScanUploadStatus(data.token, patientId), 2000);
        }
    } catch(e) {
        console.error("generateFootScanQR error:", e);
        btn.innerHTML = '<i class="fa-solid fa-rotate mr-2"></i> Yeni QR Üret';
        btn.disabled = false;
    }
}

async function checkFootScanUploadStatus(token, patientId) {
    if(!token) return;
    try {
        const res = await fetch(`/api/foot_scan/status/${token}`);
        if(res.ok) {
            const data = await res.json();
            const statusEl = document.getElementById('footScanStatus');

            // 1) Tarama tamamlandı ve yüklendi!
            if(data.scanned && data.measurement) {
                if(footScanPollInterval) {
                    clearInterval(footScanPollInterval);
                    footScanPollInterval = null;
                }
                if(statusEl) {
                    statusEl.className = "mt-3 p-2 bg-emerald-50 text-emerald-800 rounded-xl text-xs font-semibold flex items-center border border-emerald-200 w-fit mx-auto lg:mx-0";
                    statusEl.innerHTML = '<i class="fa-solid fa-check text-emerald-600 mr-2"></i><span>3D Lazer Taraması Başarıyla Alındı!</span>';
                    setTimeout(() => statusEl.classList.add('hidden'), 4000);
                }
                displayFootScanResult(data.measurement);
                loadFootScanHistory(patientId);
                return;
            }

            // 2) Henüz yükleme bitmedi ama iPhone kamerası QR kodu okuttu (gerçek eşleşme sağlandı!)
            if(data.paired) {
                if(statusEl) {
                    statusEl.className = "mt-3 p-2 bg-emerald-50 text-emerald-800 rounded-xl text-xs font-semibold flex items-center border border-emerald-200 w-fit mx-auto lg:mx-0";
                    statusEl.innerHTML = '<i class="fa-solid fa-circle-check text-emerald-600 mr-2"></i><span>iPhone ile eşleşildi! Tarama bekleniyor...</span>';
                }
            }
        }
    } catch(e) {
        console.error("checkFootScanUploadStatus error:", e);
    }
}

function toggleFootScanQR() {
    const col = document.getElementById('footScanQrCollapse');
    const btnText = document.getElementById('btnToggleFootScanQRText');
    if(!col) return;
    if(col.classList.contains('hidden')) {
        col.classList.remove('hidden');
        if (btnText) btnText.innerText = "QR Kodu Gizle";
        generateFootScanQR();
    } else {
        col.classList.add('hidden');
        if (btnText) btnText.innerText = "iPhone ile 3D Tara (QR Göster)";
        if(footScanPollInterval) {
            clearInterval(footScanPollInterval);
            footScanPollInterval = null;
        }
        const statusEl = document.getElementById('footScanStatus');
        if(statusEl) statusEl.classList.add('hidden');
    }
}

function displayFootScanResult(m) {
    if(!m) return;
    
    const rFile = m.right_foot_file || m.right_foot_stl;
    const lFile = m.left_foot_file || m.left_foot_stl;

    // Sağ ve Sol ayak için bağımsız sakla
    if(window.footDataStore) {
        if(m.arch_height_right || m.foot_length_right) {
            window.footDataStore.right.archHeight = m.arch_height_right || 18.8;
            window.footDataStore.right.footLength = m.foot_length_right || 266;
        }
        if(m.arch_height_left || m.foot_length_left) {
            window.footDataStore.left.archHeight = m.arch_height_left || 17.2;
            window.footDataStore.left.footLength = m.foot_length_left || 263;
        }
        if(rFile) {
            window.footDataStore.right.scanFileUrl = rFile;
        }
        if(lFile) {
            window.footDataStore.left.scanFileUrl = lFile;
        }

        // Eğer mevcut seçili tarafta dosya yok ama diğer tarafta varsa o tarafa otomatik geç
        if (!window.footDataStore[currentFootSide]?.scanFileUrl) {
            if (window.footDataStore.right?.scanFileUrl) {
                currentFootSide = 'right';
            } else if (window.footDataStore.left?.scanFileUrl) {
                currentFootSide = 'left';
            }
        }
    }
    
    if(typeof loadFootDataToUI === 'function') {
        loadFootDataToUI(currentFootSide);
    }
    
    // Eğer taranan gerçek dosya varsa doğrudan yükle, yoksa sahneyi temizle
    const fileUrl = window.footDataStore ? window.footDataStore[currentFootSide]?.scanFileUrl : null;
    if(fileUrl && typeof loadScannedFootFile === 'function') {
        loadScannedFootFile(fileUrl, currentFootSide);
    } else if(typeof clearFootViewer === 'function') {
        clearFootViewer();
    }

    if(typeof showToast === 'function') {
        showToast("Gerçek 3D Lazer Taraması Başarıyla Yüklendi!");
    }
}

async function deleteFootScan(measurementId) {
    if(!confirm("Bu 3D ayak tarama kaydını silmek istediğinizden emin misiniz?")) return;
    try {
        const res = await authFetch(`/api/foot_scan/${measurementId}`, { method: 'DELETE' });
        if(res.ok) {
            if(typeof showToast === 'function') showToast("3D Tarama kaydı başarıyla silindi.");
            if(typeof clearFootViewer === 'function') clearFootViewer();
            if(currentPatientId) loadFootScanHistory(currentPatientId);
        } else {
            alert("Silme işlemi başarısız oldu.");
        }
    } catch(e) {
        console.error("deleteFootScan error:", e);
        alert("Sunucuya bağlanılamadı.");
    }
}

async function loadFootScanHistory(patientId) {
    if(!patientId) return;
    try {
        const res = await authFetch(`/api/foot_scan/patient/${patientId}`);
        if(res.ok) {
            const data = await res.json();
            const tbody = document.getElementById('footScanHistoryList');
            if(!tbody) return;

            if(!data.scans || data.scans.length === 0) {
                tbody.innerHTML = '<tr><td colspan="4" class="text-center py-8 text-slate-400">Henüz 3D tarama kaydı bulunmuyor.</td></tr>';
                if(typeof clearFootViewer === 'function') clearFootViewer();
                return;
            }

            tbody.innerHTML = '';
            data.scans.forEach((row, idx) => {
                let d = row.date ? new Date(row.date).toLocaleString('tr-TR') : '-';
                let rArch = row.arch_height_right || 18.8;
                let rLen = row.foot_length_right || 266;
                let lArch = row.arch_height_left || 17.2;
                let lLen = row.foot_length_left || 263;

                let archStr = `<div class="text-xs font-mono font-bold"><span class="text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded">Sağ: ${rArch} mm</span> <span class="text-teal-700 bg-teal-50 px-2 py-0.5 rounded ml-1">Sol: ${lArch} mm</span></div>`;
                let lenStr = `<div class="text-xs font-mono text-slate-700 font-semibold">Sağ: ${rLen} mm | Sol: ${lLen} mm</div>`;

                let actionButtons = `
                    <div class="flex items-center justify-center gap-1.5">
                        <button onclick='displayFootScanResult(${JSON.stringify(row)})' class="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-emerald-400 text-xs font-bold rounded-xl transition-all shadow-xs flex items-center gap-1">
                            <i class="fa-solid fa-cube"></i> 3D İncele
                        </button>
                        <button onclick="deleteFootScan(${row.id})" class="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-600 rounded-xl transition-colors border border-rose-200 text-xs font-bold flex items-center gap-1" title="Taramayı Sil">
                            <i class="fa-solid fa-trash"></i> Sil
                        </button>
                    </div>
                `;

                tbody.innerHTML += `
                    <tr class="hover:bg-slate-50 transition-colors">
                        <td class="px-4 py-3 text-slate-600 font-medium text-xs">${d}</td>
                        <td class="px-4 py-3 text-center">${archStr}</td>
                        <td class="px-4 py-3 text-center">${lenStr}</td>
                        <td class="px-4 py-3 text-center">${actionButtons}</td>
                    </tr>
                `;
            });
        }
    } catch(e) {
        console.error("loadFootScanHistory error:", e);
    }
}



// ==========================================
// AI REPORT (FOOT ANALYSIS) LOGIC
// ==========================================

async function loadAiSelectDropdowns() {
    if(!currentPatientId) return;
    
    let selStat = document.getElementById('aiSelectStatic');
    let selGait = document.getElementById('aiSelectGait');
    let selBal = document.getElementById('aiSelectBalance');

    if(selStat) selStat.innerHTML = '<option value="">⏳ Yükleniyor...</option>';
    if(selGait) selGait.innerHTML = '<option value="">⏳ Yükleniyor...</option>';
    if(selBal) selBal.innerHTML = '<option value="">⏳ Yükleniyor...</option>';

    // Static Foot
    try {
        const res = await authFetch(`/api/static-foot/patient/${currentPatientId}`);
        if(res.ok) {
            const data = await res.json();
            const statics = data.map(d => d.session_data);
            if(selStat) {
                selStat.innerHTML = '<option value="">-- Analiz Seç --</option>';
                statics.forEach(s => {
                    let opt = document.createElement('option');
                    opt.value = s.id;
                    opt.textContent = new Date(s.date).toLocaleString('tr-TR');
                    selStat.appendChild(opt);
                });
            }
        } else if(selStat) { selStat.innerHTML = '<option value="">-- Analiz Seç --</option>'; }
    } catch(e) { console.error(e); if(selStat) selStat.innerHTML = '<option value="">-- Analiz Seç --</option>'; }
    
    // Dynamic Gait
    try {
        const res = await authFetch(`/api/gait/patient/${currentPatientId}`);
        if(res.ok) {
            const data = await res.json();
            const gaits = data.map(d => d.session_data);
            if(selGait) {
                selGait.innerHTML = '<option value="">-- Analiz Seç --</option>';
                gaits.forEach(g => {
                    let opt = document.createElement('option');
                    opt.value = g.id;
                    opt.textContent = new Date(g.timestamp || g.date).toLocaleString('tr-TR');
                    selGait.appendChild(opt);
                });
            }
        } else if(selGait) { selGait.innerHTML = '<option value="">-- Analiz Seç --</option>'; }
    } catch(e) { console.error(e); if(selGait) selGait.innerHTML = '<option value="">-- Analiz Seç --</option>'; }
    
    // Balance Test
    try {
        const res = await authFetch(`/api/balance/patient/${currentPatientId}`);
        if(res.ok) {
            const data = await res.json();
            const balances = data.map(d => d.session_data);
            if(selBal) {
                selBal.innerHTML = '<option value="">-- Analiz Seç --</option>';
                balances.forEach(b => {
                    let opt = document.createElement('option');
                    opt.value = b.id;
                    // b.date is already localized string (dd.mm.yyyy), new Date(b.date) returns Invalid Date!
                    opt.textContent = b.date.includes('.') ? b.date : new Date(b.date).toLocaleString('tr-TR');
                    selBal.appendChild(opt);
                });
            }
        } else if(selBal) { selBal.innerHTML = '<option value="">-- Analiz Seç --</option>'; }
    } catch(e) { console.error(e); if(selBal) selBal.innerHTML = '<option value="">-- Analiz Seç --</option>'; }
}

async function generateAiFootReport() {
    let statId = document.getElementById('aiSelectStatic').value;
    let gaitId = document.getElementById('aiSelectGait').value;
    let balId = document.getElementById('aiSelectBalance').value;
    
    if(!statId && !gaitId && !balId) {
        showToast("Lütfen rapora dahil edilecek en az bir analiz seçin!");
        return;
    }
    
    document.getElementById('aiFootResultSection').classList.add('hidden');
    document.getElementById('aiFootLoadingState').classList.remove('hidden');
    document.getElementById('btnGenerateAiFootReport').disabled = true;
    document.getElementById('btnGenerateAiFootReport').classList.add('opacity-50');
    
    // Gather data
    let staticData = null;
    if(statId && window.cachedStaticFootHistory) {
        let rec = window.cachedStaticFootHistory.find(x => x.id == statId);
        if(rec && rec.data) {
            let d = rec.data;
            staticData = {
                tarih: rec.date,
                sol_yuzde: d.lPct,
                sag_yuzde: d.rPct,
                on_yuzde: d.tPct,
                arka_yuzde: d.bPct,
                degerlendirme: d.lPct > d.rPct ? "Sol ayak daha fazla yük alıyor." : "Sağ ayak daha fazla yük alıyor."
            };
        }
    }
    
    let gaitData = null;
    if(gaitId && window.cachedGaitHistory) {
        let rec = window.cachedGaitHistory.find(x => x.id == gaitId);
        if(rec) {
            gaitData = {
                tarih: rec.timestamp || rec.date,
                toplam_adim: rec.steps ? rec.steps.length : 0,
                sol_adim_sayisi: rec.steps ? rec.steps.filter(s => s.type === 'L').length : 0,
                sag_adim_sayisi: rec.steps ? rec.steps.filter(s => s.type === 'R').length : 0
            };
        }
    }
    
    let balData = null;
    if(balId && window.cachedBalanceHistory) {
        let rec = window.cachedBalanceHistory.find(x => x.id == balId);
        if(rec && rec.session) {
            balData = {
                tarih: rec.date,
                cift_acik: rec.session.cift_acik ? { yol_cm: rec.session.cift_acik.pathCm, alan_cm2: rec.session.cift_acik.areaCm, hiz_cms: rec.session.cift_acik.velCm } : null,
                cift_kapali: rec.session.cift_kapali ? { yol_cm: rec.session.cift_kapali.pathCm, alan_cm2: rec.session.cift_kapali.areaCm, hiz_cms: rec.session.cift_kapali.velCm } : null,
                tek_sol: rec.session.tek_sol_acik ? { yol_cm: rec.session.tek_sol_acik.pathCm, alan_cm2: rec.session.tek_sol_acik.areaCm, hiz_cms: rec.session.tek_sol_acik.velCm } : null,
                tek_sag: rec.session.tek_sag_acik ? { yol_cm: rec.session.tek_sag_acik.pathCm, alan_cm2: rec.session.tek_sag_acik.areaCm, hiz_cms: rec.session.tek_sag_acik.velCm } : null,
            };
        }
    }
    
    try {
        const currentLang = (window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr');
        const resp = await authFetch('/api/ai/foot-report', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                static_data: staticData,
                gait_data: gaitData,
                balance_data: balData,
                lang: currentLang
            })
        });
        
        if(!resp.ok) {
            let errText = "Bilinmeyen hata";
            try { errText = await resp.text(); } catch(e) {}
            throw new Error(`Yapay zeka sunucusu yanıt vermedi. (${resp.status}): ${errText}`);
        }
        let data = await resp.json();
        if(data.error) throw new Error(data.error);
        
        // Parse markdown
        document.getElementById('aiFootReportContent').innerHTML = safeMarkdown(data.report);
        document.getElementById('aiFootLoadingState').classList.add('hidden');
        document.getElementById('aiFootResultSection').classList.remove('hidden');
        
    } catch(err) {
        alert("Hata: " + err.message);
        document.getElementById('aiFootLoadingState').classList.add('hidden');
    } finally {
        document.getElementById('btnGenerateAiFootReport').disabled = false;
        document.getElementById('btnGenerateAiFootReport').classList.remove('opacity-50');
    }
}

function downloadAiFootPdf() {
    const el = document.getElementById('aiFootReportContent');
    const opt = {
        margin:       10,
        filename:     'YapayZeka_Klinik_Rapor.pdf',
        image:        { type: 'jpeg', quality: 0.98 },
        html2canvas:  { scale: 2 },
        jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };
    const instance = html2pdf().set(opt).from(el);
    runPdf(instance, 'YapayZeka_Klinik_Rapor.pdf', "Yapay Zeka (AI) Destekli Biyomekanik Rapor").then(() => {
        showToast("Yapay Zeka PDF raporu indirildi.");
    });
}


// DUMMY PATIENT GENERATOR
// (Kaldırıldı: URL parametresiyle test hastası ekleyen hata ayıklama kodu)

// ORDERS LOGIC

function showTherapistOrders() {
    const user = getUser();
    if(user && (user.role === 'superadmin' || user.role === 'orthotist')) {
        showAdminOrders();
        return;
    }

    const dash = document.getElementById('dashboardView');
    const pat = document.getElementById('patientView');
    if(dash) dash.classList.add('hidden');
    if(pat) pat.classList.add('hidden');
    
    // Hide all extra tabs just in case
    ['postureTab', 'footTab', 'spineTab', 'scoliosisTab', 'scoliometerTab', 'xrayTab', 'simulationTab', 'gaitTab', 'balanceTab', 'aiReportTab', 'insoleTab', 'footScanTab'].forEach(t => { 
        const el = document.getElementById(t); 
        if(el) el.classList.add('hidden'); 
    });

    document.getElementById('adminOrdersView').classList.add('hidden');
    document.getElementById('therapistOrdersView').classList.remove('hidden');
    
    fetchTherapistOrders();
}

// PDF indirme için: seçili bir hasta ya da açık bir sipariş önizlemesi var mı?
window.hasReportPatient = function() {
    return !!currentPatientId || !!window._orderPreviewPatient;
};
// PDF dosya adı eki: hasta ID'si, önizlemede sipariş numarası
window.reportFileSuffix = function() {
    if (currentPatientId) return String(currentPatientId);
    if (window._orderPreviewPatient && window._orderPreviewPatient.orderId) return 'siparis_' + window._orderPreviewPatient.orderId;
    return 'hasta';
};

function showAdminOrders() {
    window._orderPreviewPatient = null;
    // Ortez uzmanı girişten doğrudan buraya gelir: giriş ekranı açık kalmasın
    const lv = document.getElementById('loginView');
    if (lv) lv.classList.add('hidden');
    const av =document.getElementById('adminView');
    if (av) av.classList.add('hidden');
    const appV = document.getElementById('appView');
    if (appV) appV.classList.remove('hidden');
    const dash = document.getElementById('dashboardView');
    const pat = document.getElementById('patientView');
    if(dash) dash.classList.add('hidden');
    if(pat) pat.classList.add('hidden');
    document.getElementById('therapistOrdersView').classList.add('hidden');
    document.getElementById('adminOrdersView').classList.remove('hidden');
    const npBtn = document.getElementById('navNewPatientBtn');
    if(npBtn) npBtn.classList.add('hidden');

    const user = getUser();
    const isOrth = !!(user && user.role === 'orthotist');
    const _t = (window.translateText || (s => s));
    const title = document.getElementById('adminOrdersTitle');
    if (title) title.textContent = isOrth ? _t('Tabanlık Siparişlerim') : _t('Süper Admin Sipariş Paneli');
    const backBtn = document.getElementById('adminOrdersBackBtn');
    if (backBtn) backBtn.classList.toggle('hidden', isOrth);
    const orthCol = document.getElementById('adminOrdersOrthCol');
    if (orthCol) orthCol.classList.toggle('hidden', isOrth);
    if (isOrth) {
        const navBack = document.getElementById('navBackBtn');
        if (navBack) navBack.classList.add('hidden');
        const navP = document.getElementById('navPatientName');
        if (navP) navP.classList.add('hidden');
        const navUserName = document.getElementById('navUserName');
        if (navUserName && user.name) navUserName.textContent = user.name;
    }
    fetchAdminOrders();
}

async function fetchTherapistOrders() {
    try {
        const res = await authFetch('/api/orders/therapist');
        const data = await res.json();
        const tbody = document.getElementById('therapistOrdersTableBody');
        tbody.innerHTML = '';
        const _t = (window.translateText || (s => s));
        if(data.length === 0) {
            tbody.innerHTML = `<tr><td colspan="4" class="text-center py-4 text-slate-500">${_t('Henüz siparişiniz bulunmamaktadır.')}</td></tr>`;
            return;
        }
        data.forEach(o => {
            const tr = document.createElement('tr');
            const dateStr = formatAppDate(o.created_at, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            const statusTrans = _t(o.status);
            tr.innerHTML = `
                <td class="py-3 px-4 text-sm font-medium text-slate-700">#${o.id}</td>
                <td class="py-3 px-4 text-sm font-bold text-slate-800">${escapeHtml(o.patient_name)}</td>
                <td class="py-3 px-4 text-sm text-slate-500">${dateStr}</td>
                <td class="py-3 px-4"><span class="px-2.5 py-1 rounded-full text-xs font-bold ${getStatusStyle(o.status)}">${statusTrans}</span></td>
            `;
            tbody.appendChild(tr);
        });
    } catch(err) { console.error(err); }
}

window._adminOrdersData = {};

async function fetchAdminOrders() {
    try {
        const res = await authFetch('/api/admin/orders');
        const data = await res.json();
        const tbody = document.getElementById('adminOrdersTableBody');
        tbody.innerHTML = '';
        window._adminOrdersData = {};
        const _t = (window.translateText || (s => s));
        const _u = getUser();
        const showOrth = !(_u && _u.role === 'orthotist'); // uzman kendi adını sütunda görmesin
        if(!res.ok || !Array.isArray(data)) {
            tbody.innerHTML = `<tr><td colspan="7" class="text-center py-4 text-red-500">${_t('Siparişler yüklenemedi.')}</td></tr>`;
            return;
        }
        if(data.length === 0) {
            tbody.innerHTML = `<tr><td colspan="7" class="text-center py-4 text-slate-500">${_t('Sipariş bulunamadı.')}</td></tr>`;
            return;
        }
        data.forEach(o => {
            // Veriyi global map'e sakla (HTML attribute olarak değil)
            window._adminOrdersData[o.id] = {
                static_data: o.static_data,
                gait_data: o.gait_data,
                balance_data: o.balance_data,
                patient: {
                    name: o.patient_name,
                    age: o.patient_age,
                    height: o.patient_height,
                    weight: o.patient_weight,
                    shoe_size: o.patient_shoe_size,
                    gender: o.patient_gender
                }
            };
            const tr = document.createElement('tr');
            const dateStr = formatAppDate(o.created_at, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            tr.innerHTML = `
                <td class="py-3 px-4 text-sm font-medium text-slate-700">#${o.id}</td>
                <td class="py-3 px-4 text-sm text-slate-600">${escapeHtml(o.therapist_name)}</td>
                ${showOrth ? `<td class="py-3 px-4 text-sm">${o.orthotist_name
                    ? `<span class="px-2 py-1 rounded-lg bg-amber-50 text-amber-700 text-xs font-bold">${escapeHtml(o.orthotist_name)}</span>`
                    : `<span class="text-xs text-slate-400">${_t('Atanmadı')}</span>`}</td>` : ''}
                <td class="py-3 px-4 text-sm font-bold text-slate-800">${escapeHtml(o.patient_name)}</td>
                <td class="py-3 px-4 text-sm text-slate-500">${dateStr}</td>
                <td class="py-3 px-4">
                    <select onchange="updateOrderStatus(${o.id}, this.value)" class="text-xs font-bold border border-slate-200 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-indigo-500">
                        <option value="Bekliyor" ${o.status==='Bekliyor'?'selected':''}>${_t('Bekliyor')}</option>
                        <option value="Tabanlık Baskısı Yapıldı" ${o.status==='Tabanlık Baskısı Yapıldı'?'selected':''}>${_t('Baskı Yapıldı')}</option>
                        <option value="Kargolandı" ${o.status==='Kargolandı'?'selected':''}>${_t('Kargolandı')}</option>
                        <option value="Tamamlandı" ${o.status==='Tamamlandı'?'selected':''}>${_t('Tamamlandı')}</option>
                        <option value="İptal" ${o.status==='İptal'?'selected':''}>${_t('İptal')}</option>
                    </select>
                </td>
                <td class="py-3 px-4 text-center">
                    <div class="flex flex-col gap-1 items-center">
                        ${o.static_data  ? `<button onclick="openOrderReport(${o.id},'static')"  class="text-xs bg-red-50 text-red-600 hover:bg-red-100 px-3 py-1.5 rounded-lg font-bold transition w-full">📊 ${_t('Statik Analiz')}</button>` : ''}
                        ${o.gait_data    ? `<button onclick="openOrderReport(${o.id},'gait')"    class="text-xs bg-emerald-50 text-emerald-600 hover:bg-emerald-100 px-3 py-1.5 rounded-lg font-bold transition w-full">🚶 ${_t('Yürüme Analizi')}</button>` : ''}
                        ${o.balance_data ? `<button onclick="openOrderReport(${o.id},'balance')" class="text-xs bg-indigo-50 text-indigo-600 hover:bg-indigo-100 px-3 py-1.5 rounded-lg font-bold transition w-full">⚖️ ${_t('Denge Testi')}</button>` : ''}
                        <button onclick="deleteOrder(${o.id})" class="text-xs bg-white border border-rose-200 text-rose-600 hover:bg-rose-600 hover:text-white px-3 py-1.5 rounded-lg font-bold transition w-full mt-1"><i class="fa-solid fa-trash-can mr-1"></i>${_t('Siparişi Sil')}</button>
                    </div>
                </td>
            `;
            tbody.appendChild(tr);
        });
    } catch(err) { console.error(err); }
}

function getStatusStyle(status) {
    if(status === 'Bekliyor') return 'bg-amber-100 text-amber-700';
    if(status === 'Tabanlık Baskısı Yapıldı') return 'bg-blue-100 text-blue-700';
    if(status === 'Kargolandı') return 'bg-indigo-100 text-indigo-700';
    if(status === 'Tamamlandı') return 'bg-emerald-100 text-emerald-700';
    if(status === 'İptal') return 'bg-rose-100 text-rose-700';
    return 'bg-slate-100 text-slate-700';
}

async function deleteOrder(orderId) {
    const _t = (window.translateText || (s => s));
    const o = (window._adminOrdersData || {})[orderId];
    const who = o && o.patient && o.patient.name ? ` (${o.patient.name})` : '';
    if (!confirm(`#${orderId}${who} ${_t('numaralı sipariş kalıcı olarak silinecek. Bu işlem geri alınamaz. Devam edilsin mi?')}`)) return;
    try {
        const res = await authFetch(`/api/admin/orders/${orderId}`, { method: 'DELETE' });
        if (!res.ok) {
            let msg = _t('Sipariş silinemedi.');
            try { const d = await res.json(); if (d && d.detail) msg = d.detail; } catch(e) {}
            alert(msg);
            return;
        }
        if (typeof showToast === 'function') showToast(_t('Sipariş silindi.'), 'success');
        fetchAdminOrders();
    } catch (err) {
        console.error(err);
        alert(_t('Sipariş silinemedi.'));
    }
}

async function updateOrderStatus(orderId, newStatus) {
    try {
        const res = await authFetch(`/api/admin/orders/${orderId}/status`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({status: newStatus})
        });
        if(res.ok) {
            showToast("Durum güncellendi.");
        } else {
            const errText = await res.text();
            showToast("Hata: " + errText);
        }
    } catch(err) { console.error(err); }
}


// Eski fonksiyon artık kullanılmıyor ama referanslar için bırakıldı
function openOrderReports(orderId) { openOrderReport(orderId, 'static'); }

function openOrderReport(orderId, type) {
    const orderData = window._adminOrdersData && window._adminOrdersData[orderId];
    if(!orderData) { alert("Sipariş verisi bulunamadı. Sayfayı yenileyin."); return; }

    let jsonStr = null;
    let tabId = '';
    
    if(type === 'static') {
        jsonStr = orderData.static_data;
        tabId = 'footTab';
    } else if(type === 'gait') {
        jsonStr = orderData.gait_data;
        tabId = 'gaitTab';
    } else if(type === 'balance') {
        jsonStr = orderData.balance_data;
        tabId = 'balanceTab';
    }

    if(!jsonStr) {
        alert("Bu analize ait veri bulunamadı.");
        return;
    }

    try {
        const obj = JSON.parse(jsonStr);
        obj.id = 'admin_preview'; // Force ID for history loaders

        // Önizlemede hasta seçili değil: bilgi kartı ve PDF'ler siparişin hastasını kullanır
        window._orderPreviewPatient = Object.assign({}, orderData.patient || {}, { orderId: orderId });

        // 1. Setup view (hide admin orders, show app patient view)
        document.getElementById('adminView').classList.add('hidden');
        document.getElementById('appView').classList.remove('hidden');
        document.getElementById('dashboardView').classList.add('hidden');
        const adminOrdersView = document.getElementById('adminOrdersView');
        if (adminOrdersView) adminOrdersView.classList.add('hidden');
        document.getElementById('patientView').classList.remove('hidden');
        
        // Hide all patient tabs, show target tab
        ['postureTab', 'footTab', 'spineTab', 'scoliosisTab', 'scoliometerTab', 'xrayTab', 'simulationTab', 'gaitTab', 'balanceTab', 'aiReportTab', 'insoleTab', 'footScanTab'].forEach(t => { 
            const el = document.getElementById(t);
            if (el) el.classList.add('hidden'); 
        });
        document.getElementById(tabId).classList.remove('hidden');

        // Hide top tab menus so admin only sees the selected analysis
        const btnFootTab = document.getElementById('btn_footTab');
        const btnPostureTab = document.getElementById('btn_postureTab');
        if(btnFootTab && btnFootTab.parentElement) btnFootTab.parentElement.classList.add('hidden');
        if(btnPostureTab && btnPostureTab.parentElement) btnPostureTab.parentElement.classList.add('hidden');

        // Hide "Analizi Başlat" / action buttons
        ['btnStartStaticFoot', 'btnStartGaitAnalysis', 'btnCompleteGaitAnalysis', 'btnStartBalance'].forEach(id => {
            const btn = document.getElementById(id);
            if(btn) btn.classList.add('hidden');
        });

        // Setup top navbar for "Preview Mode"
        const navBackBtn = document.getElementById('navBackBtn');
        const navPatientName = document.getElementById('navPatientName');
        document.getElementById('navNewPatientBtn').classList.add('hidden');
        
        navBackBtn.classList.remove('hidden');
        navBackBtn.innerHTML = '<i class="fa-solid fa-arrow-left mr-1"></i> Siparişlere Dön';
        navBackBtn.onclick = function() {
            window._orderPreviewPatient = null;
            // Restore back button
            navBackBtn.innerHTML = '<i class="fa-solid fa-arrow-left mr-1"></i> <span class="hidden md:inline">Tüm Kayıtlı Kişiler\'e Dön</span>';
            navBackBtn.onclick = function() { showDashboard(true); };
            
            // Restore tabs container
            if(btnFootTab && btnFootTab.parentElement) btnFootTab.parentElement.classList.remove('hidden');
            if(btnPostureTab && btnPostureTab.parentElement) btnPostureTab.parentElement.classList.remove('hidden');
            
            showAdminOrders();
        };

        // Görüntülenen sipariş için hasta adını yazalım
        navPatientName.classList.remove('hidden');
        const previewName = (orderData.patient && orderData.patient.name && orderData.patient.name !== '-') ? ` · ${escapeHtml(orderData.patient.name)}` : '';
        navPatientName.innerHTML = `<i class="fa-solid fa-eye text-indigo-500 mr-2"></i>Sipariş Önizleme${previewName}`;

        // 2. Inject into global caches and trigger load
        if(type === 'static') {
            window.cachedStaticFootHistory = [obj];
            if(typeof loadStaticFootHistory === 'function') loadStaticFootHistory('admin_preview');
            // Geçmiş select box'ını da gizleyelim veya devre dışı bırakalım
            const selectEl = document.getElementById('footHistorySelect');
            if(selectEl) {
                selectEl.innerHTML = '<option value="admin_preview">Sipariş Raporu (Salt Okunur)</option>';
                selectEl.value = 'admin_preview';
                selectEl.disabled = true;
            }
        } else if(type === 'gait') {
            window.cachedGaitHistory = [obj];
            if(typeof window.loadGaitHistory === 'function') window.loadGaitHistory('admin_preview');
            const selectEl = document.getElementById('gaitHistorySelect');
            if(selectEl) {
                selectEl.innerHTML = '<option value="admin_preview">Sipariş Raporu (Salt Okunur)</option>';
                selectEl.value = 'admin_preview';
                selectEl.disabled = true;
            }
        } else if(type === 'balance') {
            window.cachedBalanceHistory = [obj];
            if(typeof loadBalanceSessionHistory === 'function') loadBalanceSessionHistory('admin_preview');
            const selectEl = document.getElementById('balanceHistorySelect');
            if(selectEl) {
                selectEl.innerHTML = '<option value="admin_preview">Sipariş Raporu (Salt Okunur)</option>';
                selectEl.value = 'admin_preview';
                selectEl.disabled = true;
            }
        }
        
    } catch(e) {
        alert("Veri ayrıştırılamadı: " + e.message);
    }
}

// Tabanlık siparişi: doktorun listede gördüğü her analiz, seçenek değeriyle birebir eşlenir.
// Sipariş verisi başka bir önbellekten değil bu eşlemeden alınır; seçilen analiz neyse o gider.
window._insoleOptionData = { static: {}, gait: {}, balance: {} };
window._insoleOptionPatient = null;

function _insoleOptionLabel(d) {
    const raw = d && (d.date || d.timestamp);
    if (!raw) return '-';
    // Eski denge kayıtlarında tarih zaten yerel biçimde ("16.12.2026 15:46:00") saklanmış olabilir
    if (typeof raw === 'string' && raw.includes('.') && !raw.includes('T')) return raw;
    const dt = new Date(raw);
    return isNaN(dt) ? String(raw) : dt.toLocaleString('tr-TR');
}

async function _fillInsoleSelect(sel, kind, url, pid) {
    if (!sel) return;
    window._insoleOptionData[kind] = {};
    const empty = '<option value="">-- Analiz Seç --</option>';
    try {
        const res = await authFetch(url);
        // Yükleme sürerken başka hastaya geçildiyse bu sonucu kullanma
        if (currentPatientId != pid) return;
        sel.innerHTML = empty;
        if (!res.ok) return;
        const rows = await res.json();
        if (currentPatientId != pid) return;
        rows.forEach(row => {
            const d = row && row.session_data;
            if (!row || row.id === undefined || row.id === null || !d || typeof d !== 'object') return;
            // Anahtar sunucudaki kayıt numarası: her kayıtta var ve benzersiz
            const key = 'row_' + row.id;
            window._insoleOptionData[kind][key] = d;
            const opt = document.createElement('option');
            opt.value = key;
            opt.textContent = _insoleOptionLabel(d);
            sel.appendChild(opt);
        });
    } catch (e) {
        console.error(e);
        sel.innerHTML = empty;
    }
}

async function loadInsoleDropdowns() {
    if(!currentPatientId) return;
    const pid = currentPatientId;
    window._insoleOptionPatient = pid;

    const selStat = document.getElementById('insoleSelectStatic');
    const selGait = document.getElementById('insoleSelectGait');
    const selBal  = document.getElementById('insoleSelectBalance');

    [selStat, selGait, selBal].forEach(sel => { if (sel) sel.innerHTML = '<option value="">⏳ Yükleniyor...</option>'; });

    await Promise.all([
        _fillInsoleSelect(selStat, 'static',  `/api/static-foot/patient/${pid}`, pid),
        _fillInsoleSelect(selGait, 'gait',    `/api/gait/patient/${pid}`, pid),
        _fillInsoleSelect(selBal,  'balance', `/api/balance/patient/${pid}`, pid)
    ]);
    if (currentPatientId != pid) return;

    fetchPatientInsoleOrders();
}

async function fetchPatientInsoleOrders() {
    try {
        const res = await authFetch(`/api/orders/patient/${currentPatientId}`);
        const data = await res.json();
        const tbody = document.getElementById('patientOrdersTableBody');
        tbody.innerHTML = '';
        const _t = (window.translateText || (s => s));
        if(data.length === 0) {
            tbody.innerHTML = `<tr><td colspan="3" class="text-center py-4 text-slate-500">${_t('Bu hastaya ait sipariş bulunmamaktadır.')}</td></tr>`;
            return;
        }
        data.forEach(o => {
            const tr = document.createElement('tr');
            const dateStr = formatAppDate(o.created_at, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            const statusTrans = _t(o.status);
            tr.innerHTML = `
                <td class="py-3 px-4 font-medium text-slate-700">#${o.id}</td>
                <td class="py-3 px-4 text-slate-500">${dateStr}</td>
                <td class="py-3 px-4"><span class="px-2.5 py-1 rounded-full text-xs font-bold ${getStatusStyle(o.status)}">${statusTrans}</span></td>
            `;
            tbody.appendChild(tr);
        });
    } catch(err) { console.error(err); }
}

async function submitInsoleOrder() {
    if(!currentPatientId) return;
    
    const staticId  = document.getElementById('insoleSelectStatic').value;
    const gaitId    = document.getElementById('insoleSelectGait').value;
    const balanceId = document.getElementById('insoleSelectBalance').value;
    
    if(!staticId && !gaitId && !balanceId) {
        alert("Sipariş vermek için en az bir analiz seçmelisiniz.");
        return;
    }
    
    // Liste başka bir hastaya aitse (hasta değişti, liste yenilenmedi) sipariş verme
    if (window._insoleOptionPatient != currentPatientId) {
        alert("Analiz listesi güncel değil. Lütfen sayfayı yenileyip analizleri yeniden seçin.");
        return;
    }

    // Seçilen her analiz, listede gösterilen kaydın kendisi olmalı; bulunamazsa sipariş durdurulur
    const missing = [];
    const pickData = (kind, val, label) => {
        if (!val) return null;
        const d = window._insoleOptionData[kind] && window._insoleOptionData[kind][val];
        if (!d) { missing.push(label); return null; }
        return JSON.stringify(d);
    };
    const staticData  = pickData('static',  staticId,  'Statik Ayak');
    const gaitData    = pickData('gait',    gaitId,    'Dinamik Yürüme');
    const balanceData = pickData('balance', balanceId, 'Denge Testi');

    if (missing.length) {
        alert("Seçilen analiz bulunamadı: " + missing.join(', ') + ". Lütfen sayfayı yenileyip yeniden seçin.");
        return;
    }

    const btn = document.getElementById('btnSubmitInsoleOrder');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Gönderiliyor...';
    
    try {
        const res = await authFetch('/api/orders', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                patient_id: currentPatientId,
                static_data: staticData,
                gait_data: gaitData,
                balance_data: balanceData
            })
        });
        
        if(res.ok) {
            const out = await res.json().catch(() => ({}));
            showToast(out && out.orthotist_name
                ? "Tabanlık siparişi oluşturuldu ve " + out.orthotist_name + " uzmanına iletildi."
                : "Kişiye özel tabanlık siparişi başarıyla oluşturuldu.");
            fetchPatientInsoleOrders();
        } else {
            const errText = await res.text();
            alert("Sipariş hatası (" + res.status + "): " + errText);
        }
    } catch(err) {
        console.error(err);
        showToast("Sunucu bağlantı hatası.");
    } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> Sipariş Et';
    }
}

// ─────────────────────────────────────────────
//  i18n Dil Değişimi Dinleyicisi
// ─────────────────────────────────────────────
window.addEventListener('cibody:languageChanged', function(e) {
    if (typeof renderPatients === 'function' && Array.isArray(allPatients) && allPatients.length > 0) {
        renderPatients();
    }
    const dInfo = document.getElementById('detailInfo');
    if (dInfo && dInfo._tr_orig) {
        dInfo.innerText = window.translateText ? window.translateText(dInfo._tr_orig) : dInfo._tr_orig;
    }
    if (typeof updateAnalysisHistoryDropdown === 'function') {
        updateAnalysisHistoryDropdown();
    }
    if (typeof updatePostureReportDate === 'function') {
        updatePostureReportDate();
    }
    if (typeof refreshAllCanvases === 'function' && globalPostureState && (globalPostureState.front || globalPostureState.back || globalPostureState.left || globalPostureState.right)) {
        refreshAllCanvases();
    }
    if (typeof loadPrescribedExercises === 'function' && currentAnalysisId) {
        loadPrescribedExercises();
    } else if (typeof renderPrescribedTable === 'function' && Array.isArray(window.currentPrescribedData)) {
        renderPrescribedTable(window.currentPrescribedData);
    }
    if (typeof loadSpineHistory === 'function' && currentPatientId) {
        loadSpineHistory(currentPatientId, false);
    }
    if (typeof renderSpineResults === 'function' && currentSpineAnalysisId && Array.isArray(currentSpineHistory)) {
        const item = currentSpineHistory.find(x => x.id === currentSpineAnalysisId);
        if (item) renderSpineResults(item, currentSpineAnalysisId);
    }
    if (typeof fetchPatientInsoleOrders === 'function' && currentPatientId) {
        fetchPatientInsoleOrders();
    }
});

// X-Ray Ayna güvencesi: sekme herhangi bir yoldan gizlenirse (ör. hasta listesine dönüş) çerçeveyi kapat, kamera dursun
setInterval(() => {
    const f = document.getElementById('xrayFrame');
    if (f && f.dataset.src && f.offsetParent === null) { f.dataset.src = ''; f.src = 'about:blank'; }
}, 1500);
