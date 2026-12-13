'use strict';
const $ = id => document.getElementById(id);
const { inverso, interpolar, cardeal, desvioLinha, dif180, norm360 } = Geo;
const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const ler = (k, p) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? p; } catch (e) { return p; } };
function gravar(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); }
  catch (e) { avisar('Armazenamento cheio ou bloqueado: os dados podem não ser salvos.'); }
}
const metros = d => d < 1000 ? `${d < 100 ? d.toFixed(1) : d.toFixed(0)} m` : `${(d / 1000).toFixed(2)} km`;
const graus = a => `${Math.round(norm360(a)) % 360}°`;
const coord = p => `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}`;
const valido = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;

let pontos = ler('topo_pontos', []);
let trilha = ler('topo_trilha', []);
let ultima = ler('topo_ultima', null);
const cfg = Object.assign({ precisaoMax: 25, seta: 'auto', tema: 'dia', url: '', permite: false }, ler('topo_cfg', {}));
const rastreador = new Geo.Rastreador(cfg);
const vigia = new Geo.Vigia();
const EU = 'eu';
let nav = null;            // { origem, destino }
let anguloSeta = 0;
let watchId = null, watchDesde = 0, ultimaLeitura = 0, ultimaBoa = 0, sinal = 'off', precisaoBruta = null;
let bussola = null, seguir = true, girar = false, rotacao = 0, trava = null, ultimoBip = 0, audio = null, avisoT = 0, novoTrecho = true;

function avisar(msg, seg = 6) {
  const a = $('aviso'); a.textContent = msg; a.hidden = false;
  clearTimeout(avisoT); if (seg) avisoT = setTimeout(() => a.hidden = true, seg * 1000);
  if (mapa) setTimeout(ajustarMapa, 0);
}

/* ---------- mapa ---------- */
let mapa = null, camadaBase, cPontos, cRota, cTrilha, cExtra, mEu, cPrec, lGuia;
const OSM = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const urlMapa = () => cfg.url || OSM;
function criarMapa() {
  mapa = L.map('mapa', { zoomControl: false, attributionControl: false, maxZoom: 21 });
  const ini = ultima || pontos[0];
  mapa.setView(ini ? [ini.lat, ini.lon] : [-14.2, -51.9], ini ? 16 : 4);
  trocarBase();
  cTrilha = L.layerGroup().addTo(mapa); cExtra = L.layerGroup().addTo(mapa);
  cRota = L.layerGroup().addTo(mapa); cPontos = L.layerGroup().addTo(mapa);
  lGuia = L.polyline([], { color: '#e8590c', weight: 5 }).addTo(mapa);
  const escala = L.control.scale({ imperial: false }).addTo(mapa);
  $('mapa-caixa').appendChild(escala.getContainer()); // fora da área que gira
  mapa.on('dragstart', () => seguir = false);
}
function trocarBase() {
  if (camadaBase) camadaBase.remove();
  camadaBase = L.tileLayer(urlMapa(), { maxZoom: 21, maxNativeZoom: 19, crossOrigin: 'anonymous' }).addTo(mapa);
  $('credito').hidden = !!cfg.url;
}
const rotulo = (txt, cls) => L.divIcon({ className: '', html: `<div class="rotulo ${cls}">${txt}</div>`, iconSize: cls === 'p' ? [20, 20] : [30, 30] });
function desenharPontos() {
  cPontos.clearLayers(); cRota.clearLayers();
  const a = pontoDe((nav || selecao()).origem), b = pontoDe((nav || selecao()).destino);
  pontos.forEach((p, i) => {
    if (p === a || p === b) return;
    L.marker([p.lat, p.lon], { icon: rotulo(i + 1, 'p') }).bindTooltip(esc(p.nome)).addTo(cPontos);
  });
  if (a) L.marker([a.lat, a.lon], { icon: rotulo('A', 'a') }).bindTooltip(esc(a.nome)).addTo(cPontos);
  if (b) L.marker([b.lat, b.lon], { icon: rotulo('B', 'b'), zIndexOffset: 500 }).bindTooltip(esc(b.nome)).addTo(cPontos);
  if (a && b) L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { color: '#1d4ed8', weight: 3, dashArray: '8 8' }).addTo(cRota);
}
function desenharTrilha() {
  cTrilha.clearLayers();
  trilha.forEach(s => L.polyline(s.map(p => [p[0], p[1]]), { color: '#9333ea', weight: 4, opacity: .85 }).addTo(cTrilha));
}
function desenharEu() {
  const p = rastreador.pos || ultima; if (!p) return;
  const velho = !rastreador.pos || sinal !== 'bom';
  if (!mEu) {
    mEu = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="eu"></div>', iconSize: [36, 36] }), zIndexOffset: 1000 }).addTo(mapa);
    cPrec = L.circle([p.lat, p.lon], { radius: p.acc || 0, weight: 1, color: '#0a84ff', fillOpacity: .1 }).addTo(mapa);
  }
  mEu.setLatLng([p.lat, p.lon]); cPrec.setLatLng([p.lat, p.lon]).setRadius(p.acc || 0);
  const el = mEu.getElement().firstChild, h = orientacao();
  el.classList.toggle('velho', velho); el.classList.toggle('apontando', !!h && !velho);
  if (h) el.style.setProperty('--hd', `${h.graus}deg`);
}
function enquadrar() {
  const s = nav || selecao(), alvo = [pontoDe(s.origem), pontoDe(s.destino), s.origem === EU ? rastreador.pos : null].filter(Boolean);
  const lista = alvo.length ? alvo : pontos;
  if (lista.length > 1) mapa.fitBounds(lista.map(p => [p.lat, p.lon]), { padding: [50, 50], maxZoom: 18 });
  else if (lista.length) mapa.setView([lista[0].lat, lista[0].lon], 17);
}
function ajustarMapa() {
  const c = $('mapa-caixa'), m = $('mapa');
  if (!c.clientWidth) return;
  if (girar) {
    const d = Math.ceil(Math.hypot(c.clientWidth, c.clientHeight));
    Object.assign(m.style, { width: d + 'px', height: d + 'px', inset: 'auto', left: (c.clientWidth - d) / 2 + 'px', top: (c.clientHeight - d) / 2 + 'px' });
  } else { m.style.cssText = ''; rotacao = 0; }
  mapa.invalidateSize({ animate: false }); girarMapa();
}
function girarMapa() {
  const h = girar && orientacao(), m = $('mapa');
  if (h) rotacao += dif180(-h.graus - rotacao); // caminho mais curto
  m.style.transform = girar ? `rotate(${rotacao}deg)` : '';
  m.style.setProperty('--rot', `${girar ? -rotacao : 0}deg`);
}

