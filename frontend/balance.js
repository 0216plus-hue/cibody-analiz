
function _t(s) {
    return (window.translateText ? window.translateText(s) : s);
}

let balanceWs = null;
let isBalanceRecording = false;
let balanceTimerInterval = null;
let balanceTimeLeft = 30;
let balanceChartInstances = {};

let activeTestType = 'cift_acik';
let currentBalanceSession = {
    cift_acik: null,
    cift_kapali: null,
    tek_sol_acik: null,
    tek_sag_acik: null
};

// Temp array during live recording
let balanceCopData = [];

function checkBalanceReportReady() {
    let btnRep = document.getElementById('btnViewBalanceReport');
    if (!btnRep) return;
    let hasAnyData = Object.values(currentBalanceSession).some(x => x !== null);
    if (hasAnyData) {
        btnRep.classList.remove('opacity-50', 'cursor-not-allowed');
    } else {
        btnRep.classList.add('opacity-50', 'cursor-not-allowed');
    }
}

function selectBalanceTest(type) {
    if (isBalanceRecording) return;
    activeTestType = type;
    
    // UI update for cards
    const types = ['cift_acik', 'cift_kapali', 'tek_sol_acik', 'tek_sag_acik'];
    types.forEach(t => {
        const card = document.getElementById('card_' + t);
        if(!card) return;
        if(t === activeTestType) {
            card.className = "test-card cursor-pointer border-2 border-indigo-500 bg-indigo-50 rounded-xl p-3 flex justify-between items-center transition-all";
            // if completed, keep the checkmark, else show arrow
            let icon = document.getElementById('icon_' + t);
            if(currentBalanceSession[t]) {
                icon.className = "fa-solid fa-circle-check text-emerald-500 text-lg";
            } else {
                icon.className = "fa-solid fa-chevron-right text-indigo-500";
            }
        } else {
            card.className = "test-card cursor-pointer border border-slate-200 hover:border-indigo-300 rounded-xl p-3 flex justify-between items-center transition-all";
            let icon = document.getElementById('icon_' + t);
            if(currentBalanceSession[t]) {
                icon.className = "fa-solid fa-circle-check text-emerald-500 text-lg";
            } else {
                icon.className = "fa-solid fa-circle border-2 border-slate-300 rounded-full w-4 h-4";
            }
        }
    });
}

const BALANCE_FRAME_SIZE = 2304;
let balanceBuffer = new Uint8Array(BALANCE_FRAME_SIZE * 4);
let balanceWriteIdx = 0;
let balanceLastProcessIdx = 0;

function startBalanceTest() {
    if (balanceWs) {
        try { balanceWs.close(); } catch(e) {}
        balanceWs = null;
    }
    
    balanceCopData = [];
    balanceWriteIdx = 0;
    balanceLastProcessIdx = 0;
    balanceBuffer.fill(0);
    window.lastBalanceStableRow = undefined;
    balanceTimeLeft = activeTestType.includes('tek') ? 15 : 30;
    
    // Rapor ekranındaysak, canlı test/kayıt ekranına geri dön
    const resultsSec = document.getElementById('balanceResultsSection');
    const recordingSec = document.getElementById('balanceRecordingSection');
    if (resultsSec) resultsSec.classList.add('hidden');
    if (recordingSec) recordingSec.classList.remove('hidden');

    const btnSave = document.getElementById('btnSaveBalance');
    if (btnSave) btnSave.classList.add('hidden');
    const btnPdf = document.getElementById('btnDownloadBalancePdf');
    if (btnPdf) btnPdf.classList.add('hidden');
    const btnCsv = document.getElementById('btnExportBalanceCsv');
    if (btnCsv) btnCsv.classList.add('hidden');
    
    document.getElementById('btnStartBalance').classList.add('hidden');
    document.getElementById('btnStopBalance').classList.remove('hidden');
    
    const statusBadge = document.getElementById('balanceLiveStatus');
    statusBadge.innerHTML = '<i class="fa-solid fa-circle text-red-500 animate-pulse"></i> CANLI';
    statusBadge.className = 'absolute top-4 left-4 bg-slate-800/80 text-white text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-2 border border-slate-600 z-10';
    
    const indicator = document.getElementById('balanceRecordingIndicator');
    if(indicator) indicator.classList.remove('hidden');
    
    const timerDisplay = document.getElementById('balanceTimerDisplay');
    timerDisplay.innerText = balanceTimeLeft;
    
    const balanceWsUrls = ["ws://127.0.0.1:8765", "ws://localhost:8765"];
    let balanceWsUrlIdx = 0;
    let isConnected = false;

    function connectBalanceSocket() {
        if (balanceWs) {
            try { balanceWs.close(); } catch(e) {}
            balanceWs = null;
        }
        let targetUrl = balanceWsUrls[balanceWsUrlIdx % balanceWsUrls.length];
        try {
            balanceWs = new WebSocket(targetUrl);
            balanceWs.binaryType = 'arraybuffer';

            balanceWs.onopen = () => { 
                isConnected = true;
                isBalanceRecording = true; 
                balanceTimerInterval = setInterval(() => {
                    balanceTimeLeft--;
                    timerDisplay.innerText = balanceTimeLeft;
                    if(balanceTimeLeft <= 0) {
                        completeBalanceTest();
                    }
                }, 1000);
            };
            
            balanceWs.onmessage = (event) => {
                if (!isBalanceRecording) return;
                let data = new Uint8Array(event.data);
                
                // 1) 3 plakalı (6912 bayt) doğrudan çerçeve
                if (data.length === 6912) {
                    let frame = data.slice(2304, 4608);
                    processBalanceFrame(frame);
                    return;
                }
                
                // 2) Tam 2304 baytlık tek kare geldiyse doğrudan işle
                if (data.length === BALANCE_FRAME_SIZE && balanceWriteIdx === balanceLastProcessIdx) {
                    processBalanceFrame(data);
                    return;
                }
                
                // 3) Bever Medical (192 bayt) veya parçalı akış: Buffer'a ekle ve akıllı satır kilitleme (Phase Lock) ile işle
                for (let i = 0; i < data.length; i++) {
                    balanceBuffer[balanceWriteIdx % balanceBuffer.length] = data[i];
                    balanceWriteIdx++;
                }

                if (balanceWriteIdx - balanceLastProcessIdx >= BALANCE_FRAME_SIZE) {
                    if (balanceWriteIdx >= BALANCE_FRAME_SIZE * 2) {
                        let tempFrame = new Uint8Array(BALANCE_FRAME_SIZE * 2);
                        let start = (balanceWriteIdx - (BALANCE_FRAME_SIZE * 2) + balanceBuffer.length) % balanceBuffer.length;
                        for (let j = 0; j < BALANCE_FRAME_SIZE * 2; j++) {
                            tempFrame[j] = balanceBuffer[(start + j) % balanceBuffer.length];
                        }

                        let rowSums = new Array(96).fill(0);
                        for(let r = 0; r < 96; r++) {
                            let sum = 0;
                            for(let c = 0; c < 48; c++) { sum += tempFrame[r * 48 + c]; }
                            rowSums[r] = sum;
                        }
                        let bestStartRow = 0;
                        let maxSum = -1;
                        for(let r = 0; r < 48; r++) {
                            let centerSum = 0;
                            for(let k = 14; k < 34; k++) { centerSum += rowSums[r + k]; }
                            if(centerSum > maxSum) { maxSum = centerSum; bestStartRow = r; }
                        }
                        if (typeof window.lastBalanceStableRow === 'undefined') window.lastBalanceStableRow = bestStartRow;
                        if (Math.abs(bestStartRow - window.lastBalanceStableRow) > 3 && Math.abs(bestStartRow - window.lastBalanceStableRow) < 45) {
                            window.lastBalanceStableRow = bestStartRow;
                        }

                        let readStart = window.lastBalanceStableRow * 48;
                        let alignedFrame = tempFrame.slice(readStart, readStart + BALANCE_FRAME_SIZE);
                        processBalanceFrame(alignedFrame);
                    } else {
                        let frame = new Uint8Array(BALANCE_FRAME_SIZE);
                        let start = (balanceWriteIdx - BALANCE_FRAME_SIZE + balanceBuffer.length) % balanceBuffer.length;
                        for (let j = 0; j < BALANCE_FRAME_SIZE; j++) {
                            frame[j] = balanceBuffer[(start + j) % balanceBuffer.length];
                        }
                        processBalanceFrame(frame);
                    }
                    balanceLastProcessIdx = balanceWriteIdx;
                }
            };
            
            balanceWs.onerror = () => {
                if (!isConnected && balanceWsUrlIdx < balanceWsUrls.length - 1) {
                    balanceWsUrlIdx++;
                    connectBalanceSocket();
                }
            };

            balanceWs.onclose = () => {
                if (!isConnected) {
                    if (balanceWsUrlIdx < balanceWsUrls.length - 1) {
                        balanceWsUrlIdx++;
                        connectBalanceSocket();
                    } else {
                        showToast("Sensör bağlantısı kurulamadı!");
                        stopBalanceTest();
                    }
                }
            };
        } catch(e) {
            if (balanceWsUrlIdx < balanceWsUrls.length - 1) {
                balanceWsUrlIdx++;
                connectBalanceSocket();
            } else {
                showToast("Sensör bağlantısı kurulamadı!");
                stopBalanceTest();
            }
        }
    }

    connectBalanceSocket();
}

