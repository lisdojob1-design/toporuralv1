// Cálculos geodésicos, filtro de GPS e lógica de alerta. Sem dependência de tela.
(function (raiz) {
  'use strict';
  const RAD = Math.PI / 180, A = 6378137, F = 1 / 298.257223563, B = A * (1 - F);
  const norm360 = a => ((a % 360) + 360) % 360;
  const dif180 = a => { const d = norm360(a); return d > 180 ? d - 360 : d; };

  // Vincenty inverso (WGS84): distância em metros e azimute verdadeiro inicial
  function inverso(p1, p2) {
    const L = dif180(p2.lon - p1.lon) * RAD;
    const U1 = Math.atan((1 - F) * Math.tan(p1.lat * RAD)), U2 = Math.atan((1 - F) * Math.tan(p2.lat * RAD));
    const s1 = Math.sin(U1), c1 = Math.cos(U1), s2 = Math.sin(U2), c2 = Math.cos(U2);
    let l = L, ant, i = 0, sS, cS, sig, c2a, c2m, sl, cl;
    do {
      sl = Math.sin(l); cl = Math.cos(l);
      sS = Math.hypot(c2 * sl, c1 * s2 - s1 * c2 * cl);
      if (sS === 0) return { dist: 0, az: 0 };
      cS = s1 * s2 + c1 * c2 * cl; sig = Math.atan2(sS, cS);
      const sa = c1 * c2 * sl / sS; c2a = 1 - sa * sa;
      c2m = c2a ? cS - 2 * s1 * s2 / c2a : 0;
      const C = F / 16 * c2a * (4 + F * (4 - 3 * c2a));
      ant = l;
      l = L + (1 - C) * F * sa * (sig + C * sS * (c2m + C * cS * (-1 + 2 * c2m * c2m)));
    } while (Math.abs(l - ant) > 1e-12 && ++i < 100);
    const u = c2a * (A * A - B * B) / (B * B);
    const k = 1 + u / 16384 * (4096 + u * (-768 + u * (320 - 175 * u)));
    const m = u / 1024 * (256 + u * (-128 + u * (74 - 47 * u)));
    const ds = m * sS * (c2m + m / 4 * (cS * (-1 + 2 * c2m * c2m) - m / 6 * c2m * (-3 + 4 * sS * sS) * (-3 + 4 * c2m * c2m)));
    return { dist: B * k * (sig - ds), az: norm360(Math.atan2(c2 * sl, c1 * s2 - s1 * c2 * cl) / RAD) };
  }

  // Ponto a uma distância e azimute (para os jalões). Raio local do elipsoide.
  function interpolar(p1, p2, frac) {
    let lo = { lat: p1.lat + (p2.lat - p1.lat) * frac, lon: p1.lon + dif180(p2.lon - p1.lon) * frac };
    const total = inverso(p1, p2);
    for (let i = 0; i < 4; i++) { // ajusta sobre a geodésica
      const r = inverso(p1, lo);
      const erroAz = dif180(total.az - r.az) * RAD, erroD = total.dist * frac - r.dist;
      const az = total.az * RAD, lado = r.dist * erroAz;
      const n = erroD * Math.cos(az) - lado * Math.sin(az), e = erroD * Math.sin(az) + lado * Math.cos(az);
      lo = { lat: lo.lat + n / 111320, lon: lo.lon + e / (111320 * Math.cos(lo.lat * RAD)) };
    }
    return lo;
  }

  const DIRS = ['N','NNE','NE','ENE','L','ESE','SE','SSE','S','SSO','SO','OSO','O','ONO','NO','NNO'];
  const cardeal = az => DIRS[Math.round(norm360(az) / 22.5) % 16];

  // Desvio lateral em relação à linha A→B (positivo = à direita da linha)
  function desvioLinha(a, b, p) {
    const ab = inverso(a, b), ap = inverso(a, p);
    return ap.dist * Math.sin((ap.az - ab.az) * RAD);
  }

  // Filtro: precisão mínima, rejeição de saltos, Kalman simples e rumo por deslocamento
  class Rastreador {
    constructor(opc) { this.opc = opc || { precisaoMax: 25 }; this.reset(); }
    reset() { this.pos = null; this.P = 0; this.ancora = null; this.rumo = null; this.rumoT = 0; this.vel = null; this.saltos = []; this.ultimoT = 0; this.trecho = null; this.validade = 20000; }
    receber(f) {
      if (!(f.acc <= this.opc.precisaoMax)) return { tipo: 'fraco' };
      if (this.pos && f.t <= this.ultimoT) return { tipo: 'repetido' };
      if (this.pos) {
        const dt = (f.t - this.ultimoT) / 1000, d = inverso(this.pos, f).dist;
        if (d > 2 * (f.acc + this.pos.acc) && d / dt > 6) {
          const u = this.saltos[this.saltos.length - 1];
          if (u && inverso(u, f).dist > Math.max(f.acc + u.acc, 6 * (f.t - u.t) / 1000)) this.saltos = [];
          this.saltos.push(f);
          if (this.saltos.length < 4) return { tipo: 'salto' };
          this.reset(); // várias leituras coerentes no novo local: era a posição antiga que estava errada
        }
      }
      this.saltos = [];
      if (!this.pos || f.t - this.ultimoT > 30000) {
        this.pos = { lat: f.lat, lon: f.lon, acc: f.acc, t: f.t }; this.P = f.acc * f.acc;
        this.ancora = this.pos; this.rumo = null; this.vel = null; this.trecho = null;
      } else {
        const dt = (f.t - this.ultimoT) / 1000, r = Math.max(f.acc, 3);
        this.P += 3.2 * dt + (f.vel > 0 ? (f.vel * dt) ** 2 : 0);
        const k = this.P / (this.P + r * r / 4);
        this.pos = { lat: this.pos.lat + k * (f.lat - this.pos.lat), lon: this.pos.lon + k * dif180(f.lon - this.pos.lon), acc: f.acc, t: f.t };
        this.P *= 1 - k;
      }
      this.ultimoT = f.t;
      const desl = inverso(this.ancora, this.pos), seg = (f.t - this.ancora.t) / 1000;
      const limiar = Math.max(8, Math.min(f.acc, 25) * 1.2);
      if (f.vel >= 0.7 && Number.isFinite(f.rumo)) { // rumo do próprio receptor (Doppler)
        this.rumo = f.rumo; this.rumoT = f.t; this.validade = 20000; this.vel = f.vel; this.ancora = this.pos; this.trecho = null;
      } else if (desl.dist >= limiar && !(f.vel < 0.3)) {
        // o rumo só vale quando dois trechos seguidos apontam para o mesmo lado (oscilação parada não faz isso)
        const v = desl.dist / Math.max(seg, 1), ant = this.trecho;
        if (v >= 0.2 && v < 8) {
          if (ant && Math.abs(dif180(desl.az - ant.az)) <= 45 && f.t - ant.t <= 90000) {
            const x = Math.sin(desl.az * RAD) + Math.sin(ant.az * RAD), y = Math.cos(desl.az * RAD) + Math.cos(ant.az * RAD);
            this.rumo = norm360(Math.atan2(x, y) / RAD); this.rumoT = f.t; this.vel = v;
            this.validade = Math.min(60000, Math.max(20000, seg * 1500));
          } else this.rumo = null;
          this.trecho = { az: desl.az, t: f.t };
        }
        this.ancora = this.pos;
      } else if (seg > 60) { this.ancora = this.pos; this.vel = 0; this.trecho = null; }
      if (Number.isFinite(f.vel) && f.vel >= 0) this.vel = f.vel;
      return { tipo: 'ok', pos: this.pos };
    }
    rumoAtual(agora) {
      if (this.rumo === null || agora - this.rumoT > this.validade) return null;
      return { graus: this.rumo, id: this.rumoT };
    }
    velocidade(agora) { return this.rumo !== null && agora - this.rumoT > this.validade ? 0 : this.vel; }
  }

  // Alerta com tolerância, confirmação por tempo e por duas leituras de rumo
  class Vigia {
    constructor() { this.reset(); }
    reset() { this.estado = 'indefinido'; this.desde = null; this.primeiro = null; }
    avaliar(dif, idRumo, agora, confiavel) {
      if (!confiavel) { this.reset(); return this.estado; }
      const d = Math.abs(dif);
      if (d > 60) {
        if (this.desde === null) { this.desde = agora; this.primeiro = idRumo; }
        if (agora - this.desde >= 4000 && idRumo !== this.primeiro) this.estado = 'errada';
        else if (this.estado !== 'errada') this.estado = 'ajuste';
      } else if (d <= 35) { this.estado = 'certa'; this.desde = null; }
      else { this.desde = null; if (!(this.estado === 'errada' && d > 45)) this.estado = 'ajuste'; }
      return this.estado;
    }
  }

  const api = { norm360, dif180, inverso, interpolar, cardeal, desvioLinha, Rastreador, Vigia };
  if (typeof module !== 'undefined') module.exports = api; else raiz.Geo = api;
})(this);