/* ---------- GPS: um único watchPosition ---------- */
function ligarGPS() {
  if (watchId !== null) return true;
  if (!navigator.geolocation) { avisar('Este aparelho ou navegador não oferece GPS.', 0); return false; }
  if (!window.isSecureContext) { avisar('O navegador só libera o GPS em endereço https. Hospede o app (veja LEIA-ME).', 0); return false; }
  watchDesde = Date.now(); ultimaLeitura = 0; sinal = 'buscando';
  watchId = navigator.geolocation.watchPosition(aoReceber, aoFalhar, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  atualizar(); return true;
}
function desligarGPS() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null; sinal = 'off'; rastreador.reset(); vigia.reset(); precisaoBruta = null; ultimaBoa = 0; novoTrecho = true;
}
const leitura = pos => ({ lat: pos.coords.latitude, lon: pos.coords.longitude, acc: pos.coords.accuracy, t: pos.timestamp,
  vel: pos.coords.speed ?? NaN, rumo: pos.coords.heading ?? NaN });
function aoReceber(pos) {
  if (watchId === null) return;
  const f = leitura(pos); ultimaLeitura = Date.now(); precisaoBruta = f.acc;
  const r = rastreador.receber(f);
  if (r.tipo === 'fraco') sinal = 'fraco';
  else if (r.tipo === 'salto') sinal = 'salto';
  else if (r.tipo === 'ok') {
    const primeira = !ultimaBoa;
    sinal = 'bom'; ultimaBoa = Date.now();
    ultima = { ...r.pos }; gravar('topo_ultima', ultima);
    registrarTrilha(r.pos);
    if (seguir) mapa.setView([r.pos.lat, r.pos.lon], primeira ? Math.max(mapa.getZoom(), 17) : mapa.getZoom(), { animate: false });
  }
  atualizar();
}
function aoFalhar(e) {
  if (e.code === 1) {
    desligarGPS(); sinal = 'negado'; if (nav) encerrar();
    avisar('Localização negada. Libere a permissão de localização deste site nas configurações do navegador.', 0);
  } else sinal = 'perdido';
  atualizar();
}
function vigiarSinal() {
  if (watchId === null) return;
  const agora = Date.now(), desde = agora - (ultimaLeitura || watchDesde);
  if (desde > 15000) sinal = 'perdido';
  else if (ultimaBoa && agora - ultimaBoa > 15000 && sinal !== 'perdido') sinal = 'fraco';
  if (desde > 45000 && agora - watchDesde > 45000) { // reinicia o receptor, sem duplicar
    navigator.geolocation.clearWatch(watchId); watchId = null; const s = sinal; ligarGPS(); sinal = s;
  }
  atualizar();
}
function registrarTrilha(p) {
  if (!nav) return;
  let s = trilha[trilha.length - 1];
  const u = s && s[s.length - 1];
  if (!u || novoTrecho || p.t - u[2] > 60000) { s = []; trilha.push(s); novoTrecho = false; }
  else if (inverso({ lat: u[0], lon: u[1] }, p).dist < Math.max(5, p.acc * .6)) return;
  s.push([+p.lat.toFixed(7), +p.lon.toFixed(7), p.t]);
  let total = trilha.reduce((n, t) => n + t.length, 0);
  while (total > 20000) { total--; trilha[0].shift(); if (!trilha[0].length) trilha.shift(); }
  gravar('topo_trilha', trilha); desenharTrilha();
}