function stopBalanceTest() {
    isBalanceRecording = false;
    if(balanceWs) balanceWs.close();
    if(balanceTimerInterval) clearInterval(balanceTimerInterval);
    
    document.getElementById('btnStopBalance').classList.add('hidden');
    document.getElementById('btnStartBalance').classList.remove('hidden');
    
    document.getElementById('balanceTimerDisplay').innerText = '--';
    const indicator = document.getElementById('balanceRecordingIndicator');
    if(indicator) indicator.classList.add('hidden');
    
    const statusBadge = document.getElementById('balanceLiveStatus');
    statusBadge.innerHTML = '<i class="fa-solid fa-bed text-slate-400"></i> Bekleniyor...';
    statusBadge.className = 'absolute top-4 left-4 bg-slate-800/80 text-white text-xs font-bold px-3 py-1.5 rounded-lg flex items-center gap-2 border border-slate-600 z-10';
    
    // Clear canvas
    let canvas = document.getElementById('balance_live_canvas');
    if(canvas) {
        let ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, canvas.width, canvas.height);
    }
}

function processBalanceFrame(frameData) {
    let canvas = document.getElementById('balance_live_canvas');
    if(!canvas) return;
    let ctx = canvas.getContext('2d');
    
    ctx.fillStyle = 'black';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    
    let wX = 0, wY = 0, totalP = 0;
    
    for (let i = 0; i < 2304; i++) {
        let val = frameData[i];
        if (val > 5) {
            let y = Math.floor(i / 48);
            let x = i % 48;
            let mirroredX = 47 - x;
            
            wX += mirroredX * val;
            wY += y * val;
            totalP += val;
            
            let cx = mirroredX * 10;
            let cy = y * 10;
            
            let grad = ctx.createRadialGradient(cx + 5, cy + 5, 1, cx + 5, cy + 5, 8);
            grad.addColorStop(0, `hsla(${(255 - val)}, 100%, 50%, 0.8)`);
            grad.addColorStop(1, 'transparent');
            ctx.fillStyle = grad;
            ctx.fillRect(cx, cy, 10, 10);
        }
    }
    
    if (totalP > 100) {
        let copX = wX / totalP;
        let copY = wY / totalP;
        
        let realX = copX * 10;
        let realY = copY * 10;
        
        let totalTime = activeTestType.includes('tek') ? 15 : 30;
        balanceCopData.push({ x: realX, y: realY, t: totalTime - balanceTimeLeft });
        
        // Draw COP
        ctx.beginPath();
        ctx.arc(copX * 10 + 5, copY * 10 + 5, 4, 0, 2*Math.PI);
        ctx.fillStyle = 'white';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'black';
        ctx.stroke();
        
        // Update DOM
        const lx = document.getElementById('liveCopX');
        const ly = document.getElementById('liveCopY');
        if(lx) lx.innerText = realX.toFixed(1);
        if(ly) ly.innerText = realY.toFixed(1);
    }
}

function completeBalanceTest() {
    stopBalanceTest();
    if(balanceCopData.length < 50) {
        showToast("Yeterli veri toplanamadı.");
        return;
    }
    
    // Save to session
    let metrics = calculateBalanceMetrics(balanceCopData, activeTestType);
    metrics.data = balanceCopData;
    currentBalanceSession[activeTestType] = metrics;
    
    // Update UI Card
    let icon = document.getElementById('icon_' + activeTestType);
    if(icon) {
        icon.className = "fa-solid fa-circle-check text-emerald-500 text-lg";
    }
    
    showToast("Test başarıyla kaydedildi. Diğer aşamalara geçebilirsiniz.");
    
    // Enable View Report button
    let btnRep = document.getElementById('btnViewBalanceReport');
    if(btnRep) {
        btnRep.classList.remove('opacity-50', 'cursor-not-allowed');
    }
    
    // Auto-advance
    if(activeTestType === 'cift_acik') selectBalanceTest('cift_kapali');
    else if(activeTestType === 'cift_kapali') selectBalanceTest('tek_sol_acik');
    else if(activeTestType === 'tek_sol_acik') selectBalanceTest('tek_sag_acik');
}

