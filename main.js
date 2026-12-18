import './style.css';
import { BrowserMultiFormatReader } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';

const KEY = 'full-scan-dsp.shipments.v1';
const ACTIVE_KEY = 'full-scan-dsp.active.v1';
const ACTIVE_GAYLORD_KEY = 'full-scan-dsp.active-gaylord.v1';
const app = document.querySelector('#app');
let shipments = loadShipments();
let activeId = localStorage.getItem(ACTIVE_KEY) || '';
let activeGaylordId = localStorage.getItem(ACTIVE_GAYLORD_KEY) || '';
let currentView = activeId ? 'active' : 'home';
let scannerControls = null;
let scanReader = null;
let scanMode = '';
let scanCallback = null;
let lastCode = '';
let scanLocked = false;
let scanReleaseTimer = null;
let toastTimer = null;
let audioCtx = null;
let audioMaster = null;

function loadShipments() {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(data) ? data.filter(x => x && x.id && Array.isArray(x.gaylords)) : [];
  } catch { return []; }
}
function save() { localStorage.setItem(KEY, JSON.stringify(shipments)); }
function getActive() { return shipments.find(s => s.id === activeId && s.status === 'active'); }
function getActiveGaylord() { return getActive()?.gaylords.find(g => g.id === activeGaylordId) || null; }
function newId() { return crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`; }
function dateKey(value = new Date()) {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function fmtDate(value, time = false) {
  return new Intl.DateTimeFormat('fr-FR', time ? { dateStyle:'short', timeStyle:'short' } : { dateStyle:'short' }).format(new Date(value));
}
function fmtDateLong(value) {
  return new Intl.DateTimeFormat('fr-FR', { day:'2-digit', month:'2-digit', year:'2-digit' }).format(new Date(value));
}
function esc(value) { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function allParcels(shipment) { return shipment.gaylords.flatMap(g => g.parcels.map(p => ({...p, consolidationNo:g.consolidationNo, gaylordId:g.id}))); }
function totals(shipment) {
  const entries = allParcels(shipment);
  return { scans: entries.length, unique: new Set(entries.map(p => p.code)).size, duplicates: entries.filter(p => p.duplicate).length };
}
function persistActive() { if (activeId) localStorage.setItem(ACTIVE_KEY, activeId); else localStorage.removeItem(ACTIVE_KEY); }
function persistActiveGaylord() { if (activeGaylordId) localStorage.setItem(ACTIVE_GAYLORD_KEY, activeGaylordId); else localStorage.removeItem(ACTIVE_GAYLORD_KEY); }
function showToast(message, type='success') {
  let node = document.querySelector('.toast');
  if (!node) { node = document.createElement('div'); node.className = 'toast'; document.body.append(node); }
  node.className = `toast ${type}`;
  node.textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), 2600);
}
function modal(title, body, actions='') {
  const root = document.createElement('div');
  root.className = 'modal-backdrop';
  root.innerHTML = `<section class="modal" role="dialog" aria-modal="true"><div class="modal-head"><div><p class="eyebrow">FULL SCAN DSP</p><h2>${title}</h2></div><button class="icon-close" aria-label="Fermer">×</button></div>${body}${actions}</section>`;
  document.body.append(root);
  root.querySelector('.icon-close').addEventListener('click', () => root.remove());
  root.addEventListener('click', e => { if (e.target === root) root.remove(); });
  return root;
}

function render() {
  const active = shipments.find(s => s.status === 'active');
  const completed = shipments.filter(s => s.status === 'completed').sort((a,b)=>new Date(b.startedAt)-new Date(a.startedAt));
  if (currentView === 'active' && active) return renderActive(active);
  app.innerHTML = `<main class="shell">
    <header class="topbar"><div class="brand-mark">▱</div><div><div class="eyebrow">CONTRÔLE AVANT EXPÉDITION</div><h1>Full Scan DSP</h1></div><span class="local-pill"><i></i> Hors ligne</span></header>
    <section class="intro"><p class="section-kicker">TRAÇABILITÉ DES COLIS</p><h2>Mes full scans</h2><p class="subtext">Chaque colis scanné est rattaché à son gaylord et à son Consolidation No.</p></section>
    <section class="quick-guide"><strong>En 3 étapes</strong><span><b>1</b> Crée l’expédition</span><span><b>2</b> Ajoute un gaylord</span><span><b>3</b> Scanne chaque colis</span></section>
    ${active ? `<section class="resume-card"><div><p class="section-kicker">EXPÉDITION EN COURS</p><strong>${esc(active.title)}</strong><small>${totals(active).scans} lectures · commencée le ${fmtDate(active.startedAt)}</small></div><button class="primary-button" id="resume-shipment">Reprendre</button></section>` : ''}
    <button class="primary-button new-fullscan" id="new-shipment" ${active?'disabled':''}><span>＋</span>Nouveau full scan</button>
    ${completed.length ? `<section class="archive"><div class="archive-head"><h3>Historique des expéditions</h3><span>${completed.length}</span></div>${completed.map((s, idx)=>shipmentCard(s,idx)).join('')}</section>` : `<section class="empty"><div class="empty-icon">▱</div><h3>Aucun full scan terminé</h3><p>Crée une expédition pour commencer à compter les colis.</p></section>`}
    <p class="privacy-note">Les données sont enregistrées sur cet appareil. Exporte régulièrement les rapports Excel.</p>
  </main>`;
  document.querySelector('#new-shipment').addEventListener('click', openNewShipment);
  document.querySelector('#resume-shipment')?.addEventListener('click',()=>{activeId=active.id;currentView='active';persistActive();render();});
  bindArchiveActions();
}

function shipmentCard(s, idx=0) {
  const t = totals(s);
  return `<details class="shipment-card"><summary><div class="shipment-check-area"><span class="shipment-icon">▣</span></div><div class="shipment-summary"><strong>${esc(s.title)}</strong><small>${fmtDate(s.startedAt)} · ${s.gaylords.length} gaylord${s.gaylords.length===1?'':'s'}</small><span class="summary-metrics">${t.scans} lectures · ${t.unique} numéros uniques</span></div><span class="accordion-arrow">›</span></summary>
    <div class="shipment-details"><div class="detail-actions"><button class="mini-action" data-copy="${s.id}">Copier le texte</button><button class="mini-action" data-xlsx="${s.id}">Télécharger Excel</button><button class="mini-action danger" data-delete="${s.id}">Supprimer</button></div>
    ${s.gaylords.map((g,i)=>`<details class="gaylord-card"><summary><div><strong>Gaylord ${i+1} · ${esc(g.consolidationNo)}</strong><small>${g.parcels.length} lectures · ${new Set(g.parcels.map(p=>p.code)).size} colis uniques</small></div><span class="accordion-arrow">›</span></summary><ol>${g.parcels.map(p=>`<li>${esc(p.code)}${p.duplicate?' <b class="duplicate-tag">DOUBLON CONFIRMÉ</b>':''}<small>${fmtDate(p.date)}</small></li>`).join('')}</ol></details>`).join('')}
    </div></details>`;
}

function bindArchiveActions() {
  document.querySelectorAll('[data-copy]').forEach(b=>b.addEventListener('click', e=>{e.preventDefault();e.stopPropagation();copyShipment(b.dataset.copy);}));
  document.querySelectorAll('[data-xlsx]').forEach(b=>b.addEventListener('click', e=>{e.preventDefault();e.stopPropagation();downloadExcel(b.dataset.xlsx);}));
  document.querySelectorAll('[data-delete]').forEach(b=>b.addEventListener('click',e=>{e.preventDefault();e.stopPropagation();deleteShipment(b.dataset.delete);}));
}

function renderActive(s) {
  const t = totals(s);
  const activeGaylord = s.gaylords.find(g=>g.id===activeGaylordId);
  app.innerHTML = `<main class="shell active-shell">
    <header class="topbar"><button class="back-button" id="home-back" aria-label="Accueil">‹</button><div><div class="eyebrow">FULL SCAN EN COURS</div><h1>${esc(s.title)}</h1></div><span class="live-pill"><i></i> En cours</span></header>
    <section class="scan-count-card"><div><span class="section-kicker">LECTURES TOTALES</span><strong>${t.scans}</strong><small>${t.unique} numéro${t.unique===1?'':'s'} unique${t.unique===1?'':'s'}${t.duplicates?` · ${t.duplicates} doublon${t.duplicates===1?'':'s'} confirmé${t.duplicates===1?'':'s'}`:''}</small></div><div class="scan-count-icon">▥</div></section>
    ${activeGaylord ? `<section class="current-gaylord"><div><span class="section-kicker">GAYLORD ACTIF</span><h2>${esc(activeGaylord.consolidationNo)}</h2><p>${activeGaylord.parcels.length} lecture${activeGaylord.parcels.length===1?'':'s'} · ${new Set(activeGaylord.parcels.map(p=>p.code)).size} colis uniques</p></div><button class="outline-button" id="scan-parcel">⌗ Scanner un colis</button><small class="current-hint">Les prochains colis seront affectés à ce gaylord.</small></section>
    <label class="manual-entry"><span>Ajouter un numéro manuellement</span><div><input id="parcel-manual" placeholder="Numéro de colis" autocomplete="off"><button id="parcel-add">Ajouter</button></div></label>
    <section class="live-parcels"><div class="list-heading"><h3>Colis de ce gaylord</h3><span>${activeGaylord.parcels.length}</span></div>${activeGaylord.parcels.length?`<ol>${[...activeGaylord.parcels].reverse().map(p=>`<li><div><strong>${esc(p.code)}</strong><small>${fmtDate(p.date,true)}</small></div>${p.duplicate?'<b class="duplicate-tag">DOUBLON</b>':''}</li>`).join('')}</ol>`:`<div class="empty-mini">Scanne le premier colis de ce gaylord.</div>`}</section>
    <div class="gaylord-controls"><button class="secondary-button" id="finish-gaylord">Terminer ce gaylord</button><button class="text-button" id="add-next-gaylord">＋ Ajouter un autre gaylord</button></div>` : `<section class="empty-current"><div class="empty-icon">▱</div><h2>Aucun gaylord ouvert</h2><p>Ajoute un gaylord et son Consolidation No. avant de scanner les colis.</p><button class="primary-button" id="add-first-gaylord">＋ Ajouter un gaylord</button></section>`}
    ${s.gaylords.length?`<section class="gaylord-overview"><h3>Gaylords de cette expédition</h3>${s.gaylords.map((g,i)=>`<div class="gaylord-line"><span class="gaylord-number">${i+1}</span><div><strong>${esc(g.consolidationNo)}</strong><small>${g.parcels.length} lectures · ${new Set(g.parcels.map(p=>p.code)).size} uniques</small></div><span class="status-dot ${g.id===activeGaylordId?'on':''}"></span></div>`).join('')}</section>`:''}
    <footer class="actions"><button class="primary-button" id="finish-shipment" ${t.scans?'':'disabled'}>Terminer le full scan</button><p class="footnote">Le rapport garde le détail par Consolidation No.</p></footer>
  </main>`;
  document.querySelector('#home-back').addEventListener('click',()=>{if(confirm('Mettre le scan en pause ? Il sera conservé et tu pourras le reprendre.')){currentView='home'; render();}});
  document.querySelector('#add-first-gaylord')?.addEventListener('click',()=>openGaylordForm(s));
  document.querySelector('#add-next-gaylord')?.addEventListener('click',()=>openGaylordForm(s));
  document.querySelector('#scan-parcel')?.addEventListener('click',()=>openCamera('parcel', result=>addParcel(s,activeGaylord,result)));
  document.querySelector('#finish-gaylord')?.addEventListener('click',()=>{
    if (!activeGaylord.parcels.length && !confirm('Ce gaylord ne contient aucun colis scanné. Le fermer quand même ?')) return;
    activeGaylordId=''; persistActiveGaylord(); save(); render(); showToast('Gaylord terminé. Tu peux en ajouter un autre.');
  });
  document.querySelector('#parcel-add')?.addEventListener('click',()=>{
    const input=document.querySelector('#parcel-manual');
    if(input.value.trim()) { addParcel(s,activeGaylord,input.value.trim()); input.value=''; }
  });
  document.querySelector('#parcel-manual')?.addEventListener('keydown',e=>{if(e.key==='Enter')document.querySelector('#parcel-add').click();});
  document.querySelector('#finish-shipment').addEventListener('click',()=>finishShipment(s));
}

function openNewShipment() {
  const m=modal('Nouveau full scan',`<p class="modal-copy">Donne un titre distinctif à cette expédition. La date est enregistrée automatiquement ; plusieurs full scans peuvent avoir lieu le même jour.</p><label class="field-label">Titre du full scan<input id="shipment-title" class="text-input" placeholder="Ex. DSP matin · XPT 12345" maxlength="90" autocomplete="off"></label><p class="form-error" id="title-error"></p><button class="primary-button modal-primary" id="create-shipment">Créer l’expédition</button>`);
  const input=m.querySelector('#shipment-title');
  m.querySelector('#create-shipment').addEventListener('click',()=>{
    const title=input.value.trim();
    if(!title){m.querySelector('#title-error').textContent='Saisis un titre pour identifier ce full scan.';input.focus();return;}
    const s={id:newId(),title,startedAt:new Date().toISOString(),status:'active',gaylords:[]};
    shipments.push(s);activeId=s.id;activeGaylordId='';currentView='active';save();persistActive();persistActiveGaylord();m.remove();render();
  });
  setTimeout(()=>input.focus(),40);
}

function openGaylordForm(s, preset='') {
  const m=modal('Ajouter un gaylord',`<p class="modal-copy">Saisis le Consolidation No. du gaylord ou lis son étiquette avec la caméra.</p><label class="field-label">Consolidation No.<input id="consolidation-input" class="text-input" placeholder="Numéro de consolidation" value="${esc(preset)}" autocomplete="off"></label><div class="form-row"><button class="secondary-button" id="scan-consolidation">⌗ Scanner l’étiquette</button><button class="primary-button" id="save-gaylord">Ouvrir le gaylord</button></div><p class="form-error" id="consolidation-error"></p>`);
  const input=m.querySelector('#consolidation-input');
  m.querySelector('#scan-consolidation').addEventListener('click',()=>openCamera('label',value=>{input.value=value;m.querySelector('#consolidation-error').textContent='';input.focus();}));
  m.querySelector('#save-gaylord').addEventListener('click',()=>{
    const no=input.value.trim();
    if(!no){m.querySelector('#consolidation-error').textContent='Le Consolidation No. est requis.';input.focus();return;}
    if(s.gaylords.some(g=>g.consolidationNo.toLocaleLowerCase()===no.toLocaleLowerCase())){m.querySelector('#consolidation-error').textContent='Ce Consolidation No. existe déjà dans ce full scan.';return;}
    const g={id:newId(),consolidationNo:no,startedAt:new Date().toISOString(),parcels:[]};
    s.gaylords.push(g);activeGaylordId=g.id;persistActiveGaylord();save();m.remove();render();showToast(`Gaylord ${no} ouvert.`);
  });
  setTimeout(()=>input.focus(),40);
}

function finishShipment(s) {
  if(activeGaylordId && s.gaylords.some(g=>g.id===activeGaylordId)){
    if(!confirm('Un gaylord est encore ouvert. Terminer quand même ce full scan ?'))return;
  }
  const t=totals(s);
  if(!confirm(`Clôturer « ${s.title} » ?\n${t.scans} lectures, ${t.unique} numéros uniques, ${s.gaylords.length} gaylord(s).`))return;
  s.status='completed';s.finishedAt=new Date().toISOString();activeId='';activeGaylordId='';currentView='home';save();persistActive();persistActiveGaylord();render();showToast('Full scan enregistré dans l’historique.');
}

function addParcel(s,g,raw) {
  const code=String(raw||'').trim();if(!code)return;
  const duplicate=allParcels(s).some(p=>p.code.toLocaleLowerCase()===code.toLocaleLowerCase());
  let acceptedDuplicate=false;
  if(duplicate){
    playError();
    acceptedDuplicate=confirm(`DOUBLON DÉTECTÉ\n\n${code} a déjà été scanné dans ce full scan.\n\nAnnuler : ne pas l’ajouter.\nOK : ajouter cette lecture comme doublon confirmé et l’inclure au total des lectures.`);
    if(!acceptedDuplicate){showToast('Doublon ignoré · total inchangé.','warning');return;}
  }
  const p={id:newId(),code,date:new Date().toISOString(),duplicate:acceptedDuplicate};
  g.parcels.push(p);save();
  if(!acceptedDuplicate)playSuccess();
  render();
  showToast(acceptedDuplicate?'Doublon confirmé · lecture ajoutée au total.':'Colis ajouté au gaylord.');
}

function unlockAudio() {
  try {
    const C=window.AudioContext||window.webkitAudioContext;
    if(!C)return;
    audioCtx ||= new C();
    if(!audioMaster){
      audioMaster=audioCtx.createDynamicsCompressor();
      audioMaster.threshold.value=-12;
      audioMaster.knee.value=18;
      audioMaster.ratio.value=8;
      audioMaster.attack.value=.003;
      audioMaster.release.value=.18;
      audioMaster.connect(audioCtx.destination);
    }
    if(audioCtx.state==='suspended')audioCtx.resume();
    const osc=audioCtx.createOscillator(),gain=audioCtx.createGain();
    gain.gain.value=.00001;osc.connect(gain);gain.connect(audioMaster);osc.start();osc.stop(audioCtx.currentTime+.025);
  }catch{}
}
function playTone(freq, endFreq, offset=0, wave='sine', duration=.14, peak=.95) {
  try{
    unlockAudio();if(!audioCtx||!audioMaster)return;
    const start=audioCtx.currentTime+offset,osc=audioCtx.createOscillator(),gain=audioCtx.createGain();
    osc.type=wave;
    osc.frequency.setValueAtTime(freq,start);
    osc.frequency.exponentialRampToValueAtTime(endFreq,start+duration);
    gain.gain.setValueAtTime(.0001,start);
    gain.gain.exponentialRampToValueAtTime(peak,start+.006);
    gain.gain.exponentialRampToValueAtTime(.0001,start+duration);
    osc.connect(gain);gain.connect(audioMaster);osc.start(start);osc.stop(start+duration+.01);
  }catch{}
}
function playSuccess(){
  playTone(1050,1450,0,'sine',.105,.95);
  playTone(1480,2050,.12,'sine',.16,.95);
}
function playError(){
  playTone(520,390,0,'sawtooth',.15,.95);
  playTone(360,235,.17,'sawtooth',.22,.95);
}

function openCamera(mode, callback) {
  closeCamera();unlockAudio();scanMode=mode;scanCallback=callback;scanLocked=false;lastCode='';
  const el=document.createElement('section');el.className='camera-overlay';el.innerHTML=`<header class="camera-header"><button id="camera-close" class="back-button">‹</button><div><b>${mode==='label'?'SCANNER CONSOLIDATION NO.':'SCANNER COLIS'}</b><small>${mode==='label'?'Cadre l’étiquette du gaylord':'Chaque code est ajouté au gaylord actif'}</small></div><span class="toolbar-space"></span></header><div class="camera-video"><video id="camera-video" autoplay muted playsinline></video><div id="camera-message" class="camera-message">Démarrage de la caméra…</div><button id="torch-button" class="torch-button" aria-label="Allumer la torche">☼</button></div><div class="camera-hint">QR code et Code 128 <button id="sound-test" class="sound-test">♪ Tester le son</button></div>`;document.body.append(el);
  el.querySelector('#sound-test').addEventListener('click',playSuccess);
  el.querySelector('#camera-close').addEventListener('click',closeCamera);
  let torch=false;
  el.querySelector('#torch-button').addEventListener('click',async e=>{torch=!torch;e.currentTarget.classList.toggle('active',torch);e.currentTarget.setAttribute('aria-label',torch?'Éteindre la torche':'Allumer la torche');try{await scannerControls?.switchTorch?.(torch);}catch{}});
  if(!window.isSecureContext||!navigator.mediaDevices?.getUserMedia){el.querySelector('#camera-message').textContent='La caméra nécessite une adresse HTTPS.';return;}
  const hints=new Map();hints.set(DecodeHintType.POSSIBLE_FORMATS,[BarcodeFormat.QR_CODE,BarcodeFormat.CODE_128]);
  scanReader=new BrowserMultiFormatReader(hints,{delayBetweenScanAttempts:180,delayBetweenScanSuccess:350});
  scanReader.decodeFromConstraints({audio:false,video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}}},el.querySelector('video'),(result,error)=>{
    if(result){clearTimeout(scanReleaseTimer);scanReleaseTimer=null;const code=result.getText();
      if(mode==='label'){playSuccess();const cb=scanCallback;cb?.(code);closeCamera();return;}
      if(!scanLocked||code!==lastCode){scanLocked=true;lastCode=code;const session=getActive(),gaylord=getActiveGaylord();if(session&&gaylord)addParcel(session,gaylord,code);}
    }else if(scanLocked&&!scanReleaseTimer){scanReleaseTimer=setTimeout(()=>{scanLocked=false;lastCode='';scanReleaseTimer=null;},450);}
  }).then(c=>{scannerControls=c;const msg=document.querySelector('#camera-message');if(msg)msg.classList.add('hidden');}).catch(err=>{const msg=document.querySelector('#camera-message');if(msg)msg.textContent=err?.name==='NotAllowedError'?'Autorise l’accès à la caméra dans les réglages du navigateur.':'Caméra indisponible. Ferme le scanner et saisis le numéro manuellement.';});
}
function closeCamera(){try{scannerControls?.stop();}catch{}try{scanReader?.reset();}catch{}scannerControls=null;scanReader=null;scanCallback=null;clearTimeout(scanReleaseTimer);scanReleaseTimer=null;document.querySelector('.camera-overlay')?.remove();}

function buildText(s) {
  const t=totals(s);const blocks=[`FULL SCAN : ${s.title}`,`Date : ${fmtDateLong(s.startedAt)}`,`Total lectures : ${t.scans} · Colis uniques : ${t.unique}`,`Nombre de gaylords : ${s.gaylords.length}`];
  for(const [i,g] of s.gaylords.entries()){
    blocks.push('',`GAYLORD ${i+1} — Consolidation No. ${g.consolidationNo} — ${g.parcels.length} lecture(s) — ${new Set(g.parcels.map(p=>p.code)).size} colis uniques`);
    for(const p of g.parcels)blocks.push(`${p.code}${p.duplicate?' [DOUBLON CONFIRMÉ]':''} — ${fmtDate(p.date)}`);
  }
  return blocks.join('\n');
}
async function copyShipment(id) {
  const s=shipments.find(x=>x.id===id);if(!s)return;
  const text=buildText(s);
  try{await navigator.clipboard.writeText(text);}catch{const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.append(ta);ta.select();const ok=document.execCommand('copy');ta.remove();if(!ok){showToast('Copie impossible dans ce navigateur.','warning');return;}}
  showToast('Rapport copié. Tu peux le coller dans WhatsApp ou un document.');
}
async function downloadExcel(id) {
  const s=shipments.find(x=>x.id===id);if(!s)return;
  const XLSX = await import('xlsx');
  const t=totals(s);
  const summary=[['Full Scan DSP'],['Titre',s.title],['Date',fmtDate(s.startedAt)],['Lectures totales',t.scans],['Numéros uniques',t.unique],['Doublons confirmés',t.duplicates],['Gaylords',s.gaylords.length],[],['Gaylord','Consolidation No.','Lectures','Colis uniques']];
  s.gaylords.forEach((g,i)=>summary.push([`Gaylord ${i+1}`,g.consolidationNo,g.parcels.length,new Set(g.parcels.map(p=>p.code)).size]));
  const details=[['Gaylord','Consolidation No.','Numéro colis','Date de scan','Doublon confirmé']];
  s.gaylords.forEach((g,i)=>g.parcels.forEach(p=>details.push([`Gaylord ${i+1}`,g.consolidationNo,p.code,fmtDate(p.date),p.duplicate?'Oui':'Non'])));
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(summary),'Résumé');XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(details),'Détail colis');
  const filename=`FullScan_${s.title.replace(/[^a-z0-9-_]+/gi,'_')}_${fmtDate(s.startedAt).replaceAll('/','-')}.xlsx`;
  XLSX.writeFile(wb,filename);showToast('Fichier Excel téléchargé.');
}
function deleteShipment(id){const s=shipments.find(x=>x.id===id);if(!s)return;if(!confirm(`Supprimer définitivement le full scan « ${s.title} » et son détail colis ?`))return;shipments=shipments.filter(x=>x.id!==id);save();render();}

render();