/* ---------- bússola ---------- */
function aoOrientar(e) {
  let mag = null, ruim = false;
  if (Number.isFinite(e.webkitCompassHeading)) { mag = e.webkitCompassHeading; ruim = e.webkitCompassAccuracy < 0 || e.webkitCompassAccuracy > 30; }
  else if (e.absolute && e.alpha !== null) mag = 360 - e.alpha;
  if (mag === null) return;
  mag = norm360(mag + ((screen.orientation && screen.orientation.angle) || 0));
  if (Math.abs(e.beta) > 55 || Math.abs(e.gamma) > 55) ruim = true;
  const agora = Date.now();
  const s = bussola && agora - bussola.t < 2000 ? norm360(bussola.mag + dif180(mag - bussola.mag) * .2) : mag;
  const redesenhar = !bussola || agora - bussola.desenho > 250;
  bussola = { mag: s, ruim, t: agora, desenho: redesenhar ? agora : bussola.desenho };
  if (redesenhar && watchId !== null) atualizar();
}
async function ligarBussola() {
  const D = window.DeviceOrientationEvent; if (!D) return;
  try { if (D.requestPermission && await D.requestPermission() !== 'granted') { avisar('Bússola não autorizada. A seta usará o deslocamento do GPS.'); return; } }
  catch (e) { return; }
  addEventListener('deviceorientationabsolute', aoOrientar); addEventListener('deviceorientation', aoOrientar);
}
const declinacaoEm = p => p && window.declinacao ? window.declinacao(p.lat, p.lon) : null;
function bussolaVerdadeira() {
  if (!bussola || Date.now() - bussola.t > 3000) return null;
  const d = declinacaoEm(rastreador.pos || ultima); if (d === null) return null;
  return { graus: norm360(bussola.mag + d), ruim: bussola.ruim };
}
function orientacao() {
  const c = rastreador.rumoAtual(Date.now()), b = bussolaVerdadeira();
  if (cfg.seta === 'bussola' && b) return { graus: b.graus, fonte: b.ruim ? 'bússola imprecisa: nivele o celular' : 'pela bússola' };
  if (c && sinal === 'bom') return { graus: c.graus, fonte: 'pelo deslocamento' };
  if (b) return { graus: b.graus, fonte: b.ruim ? 'bússola imprecisa: nivele o celular' : 'pela bússola' };
  return null;
}

/* ---------- navegação ---------- */
const pontoDe = id => pontos.find(p => String(p.id) === String(id)) || null;
const selecao = () => ({ origem: $('nav-origem').value, destino: $('nav-dest').value });
function iniciar() {
  const s = selecao(), b = pontoDe(s.destino);
  if (!b) return avisar('Escolha o ponto de destino (B).');
  if (s.origem === s.destino) return avisar('Origem e destino precisam ser pontos diferentes.');
  ligarBussola(); // precisa vir direto do toque (iPhone)
  if (!ligarGPS()) return;
  try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); audio.resume(); } catch (e) {}
  nav = s; seguir = true; novoTrecho = true; vigia.reset();
  gravar('topo_nav', nav); manterTela(); modoNavegacao(); enquadrar();
  if (rastreador.pos) registrarTrilha(rastreador.pos);
  atualizar();
}
function encerrar() {
  nav = null; gravar('topo_nav', null);
  const negado = sinal === 'negado';
  desligarGPS(); if (negado) sinal = 'negado';
  if (trava) { trava.release().catch(() => {}); trava = null; }
  modoNavegacao(); atualizar();
}
function modoNavegacao() {
  $('escolha').hidden = !!nav; $('hud').hidden = !nav;
  $('btn-nav').textContent = nav ? '■ ENCERRAR NAVEGAÇÃO' : '▶ INICIAR NAVEGAÇÃO';
  $('btn-nav').className = 'btn ' + (nav ? 'btn-parar' : 'btn-principal');
  desenharPontos(); if (!nav) lGuia.setLatLngs([]);
  setTimeout(ajustarMapa, 0);
}
async function manterTela() {
  if (!('wakeLock' in navigator)) return avisar('Mantenha a tela ligada: com ela apagada o navegador para o GPS.', 10);
  try { trava = await navigator.wakeLock.request('screen'); }
  catch (e) { avisar('Mantenha a tela ligada: com ela apagada o navegador para o GPS.', 10); }
}
function alarmar() {
  if (Date.now() - ultimoBip < 12000) return;
  ultimoBip = Date.now();
  if (navigator.vibrate) navigator.vibrate([300, 150, 300, 150, 300]);
  if (!audio) return;
  [0, .35].forEach(d => { const o = audio.createOscillator(), g = audio.createGain(); o.frequency.value = 880; g.gain.value = .25;
    o.connect(g).connect(audio.destination); o.start(audio.currentTime + d); o.stop(audio.currentTime + d + .2); });
}