function calculateBalanceMetrics(data, testType) {
    if (data.length < 5) return null;
    
    // 1. Bilimsel Filtreleme (Moving Average / Noise Reduction)
    // Sensördeki mikro titreşimler (ADC gürültüsü) path uzunluğunu suni olarak artırır.
    // Düzeltmek için 5-frame moving average (Hareketli Ortalama) uyguluyoruz.
    let smoothedData = [];
    let window = 5;
    for(let i = 0; i < data.length; i++) {
        let start = Math.max(0, i - Math.floor(window/2));
        let end = Math.min(data.length - 1, i + Math.floor(window/2));
        let sumX = 0, sumY = 0;
        let count = end - start + 1;
        for(let j = start; j <= end; j++) {
            sumX += data[j].x;
            sumY += data[j].y;
        }
        smoothedData.push({
            x: sumX / count,
            y: sumY / count,
            t: data[i].t
        });
    }
    
    // 2. Metriklerin Hesaplanması (Sway Path)
    let pathLength = 0;
    let sumX = 0, sumY = 0;
    for(let i = 0; i < smoothedData.length; i++) {
        sumX += smoothedData[i].x;
        sumY += smoothedData[i].y;
        if(i > 0) {
            let dx = smoothedData[i].x - smoothedData[i-1].x;
            let dy = smoothedData[i].y - smoothedData[i-1].y;
            pathLength += Math.sqrt(dx*dx + dy*dy);
        }
    }
    
    let n = smoothedData.length;
    let meanX = sumX / n;
    let meanY = sumY / n;
    
    // 3. PCA (Principal Component Analysis) ile %95 Güven Elipsi (Confidence Ellipse)
    let c11 = 0, c22 = 0, c12 = 0;
    for(let i=0; i<n; i++) {
        let dx = smoothedData[i].x - meanX;
        let dy = smoothedData[i].y - meanY;
        c11 += dx*dx;
        c22 += dy*dy;
        c12 += dx*dy;
    }
    // Kovaryans Matrisi
    c11 /= (n-1);
    c22 /= (n-1);
    c12 /= (n-1);
    
    // Özdeğerler (Eigenvalues)
    let trace = c11 + c22;
    let det = c11*c22 - c12*c12;
    let root = Math.sqrt(Math.max(0, trace*trace - 4*det));
    let lambda1 = (trace + root) / 2;
    let lambda2 = (trace - root) / 2;
    
    // Chi-square değeri = 5.991 (2 Serbestlik Derecesi için %95 Güven Aralığı)
    let ellipseAreaMm = Math.PI * 5.991 * Math.sqrt(Math.max(0, lambda1 * lambda2));
    
    // Gerçek test süresine göre Hız (Speed)
    let duration = testType.includes('tek') ? 15.0 : 30.0;
    let meanVelMm = pathLength / duration;

    // 4. AP (Anteroposterior) ve ML (Mediolateral) Ayrık Dağılım ve RMS Analizi
    let minX = Infinity, maxX = -Infinity;
    let minY = Infinity, maxY = -Infinity;
    let sumSqX = 0, sumSqY = 0;
    
    for(let i = 0; i < n; i++) {
        let x = smoothedData[i].x;
        let y = smoothedData[i].y;
        if(x < minX) minX = x;
        if(x > maxX) maxX = x;
        if(y < minY) minY = y;
        if(y > maxY) maxY = y;
        
        let dx = x - meanX;
        let dy = y - meanY;
        sumSqX += dx * dx;
        sumSqY += dy * dy;
    }
    
    let rangeMlMm = (maxX > minX) ? (maxX - minX) : 0;
    let rangeApMm = (maxY > minY) ? (maxY - minY) : 0;
    let rmsMlMm = Math.sqrt(sumSqX / n);
    let rmsApMm = Math.sqrt(sumSqY / n);
    let samplingRateHz = n / duration;
    
    return {
        pathCm: pathLength / 10.0,
        velCm: meanVelMm / 10.0,
        areaCm: ellipseAreaMm / 100.0,
        duration: duration,
        nFrames: n,
        meanX: meanX,
        meanY: meanY,
        rangeMlMm: rangeMlMm,
        rangeApMm: rangeApMm,
        rmsMlMm: rmsMlMm,
        rmsApMm: rmsApMm,
        samplingRateHz: samplingRateHz,
        // Düzeltilmiş veriyi grafikler için saklıyoruz
        smoothedData: smoothedData
    };
}

function viewBalanceReport() {
    let hasAnyData = Object.values(currentBalanceSession).some(x => x !== null);
    if(!hasAnyData) {
        showToast("Lütfen önce en az bir test aşamasını tamamlayın.");
        return;
    }
    
    document.getElementById('balanceRecordingSection').classList.add('hidden');
    document.getElementById('balanceResultsSection').classList.remove('hidden');
    
    if(typeof window.updatePatientInfoBanner === 'function') {
        window.updatePatientInfoBanner('balancePatientBanner', new Date());
    }

    document.getElementById('btnSaveBalance').classList.remove('hidden');
    document.getElementById('btnDownloadBalancePdf').classList.remove('hidden');
    
    const btnCsv = document.getElementById('btnExportBalanceCsv');
    if(btnCsv) btnCsv.classList.remove('hidden');
    
    renderMasterTable();
    
    // Render detailed charts and reference tables for all completed tests
    renderAllTestDetails();
}

function renderRombergCard() {
    let container = document.getElementById('balanceRombergCardContainer');
    if(!container) return;
    
    let openTest = currentBalanceSession.cift_acik;
    let closedTest = currentBalanceSession.cift_kapali;
    
    if(!openTest || !closedTest) {
        container.innerHTML = '';
        return;
    }
    
    let rqArea = (openTest.areaCm > 0) ? (closedTest.areaCm / openTest.areaCm) : 1.0;
    let rqPath = (openTest.pathCm > 0) ? (closedTest.pathCm / openTest.pathCm) : 1.0;
    
    let statusText = "";
    let statusClass = "";
    let statusDesc = "";
    let statusIcon = "";
    
    if(rqArea <= 1.0) {
        statusText = _t("Mükemmel Postüral Stabilite");
        statusClass = "bg-emerald-50 border-emerald-200 text-emerald-800";
        statusIcon = "fa-circle-check text-emerald-600";
        statusDesc = _t("Gözler kapalıyken salınım alanında artış gözlenmemiştir. Proprioseptif ve vestibüler sistem son derece etkindir.");
    } else if(rqArea <= 2.5) {
        statusText = _t("Normal Fizyolojik Denge");
        statusClass = "bg-emerald-50 border-emerald-200 text-emerald-800";
        statusIcon = "fa-circle-check text-emerald-600";
        statusDesc = _t("Görsel girdi kesildiğinde salınım doğal fizyolojik sınırlar dahilinde hafif artış göstermiştir (Beklenen klinik aralık: 1.0 - 2.5).");
    } else if(rqArea <= 3.5) {
        statusText = _t("Hafif Görsel Bağımlılık (Dikkat)");
        statusClass = "bg-amber-50 border-amber-200 text-amber-800";
        statusIcon = "fa-triangle-exclamation text-amber-600";
        statusDesc = _t("Gözlerin kapatılmasıyla salınım alanı 2.5 katın üzerine çıkmıştır. Somatosensöriyel / proprioseptif girdi desteğine ihtiyaç duyulabilir.");
    } else {
        statusText = _t("Yüksek Romberg Skoru (Duyusal Ataksi Riski)");
        statusClass = "bg-rose-50 border-rose-200 text-rose-800";
        statusIcon = "fa-circle-exclamation text-rose-600";
        statusDesc = _t("Gözler kapatıldığında postüral salınım 3.5 katın üzerinde dramatik artış göstermiştir. Nörolojik veya derin duyu (proprioseptif/vestibüler) değerlendirmesi önerilir.");
    }
    
    container.innerHTML = `
    <div class="balance-romberg-card p-5 rounded-2xl border-2 shadow-sm mb-4 ${statusClass} transition-all">
        <div class="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 border-b border-current/20 pb-3 mb-3">
            <div class="flex items-center gap-3">
                <i class="fa-solid ${statusIcon} text-2xl"></i>
                <div>
                    <h3 class="text-base font-black tracking-wide uppercase flex items-center gap-2">
                        <span>Romberg Endeksi (Romberg Quotient - RQ)</span>
                        <button type="button" onclick="showInfoPopup('balance_romberg')" class="opacity-70 hover:opacity-100 transition-opacity cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                            <i class="fa-solid fa-circle-info text-xs"></i>
                        </button>
                    </h3>
                    <p class="text-xs opacity-90">${_t('Göz Kapalı / Göz Açık postüral stabilite oranı analizi (Altın Standart)')}</p>
                </div>
            </div>
            <div class="flex items-center gap-4">
                <div class="bg-white/80 backdrop-blur px-3 py-1.5 rounded-xl border border-current/20 text-center">
                    <span class="block text-[10px] font-bold uppercase opacity-75">${_t('Alan Oranı (RQ Alan)')}</span>
                    <span class="text-lg font-black font-mono">${rqArea.toFixed(2)}</span>
                </div>
                <div class="bg-white/80 backdrop-blur px-3 py-1.5 rounded-xl border border-current/20 text-center">
                    <span class="block text-[10px] font-bold uppercase opacity-75">${_t('Yol Oranı (RQ Yol)')}</span>
                    <span class="text-lg font-black font-mono">${rqPath.toFixed(2)}</span>
                </div>
            </div>
        </div>
        <div class="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-xs">
            <div class="flex items-center gap-2">
                <span class="font-bold underline">${statusText}:</span>
                <span>${statusDesc}</span>
            </div>
            <span class="text-[11px] font-mono opacity-80 whitespace-nowrap bg-white/60 px-2 py-0.5 rounded">${_t('Normal Referans: 1.00 - 2.50')}</span>
        </div>
    </div>
    `;
}