function atualizar() {
  const agora = Date.now(), p = rastreador.pos, s = nav || selecao(), a = pontoDe(s.origem), b = pontoDe(s.destino);
  // indicador de sinal
  const prec = precisaoBruta === null ? '' : ` ±${Math.round(precisaoBruta)} m`;
  const [nivel, txt] = {
    off: ['off', 'GPS desligado'], buscando: ['medio', 'Buscando GPS'], negado: ['ruim', 'GPS negado'],
    bom: [precisaoBruta <= 10 ? 'bom' : 'medio', 'GPS' + prec], fraco: ['ruim', 'Sinal fraco' + prec],
    salto: ['medio', 'Conferindo posição'], perdido: ['ruim', 'Sem sinal GPS'] }[sinal];
  $('chip-gps').dataset.nivel = nivel; $('txt-gps').textContent = txt;

  const ab = a && b ? inverso(a, b) : null;
  const res = b && ab ? `${esc(a.nome)} → ${esc(b.nome)}: <b>${metros(ab.dist)}</b>, azimute ${ab.az.toFixed(1)}° (${cardeal(ab.az)})`
    : b ? `Destino: <b>${esc(b.nome)}</b>, a partir da sua posição.` : 'Selecione o destino para começar.';
  $('resumo-ab').innerHTML = res;
  const ate = p && b ? inverso(p, b) : null;
  const curso = rastreador.rumoAtual(agora), h = orientacao(), vel = rastreador.velocidade(agora);
  const dif = ate && curso ? dif180(ate.az - curso.graus) : null;
  const dec = declinacaoEm(p || b);
  $('d-az').textContent = ate ? `${ate.az.toFixed(1)}° ${cardeal(ate.az)}` : '—';
  $('d-rumo').textContent = curso ? `${graus(curso.graus)} ${cardeal(curso.graus)}` : '—';
  $('d-dif').textContent = dif === null ? '—' : `${Math.round(Math.abs(dif))}° ${dif >= 0 ? 'à direita' : 'à esquerda'}`;
  $('d-mag').textContent = ate && dec !== null ? graus(ate.az - dec) : '—';
  $('d-vel').textContent = p && vel !== null ? `${(vel * 3.6).toFixed(1)} km/h` : '—';
  $('d-prec').textContent = precisaoBruta === null ? '—' : `±${Math.round(precisaoBruta)} m`;
  $('d-ab').textContent = ab ? `${metros(ab.dist)} · ${graus(ab.az)} ${cardeal(ab.az)}` : '—';
  const desvio = ab && p ? desvioLinha(a, b, p) : null;
  $('d-desvio').textContent = desvio === null ? '—' : `${metros(Math.abs(desvio))} ${desvio >= 0 ? 'à direita' : 'à esquerda'}`;
  $('d-pos').textContent = p ? coord(p) + (sinal === 'bom' ? '' : ' (última confiável)') : ultima ? coord(ultima) + ' (salva, antiga)' : '—';
  $('d-destpos').textContent = b ? coord(b) : '—';

  desenharEu(); girarMapa();
  if (!nav || !b) return;

  const fresco = sinal === 'bom' && ate;
  const raio = p ? Math.max(8, Math.min(p.acc, 20)) : 8;
  const chegou = fresco && ate.dist <= raio;
  let estado = vigia.avaliar(dif ?? 0, curso ? curso.id : 0, agora, !!(fresco && curso && !chegou && ate.dist > p.acc * 1.5));
  let msg;
  if (chegou) { estado = 'chegou'; msg = `VOCÊ CHEGOU (margem de ±${Math.round(p.acc)} m)`; }
  else if (sinal === 'perdido') { estado = 'perdido'; msg = 'SINAL PERDIDO. TENTANDO RECUPERAR'; }
  else if (sinal === 'fraco') { estado = 'perdido'; msg = 'SINAL FRACO. POSIÇÃO NÃO CONFIÁVEL'; }
  else if (!p) msg = 'Aguardando GPS preciso';
  else if (estado === 'certa') msg = 'DIREÇÃO CORRETA';
  else if (estado === 'errada') { msg = 'VOCÊ ESTÁ INDO NA DIREÇÃO ERRADA'; alarmar(); }
  else if (estado === 'ajuste') msg = 'AJUSTE A DIREÇÃO';
  else msg = ate.dist <= p.acc * 1.5 ? 'PERTO: procure a marcação' : 'Caminhe alguns metros para conferir o rumo';
  const f = $('faixa'); if (f.textContent !== msg) f.textContent = msg; f.dataset.estado = estado;

  $('dist').textContent = ate ? metros(ate.dist) : '—';
  const seta = $('seta'), rel = ate && h ? dif180(ate.az - h.graus) : null;
  seta.classList.toggle('sem', rel === null || sinal !== 'bom');
  anguloSeta += dif180((rel ?? (ate ? ate.az : 0)) - anguloSeta); // gira sempre pelo lado mais curto
  seta.style.transform = `rotate(${anguloSeta}deg)`;
  $('fonte-rumo').textContent = !ate ? 'sem posição' : sinal !== 'bom' ? 'dados antigos' : h ? h.fonte : 'sem orientação: topo = norte';
  $('correcao').textContent = !ate ? 'Aguarde o sinal' : sinal !== 'bom' ? `Última leitura há ${Math.round((agora - ultimaBoa) / 1000)} s` :
    chegou ? 'Confira o marco no local' : rel === null ? `Siga o azimute ${graus(ate.az)} ${cardeal(ate.az)}` :
    Math.abs(rel) <= 15 ? 'Siga em frente' : Math.abs(rel) >= 150 ? 'Dê meia-volta' : `Vire ${Math.round(Math.abs(rel))}° à ${rel > 0 ? 'direita' : 'esquerda'}`;
  lGuia.setLatLngs(p ? [[p.lat, p.lon], [b.lat, b.lon]] : []);
}

/* ---------- pontos ---------- */
const persistir = () => gravar('topo_pontos', pontos);
function preencherSelects() {
  ['sel-pa', 'sel-pb', 'jal-pa', 'jal-pb', 'nav-origem', 'nav-dest'].forEach(id => {
    const s = $(id), v = s.value;
    s.innerHTML = (id === 'nav-origem' ? '<option value="eu">Minha posição atual</option>' : '<option value="">selecione</option>') +
      pontos.map(p => `<option value="${esc(p.id)}">${esc(p.nome)}</option>`).join('');
    s.value = v; if (s.selectedIndex < 0) s.selectedIndex = 0;
  });
}
function renderPontos() {
  preencherSelects();
  $('cont-pontos').textContent = `(${pontos.length})`;
  $('lista-pontos').innerHTML = pontos.length ? pontos.map((p, i) => `<li class="item"><b>${i + 1}</b><div class="txt"><b>${esc(p.nome)}</b><br>${p.lat.toFixed(7)}, ${p.lon.toFixed(7)}<br><small>Precisão: ${esc(p.prec)}${typeof p.prec === 'number' ? ' m' : ''}</small></div>
    <button data-ir="${esc(p.id)}">Ir</button><button data-del="${esc(p.id)}" aria-label="Apagar ${esc(p.nome)}">✕</button></li>`).join('')
    : '<li class="nota">Nenhum ponto salvo ainda.</li>';
  const marcados = ordemArea.filter(id => pontoDe(id)); ordemArea = marcados;
  $('area-checks').innerHTML = pontos.length ? pontos.map(p => `<label class="linha"><input type="checkbox" value="${esc(p.id)}" ${marcados.includes(String(p.id)) ? 'checked' : ''}><span>${esc(p.nome)}</span></label>`).join('')
    : '<p class="nota">Adicione pontos primeiro.</p>';
  desenharPontos(); atualizar();
}
function salvarPonto(nome, lat, lon, prec) {
  let id = Date.now(); while (pontoDe(id)) id++;
  pontos.push({ id, nome: nome || 'P' + (pontos.length + 1), lat, lon, prec });
  persistir(); renderPontos(); avisar('Ponto salvo.', 3);
}
function parsear() {
  const raw = $('coord-colar').value.trim();
  const m = raw.match(/^\(?\s*(-?\d+\.\d+|-?\d+)\s*[,;\s]\s*(-?\d+\.\d+|-?\d+)\s*\)?$/) || raw.match(/^\(?\s*(-?\d+,\d+)(?:\s*;\s*|,?\s+)(-?\d+,\d+)\s*\)?$/);
  const c = m && { lat: parseFloat(m[1].replace(',', '.')), lon: parseFloat(m[2].replace(',', '.')) };
  const ok = valido(c), v = $('preview-coord');
  v.hidden = !raw; v.textContent = ok ? `Latitude ${c.lat} · Longitude ${c.lon}` : 'Formato inválido. Ex.: -10.47479, -36.63794';
  return ok ? c : null;
}
function marcarGPS() {
  if (!navigator.geolocation || !window.isSecureContext) return avisar('GPS indisponível. Abra o app por um endereço https.', 0);
  const salvar = f => {
    if (f.acc > cfg.precisaoMax) return avisar(`Ponto não salvo: precisão de ±${Math.round(f.acc)} m. Vá para um local mais aberto e tente de novo.`, 10);
    salvarPonto($('nome-colar').value.trim(), f.lat, f.lon, Math.round(f.acc * 10) / 10); $('nome-colar').value = '';
  };
  if (rastreador.pos && sinal === 'bom') return salvar(rastreador.pos);
  avisar('Buscando posição precisa…', 0);
  navigator.geolocation.getCurrentPosition(p => salvar(leitura(p)), () => avisar('Não foi possível obter a posição.'), { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
}
function baixarArquivo(nome, texto, tipo) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([texto], { type: tipo })); a.download = nome; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function importar(arq) {
  try {
    const lista = JSON.parse(await arq.text()); let n = 0;
    lista.filter(valido).forEach(p => {
      if (pontos.some(q => q.lat === p.lat && q.lon === p.lon && q.nome === String(p.nome))) return;
      let id = Date.now() + n; while (pontoDe(id)) id++;
      pontos.push({ id, nome: String(p.nome || 'P' + (pontos.length + 1)), lat: p.lat, lon: p.lon, prec: p.prec ?? 'importado' }); n++;
    });
    persistir(); renderPontos(); avisar(`${n} ponto(s) importado(s).`);
  } catch (e) { avisar('Arquivo inválido. Use um arquivo exportado pelo TopoRural.'); }
}

/* ---------- cálculo, jalões, área ---------- */
const linha = (r, v) => `<div class="res"><span>${r}</span><b>${v}</b></div>`;
function par(ida, idb) {
  const a = pontoDe($(ida).value), b = pontoDe($(idb).value);
  if (!a || !b || a === b) { avisar('Selecione dois pontos diferentes.'); return null; }
  return [a, b, inverso(a, b)];
}
function calcular() {
  const r = par('sel-pa', 'sel-pb'); if (!r) return; const [a, b, g] = r, dec = declinacaoEm(a);
  $('res-calculo').innerHTML = linha('De → Para', `${esc(a.nome)} → ${esc(b.nome)}`) + linha('Distância', metros(g.dist)) +
    linha('Azimute', g.az.toFixed(2) + '°') + linha('Direção', cardeal(g.az)) + linha('Azimute inverso (B→A)', inverso(b, a).az.toFixed(2) + '°') +
    (dec === null ? '' : linha('Declinação magnética', `${Math.abs(dec).toFixed(1)}° ${dec < 0 ? 'oeste' : 'leste'}`) + linha('Na bússola (magnético)', norm360(g.az - dec).toFixed(1) + '°'));
  $('agulha').setAttribute('transform', `rotate(${g.az} 80 80)`);
  $('bussola-txt').textContent = `${g.az.toFixed(1)}° ${cardeal(g.az)}`;
}
function verNoMapa(pts) { irPara('navegar'); seguir = false; setTimeout(() => mapa.fitBounds(pts.map(p => [p.lat, p.lon]), { padding: [40, 40], maxZoom: 18 }), 50); }
function gerarJaloes() {
  const r = par('jal-pa', 'jal-pb'); if (!r) return; const [a, b, g] = r;
  const n = Math.min(50, Math.max(1, parseInt($('jal-num').value, 10) || 5));
  const lista = Array.from({ length: n }, (_, i) => interpolar(a, b, (i + 1) / (n + 1)));
  $('res-jaloes').innerHTML = `<div class="card"><h2>${n} jalões intermediários</h2>` + linha('Distância total', metros(g.dist)) +
    linha('Espaçamento', metros(g.dist / (n + 1))) + linha('Azimute', g.az.toFixed(2) + '°') +
    lista.map((j, i) => `<div class="item"><div class="txt"><b>Jalão ${i + 1}</b> · ${metros(g.dist * (i + 1) / (n + 1))} de ${esc(a.nome)}<br>${j.lat.toFixed(8)}, ${j.lon.toFixed(8)}</div><button data-jalao="${i}">Salvar</button></div>`).join('') +
    '<button class="btn" id="ver-jaloes">Ver no mapa</button></div>';
  $('res-jaloes').onclick = e => {
    const i = e.target.dataset.jalao;
    if (i !== undefined) salvarPonto(`Jalão ${+i + 1} ${a.nome}-${b.nome}`, lista[i].lat, lista[i].lon, 'jalão');
    if (e.target.id === 'ver-jaloes') {
      cExtra.clearLayers(); lista.forEach((j, k) => L.marker([j.lat, j.lon], { icon: rotulo(k + 1, 'p') }).addTo(cExtra));
      L.polyline([[a.lat, a.lon], [b.lat, b.lon]], { color: '#e8590c', dashArray: '4 6' }).addTo(cExtra); verNoMapa([a, b]);
    }
  };
}
let ordemArea = [];
function calcularArea() {
  const sel = ordemArea.map(pontoDe).filter(Boolean);
  if (sel.length < 3) return avisar('Selecione pelo menos 3 pontos.');
  let soma = 0, per = 0;
  sel.forEach((p, i) => { const q = sel[(i + 1) % sel.length];
    soma += dif180(q.lon - p.lon) * Math.PI / 180 * (2 + Math.sin(p.lat * Math.PI / 180) + Math.sin(q.lat * Math.PI / 180));
    per += inverso(p, q).dist; });
  const m2 = Math.abs(soma * 6371000 ** 2 / 2), ha = m2 / 10000;
  $('res-area').innerHTML = `<div class="card"><div class="grande">${ha.toFixed(4)} ha</div>` + linha('Metros quadrados', m2.toFixed(0) + ' m²') +
    linha('Alqueires paulistas', (ha / 2.42).toFixed(4)) + linha('Perímetro', metros(per)) + linha('Pontos usados', sel.length) + '<button class="btn" id="ver-area">Ver no mapa</button></div>';
  $('ver-area').onclick = () => { cExtra.clearLayers(); L.polygon(sel.map(p => [p.lat, p.lon]), { color: '#146c2e' }).addTo(cExtra); verNoMapa(sel); };
}

/* ---------- mapa offline e trilha ---------- */
const CACHE_MAPA = 'topo-mapa';
async function infoCache() {
  if (!('caches' in window) || !navigator.serviceWorker?.controller) { $('info-cache').textContent = 'Cache offline ainda inativo. Instale o app por https e recarregue uma vez.'; return; }
  const n = (await (await caches.open(CACHE_MAPA)).keys()).length;
  $('info-cache').textContent = `${n} blocos de mapa guardados neste aparelho. Onde não houver bloco, aparecem só a grade, seus pontos e a trilha.`;
}
async function baixarArea() {
  const out = $('info-baixar');
  if (!cfg.url || !cfg.permite) return out.textContent = 'Informe um servidor próprio e confirme que ele autoriza download. O OpenStreetMap padrão não autoriza.';
  if (!('caches' in window)) return out.textContent = 'Este navegador não permite guardar mapas.';
  const b = mapa.getBounds(), z0 = Math.min(19, Math.round(mapa.getZoom())), urls = [];
  for (let z = z0; z <= Math.min(18, z0 + 3); z++) {
    const n = 2 ** z, x = lon => Math.floor((lon + 180) / 360 * n), y = lat => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * n);
    for (let i = x(b.getWest()); i <= x(b.getEast()); i++) for (let j = y(b.getNorth()); j <= y(b.getSouth()); j++)
      urls.push(L.Util.template(cfg.url, { z, x: i, y: j, s: 'a', r: '' }));
  }
  if (!urls.length || urls.length > 1500) return out.textContent = `Área grande ou zoom inadequado (${urls.length} blocos, máximo 1500). Aproxime o mapa.`;
  const c = await caches.open(CACHE_MAPA); let ok = 0;
  for (let i = 0; i < urls.length; i++) {
    try { const r = await fetch(urls[i], { mode: 'cors' }); if (r.ok) { await c.put(urls[i], r); ok++; } } catch (e) {}
    out.textContent = `Baixando ${i + 1} de ${urls.length}…`;
  }
  out.textContent = `${ok} de ${urls.length} blocos armazenados.` + (ok < urls.length ? ' A área está incompleta.' : ''); infoCache();
}
function exportarGPX() {
  if (!trilha.length) return avisar('Não há trilha gravada.');
  baixarArquivo('trilha-toporural.gpx', `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="TopoRural" xmlns="http://www.topografix.com/GPX/1/1"><trk>${
    trilha.map(s => `<trkseg>${s.map(p => `<trkpt lat="${p[0]}" lon="${p[1]}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('')}</trkseg>`).join('')}</trk></gpx>`, 'application/gpx+xml');
}

/* ---------- interface ---------- */
function irPara(pg) {
  document.querySelectorAll('.pagina').forEach(e => e.classList.toggle('ativa', e.id === 'pg-' + pg));
  document.querySelectorAll('.aba').forEach(e => e.classList.toggle('ativa', e.dataset.pg === pg));
  if (pg === 'navegar') setTimeout(ajustarMapa, 0);
}
document.querySelectorAll('.aba').forEach(e => e.onclick = () => irPara(e.dataset.pg));
$('btn-nav').onclick = () => nav ? encerrar() : iniciar();
['nav-origem', 'nav-dest'].forEach(id => $(id).onchange = () => { cExtra.clearLayers(); desenharPontos(); seguir = false; enquadrar(); atualizar(); });
$('btn-mais').onclick = () => mapa.zoomIn();
$('btn-menos').onclick = () => mapa.zoomOut();
$('btn-centro').onclick = () => {
  seguir = true; if (watchId === null) { ligarBussola(); ligarGPS(); }
  const p = rastreador.pos || ultima; if (p) mapa.setView([p.lat, p.lon], Math.max(mapa.getZoom(), 17));
};
$('btn-rot').onclick = () => {
  if (!girar && !orientacao()) return avisar('Para girar o mapa é preciso orientação: inicie a navegação e caminhe alguns metros.');
  girar = !girar; seguir = true;
  $('btn-rot').setAttribute('aria-pressed', girar); $('btn-rot').textContent = girar ? '↑' : 'N↑';
  ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom'].forEach(k => mapa[k][girar ? 'disable' : 'enable']());
  ajustarMapa(); const p = rastreador.pos || ultima; if (p) mapa.setView([p.lat, p.lon], mapa.getZoom(), { animate: false });
};
$('btn-info').onclick = () => $('btn-info').setAttribute('aria-pressed', $('detalhes').classList.toggle('aberto'));
$('btn-mapa-opc').onclick = () => { infoCache(); $('opcoes').showModal(); };
$('chip-gps').onclick = () => { $('aviso').hidden = true; if (watchId === null) { ligarGPS(); } ajustarMapa(); };
$('btn-fechar').onclick = () => $('opcoes').close();
$('btn-tema').onclick = () => { cfg.tema = cfg.tema === 'dia' ? 'noite' : 'dia'; document.documentElement.dataset.tema = cfg.tema; gravar('topo_cfg', cfg); };
$('op-prec').onchange = e => { cfg.precisaoMax = +e.target.value; gravar('topo_cfg', cfg); };
$('op-seta').onchange = e => { cfg.seta = e.target.value; gravar('topo_cfg', cfg); atualizar(); };
$('op-url').onchange = e => {
  const v = e.target.value.trim();
  if (v && !(v.startsWith('https://') && ['{z}', '{x}', '{y}'].every(t => v.includes(t)))) return avisar('Use um endereço https com {z}, {x} e {y}.');
  if (/openstreetmap\.org/.test(v)) { e.target.value = ''; return avisar('Os servidores do OpenStreetMap não permitem download offline.'); }
  cfg.url = v; gravar('topo_cfg', cfg); trocarBase();
};
$('op-permite').onchange = e => { cfg.permite = e.target.checked; gravar('topo_cfg', cfg); };
$('btn-baixar').onclick = baixarArea;
$('btn-gpx').onclick = exportarGPX;
$('btn-limpar-trilha').onclick = () => { if (!confirm('Apagar a trilha percorrida?')) return; trilha = []; gravar('topo_trilha', trilha); desenharTrilha(); };
$('btn-marcar').onclick = marcarGPS;
$('coord-colar').oninput = parsear;
$('btn-colado').onclick = () => {
  const c = parsear(); if (!c) return avisar('Cole coordenadas válidas.');
  salvarPonto($('nome-colar').value.trim(), c.lat, c.lon, 'Maps'); $('nome-colar').value = $('coord-colar').value = ''; $('preview-coord').hidden = true;
};
$('btn-manual').onclick = () => {
  const c = { lat: parseFloat($('lat-manual').value), lon: parseFloat($('lon-manual').value) };
  if (!valido(c)) return avisar('Coordenadas inválidas.');
  salvarPonto($('nome-colar').value.trim(), c.lat, c.lon, 'manual'); $('nome-colar').value = $('lat-manual').value = $('lon-manual').value = '';
};
$('lista-pontos').onclick = e => {
  const { ir, del } = e.target.dataset;
  if (ir) { if (nav) encerrar(); $('nav-origem').value = EU; $('nav-dest').value = ir; irPara('navegar'); desenharPontos(); seguir = false; setTimeout(enquadrar, 50); atualizar(); }
  if (del) {
    if (!confirm('Apagar este ponto?')) return;
    if (nav && (nav.destino === del || nav.origem === del)) encerrar();
    pontos = pontos.filter(p => String(p.id) !== del); persistir(); cExtra.clearLayers(); renderPontos();
  }
};
$('btn-limpar').onclick = () => { if (!confirm('Apagar todos os pontos?')) return; if (nav) encerrar(); pontos = []; persistir(); cExtra.clearLayers(); renderPontos(); };
$('btn-exportar').onclick = () => pontos.length ? baixarArquivo('pontos-toporural.json', JSON.stringify(pontos, null, 2), 'application/json') : avisar('Não há pontos para exportar.');
$('arq-importar').onchange = e => { if (e.target.files[0]) importar(e.target.files[0]); e.target.value = ''; };
$('btn-calc').onclick = calcular;
$('btn-jaloes').onclick = gerarJaloes;
$('area-checks').onchange = e => { ordemArea = ordemArea.filter(i => i !== e.target.value); if (e.target.checked) ordemArea.push(e.target.value); };
$('btn-area').onclick = calcularArea;

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || watchId === null) return;
  navigator.geolocation.clearWatch(watchId); watchId = null; ligarGPS(); if (nav) manterTela();
});
addEventListener('resize', ajustarMapa);

document.documentElement.dataset.tema = cfg.tema;
$('op-prec').value = cfg.precisaoMax; $('op-seta').value = cfg.seta; $('op-url').value = cfg.url; $('op-permite').checked = cfg.permite;
criarMapa(); renderPontos(); desenharTrilha();
const salva = ler('topo_nav', null);
if (salva && pontoDe(salva.destino)) { $('nav-origem').value = salva.origem; $('nav-dest').value = salva.destino; desenharPontos(); avisar('Havia uma navegação em andamento. Toque em INICIAR para retomar.', 0); }
setTimeout(() => { ajustarMapa(); enquadrar(); atualizar(); }, 0);
setInterval(vigiarSinal, 3000);
if ('serviceWorker' in navigator && window.isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => avisar('Não foi possível ativar o modo offline.'));
navigator.storage?.persist?.().catch(() => {});