function renderMasterTable() {
    renderRombergCard();
    let tbody = document.getElementById('masterResultsTableBody');
    if(!tbody) return;
    tbody.innerHTML = '';
    
    const types = [
        {k: 'cift_acik', l: 'Çift Ayak (Açık)'},
        {k: 'cift_kapali', l: 'Çift Ayak (Kapalı)'},
        {k: 'tek_sol_acik', l: 'Tek Ayak Sol'},
        {k: 'tek_sag_acik', l: 'Tek Ayak Sağ'}
    ];
    
    types.forEach(t => {
        let m = currentBalanceSession[t.k];
        if(!m) return;
        
        let pathS = getStatusColor(m.pathCm, t.k.includes('tek') ? 100 : 40, t.k.includes('tek') ? 180 : 70);
        let areaS = getStatusColor(m.areaCm, t.k.includes('tek') ? 20 : 4, t.k.includes('tek') ? 40 : 8);
        let velS = getStatusColor(m.velCm, t.k.includes('tek') ? 5.0 : 1.2, t.k.includes('tek') ? 8.0 : 2.0);
        
        // For Double Leg Closed, we don't have hard reference limits in UI but we'll leave it neutral or use open ones.
        if(t.k === 'cift_kapali') { pathS = 'text-slate-700'; areaS = 'text-slate-700'; velS = 'text-slate-700'; }
        
        tbody.innerHTML += `
            <tr class="hover:bg-slate-50">
                <td class="px-4 py-3 font-bold text-slate-800">${_t(t.l)}</td>
                <td class="px-4 py-3">${m.duration.toFixed(1)}</td>
                <td class="px-4 py-3 font-mono ${pathS}">${m.pathCm.toFixed(2)}</td>
                <td class="px-4 py-3 font-mono ${areaS}">${m.areaCm.toFixed(2)}</td>
                <td class="px-4 py-3 font-mono ${velS}">${m.velCm.toFixed(2)}</td>
                <td class="px-4 py-3 text-emerald-600 font-bold">${_t('Optimal')}</td>
            </tr>
        `;
        
        // Unhide tab button for charts
        let tb = document.getElementById('tab_btn_' + t.k);
        if(tb) tb.classList.remove('hidden');
    });
}

function getStatusColor(val, good, med) {
    if(val < good) return "text-emerald-600";
    if(val <= med) return "text-amber-500";
    return "text-rose-600";
}

function renderAllTestDetails() {
    let container = document.getElementById('balanceAllTestsDetails');
    if(!container) return;
    container.innerHTML = ''; // clear
    
    const types = [
        {k: 'cift_acik', l: 'Çift Ayak (Göz Açık)'},
        {k: 'cift_kapali', l: 'Çift Ayak (Göz Kapalı)'},
        {k: 'tek_sol_acik', l: 'Tek Ayak Sol (Göz Açık)'},
        {k: 'tek_sag_acik', l: 'Tek Ayak Sağ (Göz Açık)'}
    ];
    
    let renderedCount = 0;
    types.forEach(t => {
        let m = currentBalanceSession[t.k];
        if(!m) return;
        
        // Birden fazla test varsa sonraki testleri yeni sayfadan başlat (tek test varsa tek sayfa kalır)
        if (renderedCount > 0) {
            let breakDiv = document.createElement('div');
            breakDiv.className = "balance-pdf-break";
            container.appendChild(breakDiv);
        }
        renderedCount++;
        
        let section = document.createElement('div');
        section.className = "balance-test-section flex flex-col gap-6 avoid-break bg-slate-50 p-6 rounded-2xl border-2 border-slate-200 mb-8";
        
        // Header
        let header = document.createElement('h2');
        header.className = "text-xl font-black text-indigo-700 border-b-2 border-indigo-200 pb-2 mb-2";
        header.innerHTML = `<i class="fa-solid fa-shoe-prints mr-2"></i><span>${_t(t.l)}</span> - <span>${_t('Detaylı Analiz')}</span>`;
        section.appendChild(header);
        
        // Reference Table
        if(t.k !== 'cift_kapali') {
            let isSingle = t.k.includes('tek');
            let pathGood = isSingle ? 100 : 40;
            let pathMed = isSingle ? 180 : 70;
            let areaGood = isSingle ? 20 : 4;
            let areaMed = isSingle ? 40 : 8;
            let velGood = isSingle ? 5.0 : 1.2;
            let velMed = isSingle ? 8.0 : 2.0;
            let mlGood = isSingle ? 25 : 15;
            let mlMed = isSingle ? 40 : 25;
            let apGood = isSingle ? 30 : 20;
            let apMed = isSingle ? 50 : 35;
            let rmsGood = isSingle ? 8 : 5;
            let rmsMed = isSingle ? 15 : 10;
            
            const getStatus = (val, good, med) => {
                if(val < good) return { text: _t("İyi"), color: "bg-emerald-100 text-emerald-800" };
                if(val <= med) return { text: _t("Orta"), color: "bg-amber-100 text-amber-800" };
                return { text: _t("Yüksek"), color: "bg-rose-100 text-rose-800" };
            };
            
            let pathS = getStatus(m.pathCm, pathGood, pathMed);
            let areaS = getStatus(m.areaCm, areaGood, areaMed);
            let velS = getStatus(m.velCm, velGood, velMed);
            let mlVal = m.rangeMlMm || 0;
            let apVal = m.rangeApMm || 0;
            let rmsMaxVal = Math.max(m.rmsApMm || 0, m.rmsMlMm || 0);
            let mlS = getStatus(mlVal, mlGood, mlMed);
            let apS = getStatus(apVal, apGood, apMed);
            let rmsS = getStatus(rmsMaxVal, rmsGood, rmsMed);
            
            let refHTML = `
            <div class="balance-ref-card bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
                <h3 class="text-sm font-bold text-slate-700 mb-3 border-b pb-2 flex items-center">
                    <i class="fa-solid fa-table-list mr-2 text-indigo-500"></i>
                    <span>${_t('Referans Aralıkları ile Karşılaştırma')}</span>
                    <button type="button" onclick="showInfoPopup('balance_ref_table')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1.5 cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                        <i class="fa-solid fa-circle-info text-xs"></i>
                    </button>
                </h3>
                <div class="overflow-x-auto">
                    <table class="w-full text-sm text-left text-slate-600">
                        <thead class="bg-slate-50 text-slate-700 uppercase text-xs font-bold border-b">
                            <tr>
                                <th class="px-4 py-2">${_t('Metrik')}</th>
                                <th class="px-4 py-2 text-emerald-600">${_t('İyi')}</th>
                                <th class="px-4 py-2 text-amber-500">${_t('Orta')}</th>
                                <th class="px-4 py-2 text-rose-500">${_t('Yüksek (Risk)')}</th>
                                <th class="px-4 py-2 bg-indigo-50 text-indigo-900 border-l">${_t('Sizin Değeriniz')}</th>
                            </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2 font-medium flex items-center">
                                    <span>${_t('Yol Uzunluğu (cm)')}</span>
                                    <button type="button" onclick="showInfoPopup('balance_path')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1.5 cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                                        <i class="fa-solid fa-circle-info text-xs"></i>
                                    </button>
                                </td>
                                <td class="px-4 py-2"><${pathGood}</td>
                                <td class="px-4 py-2">${pathGood}-${pathMed}</td>
                                <td class="px-4 py-2">>${pathMed}</td>
                                <td class="px-4 py-2 border-l font-bold ${pathS.color}">${m.pathCm.toFixed(2)} (${pathS.text})</td>
                            </tr>
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2 font-medium flex items-center">
                                    <span>${_t('Sallantı Alanı (cm²)')}</span>
                                    <button type="button" onclick="showInfoPopup('balance_sway_area')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1.5 cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                                        <i class="fa-solid fa-circle-info text-xs"></i>
                                    </button>
                                </td>
                                <td class="px-4 py-2"><${areaGood}</td>
                                <td class="px-4 py-2">${areaGood}-${areaMed}</td>
                                <td class="px-4 py-2">>${areaMed}</td>
                                <td class="px-4 py-2 border-l font-bold ${areaS.color}">${m.areaCm.toFixed(2)} (${areaS.text})</td>
                            </tr>
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2 font-medium flex items-center">
                                    <span>${_t('COP Hızı (cm/s)')}</span>
                                    <button type="button" onclick="showInfoPopup('balance_velocity')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1.5 cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                                        <i class="fa-solid fa-circle-info text-xs"></i>
                                    </button>
                                </td>
                                <td class="px-4 py-2"><${velGood.toFixed(1)}</td>
                                <td class="px-4 py-2">${velGood.toFixed(1)}-${velMed.toFixed(1)}</td>
                                <td class="px-4 py-2">>${velMed.toFixed(1)}</td>
                                <td class="px-4 py-2 border-l font-bold ${velS.color}">${m.velCm.toFixed(2)} (${velS.text})</td>
                            </tr>
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2 font-medium flex items-center">
                                    <span>${_t('ML Salınım Genliği (mm)')}</span>
                                    <span class="text-[10px] text-slate-400 ml-1">(${_t('Sağ-Sol Range')})</span>
                                    <button type="button" onclick="showInfoPopup('balance_ml_range')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1.5 cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                                        <i class="fa-solid fa-circle-info text-xs"></i>
                                    </button>
                                </td>
                                <td class="px-4 py-2">&lt;${mlGood}</td>
                                <td class="px-4 py-2">${mlGood}-${mlMed}</td>
                                <td class="px-4 py-2">&gt;${mlMed}</td>
                                <td class="px-4 py-2 border-l font-bold ${m.rangeMlMm != null ? mlS.color : 'text-slate-800'}">${m.rangeMlMm != null ? `${m.rangeMlMm.toFixed(1)} mm (${mlS.text})` : '-'}</td>
                            </tr>
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2 font-medium flex items-center">
                                    <span>${_t('AP Salınım Genliği (mm)')}</span>
                                    <span class="text-[10px] text-slate-400 ml-1">(${_t('Ön-Arka Range')})</span>
                                    <button type="button" onclick="showInfoPopup('balance_ap_range')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1.5 cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                                        <i class="fa-solid fa-circle-info text-xs"></i>
                                    </button>
                                </td>
                                <td class="px-4 py-2">&lt;${apGood}</td>
                                <td class="px-4 py-2">${apGood}-${apMed}</td>
                                <td class="px-4 py-2">&gt;${apMed}</td>
                                <td class="px-4 py-2 border-l font-bold ${m.rangeApMm != null ? apS.color : 'text-slate-800'}">${m.rangeApMm != null ? `${m.rangeApMm.toFixed(1)} mm (${apS.text})` : '-'}</td>
                            </tr>
                            <tr class="hover:bg-slate-50">
                                <td class="px-4 py-2 font-medium flex items-center">
                                    <span>${_t('RMS Salınım (AP / ML)')}</span>
                                    <span class="text-[10px] text-slate-400 ml-1">(${_t('Kök Ortalama Kare')})</span>
                                    <button type="button" onclick="showInfoPopup('balance_rms_sway')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1.5 cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                                        <i class="fa-solid fa-circle-info text-xs"></i>
                                    </button>
                                </td>
                                <td class="px-4 py-2">&lt;${rmsGood}</td>
                                <td class="px-4 py-2">${rmsGood}-${rmsMed}</td>
                                <td class="px-4 py-2">&gt;${rmsMed}</td>
                                <td class="px-4 py-2 border-l font-bold ${(m.rmsApMm != null || m.rmsMlMm != null) ? rmsS.color : 'text-indigo-700'}">${m.rmsApMm != null ? m.rmsApMm.toFixed(1) : '-'} / ${m.rmsMlMm != null ? m.rmsMlMm.toFixed(1) : '-'} mm ${(m.rmsApMm != null || m.rmsMlMm != null) ? `(${rmsS.text})` : ''}</td>
                            </tr>
                            <tr class="hover:bg-slate-50 text-xs text-slate-500">
                                <td class="px-4 py-2 font-medium flex items-center gap-1">
                                    <i class="fa-solid fa-microchip text-slate-400"></i>
                                    <span>${_t('Örnekleme Frekansı')}</span>
                                    <button type="button" onclick="showInfoPopup('balance_sampling_rate')" class="text-slate-400 hover:text-indigo-600 transition-colors ml-1 cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                                        <i class="fa-solid fa-circle-info text-xs"></i>
                                    </button>
                                </td>
                                <td class="px-4 py-2" colspan="3">${_t('Aktif Sensör: 48x48 (480x480 mm)')}</td>
                                <td class="px-4 py-2 border-l font-mono font-bold text-slate-800">${m.samplingRateHz ? m.samplingRateHz.toFixed(1) : '25.0'} Hz</td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </div>`;
            section.innerHTML += refHTML;
        } else {
            // For cift kapali, we don't have hard references, just a note.
            section.innerHTML += `
            <div class="balance-ref-card bg-amber-50 p-4 rounded-xl border border-amber-200 text-amber-800 text-sm flex items-center justify-between">
                <div>
                    <i class="fa-solid fa-circle-info mr-2"></i> ${_t('Göz Kapalı testlerde Romberg Endeksi hesabı için Göz Açık test verileriyle kıyaslama yapılır. Sabit referans değerleri bulunmamaktadır.')}
                </div>
                <button type="button" onclick="showInfoPopup('balance_romberg')" class="text-amber-700 hover:text-amber-900 font-bold underline text-xs ml-3 whitespace-nowrap cursor-pointer" data-html2canvas-ignore="true">
                    Romberg Nedir?
                </button>
            </div>`;
        }
        
        // Canvas Container
        let chartHTML = `
        <div class="balance-charts-row grid grid-cols-1 lg:grid-cols-2 gap-6 w-full mt-2">
            <div class="balance-scatter-box bg-white p-5 rounded-xl border border-slate-200 shadow-sm w-full">
                <h3 class="text-sm font-bold text-slate-700 mb-4 border-b pb-2 flex items-center justify-between">
                    <span>${_t('Statokinezigram (COP Yörüngesi)')}</span>
                    <button type="button" onclick="showInfoPopup('balance_statokinesigram')" class="text-slate-400 hover:text-indigo-600 transition-colors cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                        <i class="fa-solid fa-circle-info text-xs"></i>
                    </button>
                </h3>
                <div class="balance-scatter-canvas-container" style="position: relative; height:300px;">
                    <canvas id="scatter_${t.k}"></canvas>
                </div>
            </div>
            <div class="balance-stabilo-box bg-white p-5 rounded-xl border border-slate-200 shadow-sm w-full flex flex-col gap-4">
                <div>
                    <h3 class="text-sm font-bold text-slate-700 mb-2 border-b pb-2 flex items-center justify-between">
                        <span>${_t('Stabilogram X (ML)')}</span>
                        <button type="button" onclick="showInfoPopup('balance_stabilogram')" class="text-slate-400 hover:text-indigo-600 transition-colors cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                            <i class="fa-solid fa-circle-info text-xs"></i>
                        </button>
                    </h3>
                    <div class="balance-line-canvas-container" style="position: relative; height:120px;">
                        <canvas id="xline_${t.k}"></canvas>
                    </div>
                </div>
                <div>
                    <h3 class="text-sm font-bold text-slate-700 mb-2 border-b pb-2 flex items-center justify-between">
                        <span>${_t('Stabilogram Y (AP)')}</span>
                        <button type="button" onclick="showInfoPopup('balance_stabilogram')" class="text-slate-400 hover:text-indigo-600 transition-colors cursor-pointer" data-html2canvas-ignore="true" title="Bilgi">
                            <i class="fa-solid fa-circle-info text-xs"></i>
                        </button>
                    </h3>
                    <div class="balance-line-canvas-container" style="position: relative; height:120px;">
                        <canvas id="yline_${t.k}"></canvas>
                    </div>
                </div>
            </div>
        </div>`;
        section.innerHTML += chartHTML;
        container.appendChild(section);
        
        // Now draw charts
        drawChartsForSection(t.k, m);
    });
}

function drawChartsForSection(k, m) {
    let data = m.smoothedData || m.data;
    let meanX = m.meanX;
    let meanY = m.meanY;
    
    let scatterData = [];
    let xData = [];
    let yData = [];
    let labels = [];
    
    for(let i=0; i<data.length; i++) {
        let sx = data[i].x - meanX;
        let sy = data[i].y - meanY;
        scatterData.push({x: sx, y: sy});
        xData.push(sx);
        yData.push(sy);
        labels.push('');
    }

    if (!window.balanceChartInstances) {
        window.balanceChartInstances = {};
    }
    
    const scatterCanvas = document.getElementById('scatter_' + k);
    if (scatterCanvas) {
        if (window.balanceChartInstances['scatter_' + k]) {
            try { window.balanceChartInstances['scatter_' + k].destroy(); } catch(e) {}
        }
        window.balanceChartInstances['scatter_' + k] = new Chart(scatterCanvas, {
            type: 'scatter',
            data: {
                datasets: [{
                    label: 'COP Path',
                    data: scatterData,
                    backgroundColor: 'rgba(79, 70, 229, 0.5)',
                    borderColor: 'rgba(79, 70, 229, 0.8)',
                    showLine: true,
                    borderWidth: 1.5,
                    pointRadius: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: { enabled: true }
                },
                scales: {
                    x: {
                        title: { display: true, text: 'ML (mm)', font: { size: 10 } },
                        ticks: { font: { size: 9 } }
                    },
                    y: {
                        title: { display: true, text: 'AP (mm)', font: { size: 10 } },
                        ticks: { font: { size: 9 } }
                    }
                }
            }
        });
    }
    
    const xCanvas = document.getElementById('xline_' + k);
    if (xCanvas) {
        if (window.balanceChartInstances['xline_' + k]) {
            try { window.balanceChartInstances['xline_' + k].destroy(); } catch(e) {}
        }
        window.balanceChartInstances['xline_' + k] = new Chart(xCanvas, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [{
                    label: 'X (ML)',
                    data: xData,
                    borderColor: '#10b981',
                    borderWidth: 1.5,
                    pointRadius: 0,
                    tension: 0.1
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: { enabled: true }
                },
                scales: {
                    x: { display: false },
                    y: { ticks: { font: { size: 8 } } }
                }
            }
        });
    }
    
    const yCanvas = document.getElementById('yline_' + k);
    if (yCanvas) {
        if (window.balanceChartInstances['yline_' + k]) {
            try { window.balanceChartInstances['yline_' + k].destroy(); } catch(e) {}
        }
        window.balanceChartInstances['yline_' + k] = new Chart(yCanvas, {
            type: 'line',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Y (AP)',
                    data: yData,
                    borderColor: '#f59e0b',
                    borderWidth: 1.5,
                    pointRadius: 0,
                    tension: 0.1
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: { enabled: true }
                },
                scales: {
                    x: { display: false },
                    y: { ticks: { font: { size: 8 } } }
                }
            }
        });
    }
}

window.resizeBalanceCharts = function() {
    Object.values(window.balanceChartInstances || {}).forEach(c => {
        try {
            if (c && typeof c.resize === 'function') {
                c.resize();
            }
        } catch(e) {}
    });
};
window.cachedBalanceHistory = [];

async function saveBalanceSession() {
    if(!currentPatientId) {
        if(typeof showToast === 'function') showToast("Hasta seçili değil");
        else alert("Hasta seçili değil");
        return;
    }
    
    const btnSave = document.getElementById('btnSaveBalance');
    const originalHtml = btnSave ? btnSave.innerHTML : '';
    if(btnSave) {
        btnSave.disabled = true;
        btnSave.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${_t('Kaydediliyor...')}</span>`;
    }
    
    let record = {
        id: Date.now().toString(),
        created_at: new Date().toISOString(),
        date: new Date().toISOString(),
        session: currentBalanceSession
    };
    
    try {
        const res = await authFetch(`/api/balance/${currentPatientId}`, {
            method: 'POST',
            body: JSON.stringify({ session_data: JSON.stringify(record) }),
            headers: { 'Content-Type': 'application/json' }
        });
        if(res.ok) {
            // Hemen local cache'e ekle — proxy GET önbelleğini beklemeden görünsün
            if(!Array.isArray(window.cachedBalanceHistory)) window.cachedBalanceHistory = [];
            window.cachedBalanceHistory.unshift(record);
            
            // Buton üzerinde belirgin onay
            if(btnSave) {
                btnSave.className = "bg-emerald-600 text-white font-bold py-2.5 px-6 rounded-xl transition-all shadow-md flex items-center gap-2";
                btnSave.innerHTML = `<i class="fa-solid fa-circle-check"></i> <span>${_t('Kaydedildi!')}</span>`;
            }
            
            if(typeof showToast === 'function') {
                showToast("✓ Denge testi başarıyla kaydedildi.");
            }
            
            await refreshBalanceSessionDropdown();
            
            // Dropdown'da yeni kaydedilen oturumu seçili yap
            const historySelect = document.getElementById('balanceHistorySelect');
            if(historySelect) {
                historySelect.value = record.id;
            }
            
            setTimeout(() => {
                if(btnSave) {
                    btnSave.disabled = false;
                    btnSave.className = "bg-amber-500 hover:bg-amber-400 text-white font-bold py-2.5 px-6 rounded-xl transition-all shadow-md flex items-center gap-2";
                    btnSave.innerHTML = originalHtml;
                }
            }, 3000);
        } else {
            const err = await res.text();
            alert("Sunucu hatası (Balance): " + res.status + " - " + err);
            if(btnSave) {
                btnSave.disabled = false;
                btnSave.innerHTML = originalHtml;
            }
        }
    } catch(e) {
        console.error(e);
        alert("Bağlantı hatası: " + e.message);
        if(btnSave) {
            btnSave.disabled = false;
            btnSave.innerHTML = originalHtml;
        }
    }
}

function loadBalanceSessionHistory(recordId) {
    const banner = document.getElementById('balancePatientBanner');
    const historySelect = document.getElementById('balanceHistorySelect');

    if(!recordId) {
        if(historySelect && historySelect.options.length > 0) {
            historySelect.options[0].text = _t('📜 Geçmiş Analizler');
        }
        if(banner) banner.classList.add('hidden');
        // Reset to new session
        currentBalanceSession = {cift_acik: null, cift_kapali: null, tek_sol_acik: null, tek_sag_acik: null};
        document.getElementById('balanceResultsSection').classList.add('hidden');
        document.getElementById('balanceRecordingSection').classList.remove('hidden');
        
        let btnStart = document.getElementById('btnStartBalance');
        if(btnStart) btnStart.classList.remove('hidden');
        
        document.getElementById('btnDownloadBalancePdf').classList.add('hidden');
        let btnSave = document.getElementById('btnSaveBalance');
        if(btnSave) btnSave.classList.add('hidden');
        
        // reset UI
        const types = ['cift_acik', 'cift_kapali', 'tek_sol_acik', 'tek_sag_acik'];
        types.forEach(t => {
            let icon = document.getElementById('icon_' + t);
            if(icon) {
                icon.className = "fa-solid fa-circle border-2 border-slate-300 rounded-full w-4 h-4 text-transparent";
            }
        });
        selectBalanceTest('cift_acik');
        checkBalanceReportReady();
        
        let cvs = document.getElementById('balance_live_canvas');
        if(cvs) {
            let ctx = cvs.getContext('2d');
            ctx.clearRect(0,0,480,480);
        }
        return;
    }

    // Geçmiş bir test oturumu seçildiğinde ilk seçenek "+ Yeni Analiz Başlat" olur
    if(historySelect && historySelect.options.length > 0) {
        historySelect.options[0].text = _t('✨ + Yeni Analiz Başlat');
    }
    
    // Load from history
    let record = window.cachedBalanceHistory.find(r => r.id === recordId);
    if(record) {
        if(typeof window.updatePatientInfoBanner === 'function') {
            window.updatePatientInfoBanner('balancePatientBanner', record.created_at || record.date);
        }

        // Support old history records
        if(record.data) {
            currentBalanceSession = {cift_acik: null, cift_kapali: null, tek_sol_acik: null, tek_sag_acik: null};
            let fakeMetrics = calculateBalanceMetrics(record.data, record.type);
            fakeMetrics.data = record.data;
            currentBalanceSession[record.type === 'eyes_open' ? 'cift_acik' : 'cift_kapali'] = fakeMetrics;
        } else {
            currentBalanceSession = record.session;
        }

        document.getElementById('balanceRecordingSection').classList.add('hidden');
        document.getElementById('balanceResultsSection').classList.remove('hidden');
        
        let btnStart = document.getElementById('btnStartBalance');
        if(btnStart) btnStart.classList.add('hidden');
        
        document.getElementById('btnDownloadBalancePdf').classList.remove('hidden');
        let btnSave = document.getElementById('btnSaveBalance');
        if(btnSave) btnSave.classList.add('hidden');
        
        renderMasterTable();
        renderAllTestDetails();
    }
}
function renderBalanceHistorySelect() {
    const historySelect = document.getElementById('balanceHistorySelect');
    if(!historySelect) return;
    
    const isHistorySelected = (historySelect.value && historySelect.value !== "");
    const defaultText = isHistorySelected ? _t('✨ + Yeni Analiz Başlat') : _t('📜 Geçmiş Analizler');
    
    historySelect.innerHTML = `<option value="">${defaultText}</option>`;
    
    if(!window.cachedBalanceHistory || !Array.isArray(window.cachedBalanceHistory)) return;

    window.cachedBalanceHistory.forEach(record => {
        let opt = document.createElement('option');
        opt.value = record.id;
        let dateFormatted = record.date;
        if(typeof formatAppDate === 'function') {
            const parsed = formatAppDate(record.created_at || record.date, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
            if(parsed) dateFormatted = parsed;
        }
        opt.innerText = _t(`${dateFormatted} Oturumu`);
        historySelect.appendChild(opt);
    });
}

window.refreshBalanceSessionDropdown = async function() {
    const historySelect = document.getElementById('balanceHistorySelect');
    if(!historySelect) return;
    if(!currentPatientId) {
        renderBalanceHistorySelect();
        return;
    }
    
    // Yükleniyor placeholder
    historySelect.innerHTML = `<option value="">${_t('⏳ Yükleniyor...')}</option>`;
    
    try {
        const res = await authFetch(`/api/balance/patient/${currentPatientId}`);
        if(res && res.ok) {
            const data = await res.json();
            window.cachedBalanceHistory = (Array.isArray(data) ? data : []).map(d => d.session_data).filter(Boolean);
        }
    } catch(e) {
        console.warn("[CIBODY] Balance history fetch hatası:", e);
    } finally {
        renderBalanceHistorySelect();
    }
}

window.addEventListener('cibody:languageChanged', function() {
    if(typeof renderBalanceHistorySelect === 'function' && window.cachedBalanceHistory && window.cachedBalanceHistory.length > 0) {
        renderBalanceHistorySelect();
    }
    if(typeof renderAllTestDetails === 'function' && currentBalanceSession && (currentBalanceSession.cift_acik || currentBalanceSession.cift_kapali || currentBalanceSession.tek_sol_acik || currentBalanceSession.tek_sag_acik)) {
        renderAllTestDetails();
    }
    if(typeof renderMasterResultsTable === 'function' && currentBalanceSession && (currentBalanceSession.cift_acik || currentBalanceSession.cift_kapali || currentBalanceSession.tek_sol_acik || currentBalanceSession.tek_sag_acik)) {
        renderMasterResultsTable();
    }
});

// PDF export override
window.downloadBalancePdf = async function() {
    const _trans = (window.translateText || (s => s));
    if (!window.hasReportPatient()) return showToast(_trans("Lütfen bir hasta seçin."));
    const element = document.getElementById('balanceResultsSection');
    if (!element || element.classList.contains('hidden')) {
        return showToast(_trans("Lütfen önce bir denge testi gerçekleştirin."));
    }
    
    // PDF üretilmeden önce tüm data-i18n ve metinleri aktif dile göre güncelle
    if (window.applyTranslations) {
        window.applyTranslations(element);
    }
    
    const lang = (window.getCurrentLanguage ? window.getCurrentLanguage() : 'tr');
    const filenamePrefixes = {
        tr: 'klinik_denge_raporu',
        en: 'clinical_balance_report',
        de: 'klinischer_gleichgewichtsbericht',
        fr: 'rapport_clinique_equilibre',
        es: 'informe_clinico_equilibrio',
        it: 'referto_clinico_equilibrio',
        pt: 'relatorio_clinico_equilibrio',
        ru: 'clinical_balance_report',
        ar: 'clinical_balance_report'
    };
    const prefix = filenamePrefixes[lang] || 'klinik_denge_raporu';
    const pdfFilename = `${prefix}_${window.reportFileSuffix()}.pdf`;
    const transSubtitle = _trans("Klinik Denge ve Postürografi Raporu");
    
    // A4 Dikey genişliğine (700px) tam sığması için PDF modunu aktif et
    element.classList.add('balance-pdf-mode');
    
    // Chart.js grafiklerini 700px PDF genişliğine göre hemen yeniden boyutlandır
    if (typeof window.resizeBalanceCharts === 'function') {
        window.resizeBalanceCharts();
    }
    
    // PDF çıktısında fare imleci veya açık kalmış hover/tooltip kutucuklarını temizle
    Object.values(window.balanceChartInstances || {}).forEach(c => {
        try {
            if (c) {
                if (c.tooltip) {
                    c.tooltip.setActiveElements([], { x: 0, y: 0 });
                    c.tooltip.opacity = 0;
                }
                if (c.options && c.options.plugins && c.options.plugins.tooltip) {
                    c.options.plugins.tooltip.enabled = false;
                }
                c.update('none');
            }
        } catch(e) {}
    });
    
    // DOM reflow ve canvas çiziminin tamamlanması için kısa bir bekleme
    await new Promise(r => setTimeout(r, 200));
    
    const opt = {
        margin:       [0.65, 0.35, 0.45, 0.35],
        filename:     pdfFilename,
        image:        { type: 'jpeg', quality: 1.0 },
        html2canvas:  { scale: 2, useCORS: true, scrollY: 0, logging: false },
        jsPDF:        { unit: 'in', format: 'a4', orientation: 'portrait' },
        pagebreak:    { mode: ['css'] }
    };
    
    const cleanup = () => {
        element.classList.remove('balance-pdf-mode');
        Object.values(window.balanceChartInstances || {}).forEach(c => {
            try {
                if (c) {
                    if (c.options && c.options.plugins && c.options.plugins.tooltip) {
                        c.options.plugins.tooltip.enabled = true;
                    }
                    c.update('none');
                }
            } catch(e) {}
        });
        if (typeof window.resizeBalanceCharts === 'function') {
            window.resizeBalanceCharts();
        }
    };
    
    const instance = html2pdf().set(opt).from(element);
    if(typeof runPdf === 'function') {
        runPdf(instance, pdfFilename, transSubtitle).then(() => {
            cleanup();
            if(typeof showToast === 'function') showToast(_trans("Denge testi PDF raporu indirildi."));
        }).catch(err => {
            cleanup();
            console.error("Balance PDF generation error:", err);
            if(typeof showToast === 'function') showToast("PDF indirilirken hata oluştu.");
        });
    } else {
        instance.toPdf().get('pdf').then(function(pdf) {
            if (typeof applyCibodyPdfHeaderFooter === 'function') {
                applyCibodyPdfHeaderFooter(pdf, transSubtitle);
            }
        }).save().then(() => {
            cleanup();
            if(typeof showToast === 'function') showToast(_trans("Denge testi PDF raporu indirildi."));
        }).catch(err => {
            cleanup();
            console.error("Balance PDF generation error:", err);
            if(typeof showToast === 'function') showToast("PDF indirilirken hata oluştu.");
        });
    }
};

// Bilimsel Araştırma & Akademik Makale İçin Ham Veri (Raw CSV) Dışa Aktarma
window.exportBalanceRawCsv = function() {
    let hasAnyData = Object.values(currentBalanceSession).some(x => x !== null);
    if (!hasAnyData) {
        showToast(_t("Dışa aktarılacak tamamlanmış bir denge testi bulunamadı."));
        return;
    }
    
    let patientName = "Isimsiz_Hasta";
    if (typeof activePatientName !== 'undefined' && activePatientName) {
        patientName = activePatientName.replace(/[^a-zA-Z0-9_\u00C0-\u017F-]/g, '_');
    }
    
    let now = new Date();
    let dateStr = now.toISOString().replace(/[:.]/g, '-').slice(0, 19);
    
    let csvRows = [];
    csvRows.push("# ===================================================================");
    csvRows.push("# CIBODY AI BIOMECHANICAL POSTUROGRAPHY & STABILOMETRY RAW DATA EXPORT");
    csvRows.push("# Subject: " + patientName);
    csvRows.push("# Export Date: " + now.toLocaleString('tr-TR'));
    csvRows.push("# Sensor Technology: 48x48 High-Density Resistive Matrix (2304 Sensors)");
    csvRows.push("# Active Sensor Dimensions: 480 mm x 480 mm (10.0 mm Cell Pitch)");
    csvRows.push("# Coordinate System: X=Mediolateral (ML, Right+ / Left-), Y=Anteroposterior (AP, Anterior+ / Posterior-)");
    csvRows.push("# Digital Filter: 5-frame Moving Average Filter (Quantization Noise Reduction)");
    csvRows.push("# Compliance: ISPGR Posturography Standard Norms");
    csvRows.push("# Software: CIBODY AI Biomechanical Posture & Gait Analysis System");
    csvRows.push("# ===================================================================");
    csvRows.push("");
    csvRows.push("Test_Type,Frame_Index,Time_Seconds,COP_X_Absolute_mm,COP_Y_Absolute_mm,COP_X_ZeroCentered_mm,COP_Y_ZeroCentered_mm");
    
    const testKeys = [
        { key: 'cift_acik', label: 'Double_Leg_Eyes_Open' },
        { key: 'cift_kapali', label: 'Double_Leg_Eyes_Closed' },
        { key: 'tek_sol_acik', label: 'Single_Leg_Left_Eyes_Open' },
        { key: 'tek_sag_acik', label: 'Single_Leg_Right_Eyes_Open' }
    ];
    
    let totalExportedFrames = 0;
    
    testKeys.forEach(t => {
        let m = currentBalanceSession[t.key];
        if (!m || !m.smoothedData || m.smoothedData.length === 0) return;
        
        let frames = m.smoothedData;
        let meanX = m.meanX || 0;
        let meanY = m.meanY || 0;
        let dt = m.duration / frames.length;
        
        for (let i = 0; i < frames.length; i++) {
            let timeSec = (frames[i].t !== undefined) ? frames[i].t : (i * dt);
            let rawX = frames[i].x;
            let rawY = frames[i].y;
            let zeroX = rawX - meanX;
            let zeroY = rawY - meanY;
            
            csvRows.push(`${t.label},${i + 1},${timeSec.toFixed(3)},${rawX.toFixed(2)},${rawY.toFixed(2)},${zeroX.toFixed(2)},${zeroY.toFixed(2)}`);
            totalExportedFrames++;
        }
    });
    
    if (totalExportedFrames === 0) {
        showToast(_t("Dışa aktarılacak geçerli kare verisi bulunamadı."));
        return;
    }
    
    let csvContent = "\uFEFF" + csvRows.join("\r\n"); // UTF-8 BOM ile Excel ve SPSS uyumluluğu
    let blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    let url = URL.createObjectURL(blob);
    let a = document.createElement('a');
    a.href = url;
    a.download = `CIBODY_Denge_Ham_Veri_${patientName}_${dateStr}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    
    showToast(_t("Ham araştırma verisi (CSV) başarıyla indirildi."));
};
