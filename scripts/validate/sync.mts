// Testes da camada de sincronização (Etapa 2.2): mesclagem pura + motor com aparelhos, rede e timers falsos.
import { MAX_VALUE_BYTES, SYNC_FORMAT, canon, mergeHub, mergeList, pickLww, reconcile, sanitizeHub, type Hub, type Json } from "@/lib/sync/merge";
import { CONFLICT_PREFIX, META_KEY, SyncEngine, type RemoteRow, type RemoteStore } from "@/lib/sync/engine";
import { buildBackup } from "@/lib/backup";

let fails = 0, total = 0;
const ok = (nome: string, cond: boolean, det = "") => { total++; console.log((cond ? "✓ " : "✗ ") + nome + (cond ? "" : "  → " + det)); if (!cond) fails++; };
const HUB = "cheatdev:hub:v1", ESS = "cheatdev:essencial:v1", FAV = "cheatdev:favs", LAB = "cheatdev:lab:v1", WHEEL = "cheatdev:hub:wheel:v1";
const D1 = "2026-01-01T10:00:00.000Z", D2 = "2026-02-01T10:00:00.000Z", D3 = "2026-03-01T10:00:00.000Z";
const hub = (solved: Record<string, string> = {}, tries: Record<string, number> = {}, days: string[] = []): Hub => ({ solved, tries, days });
const fav = (href: string) => ({ href, title: href, lang: "css", langTitle: "CSS", summary: "" });

/* ================= 1. mesclagem pura ================= */
{
  const m = mergeHub(null, hub({ a: D2, b: D1 }, { a: 3, b: 1 }, ["2026-02-01"]), hub({ a: D1, c: D3 }, { a: 5, c: 2 }, ["2026-01-01", "2026-02-01"]));
  ok("hub: solved = união, vale a data mais antiga", JSON.stringify(m.solved) === JSON.stringify({ a: D1, b: D1, c: D3 }));
  ok("hub: tries = máximo; days = união ordenada", m.tries.a === 5 && m.tries.b === 1 && m.tries.c === 2 && m.days.join() === "2026-01-01,2026-02-01");
  const base = hub({ a: D1, b: D1 }, { a: 1 }, ["2026-01-01"]);
  const apagou = mergeHub(base, hub(), base); // reset local; remoto não mexeu
  ok("hub: um 'zerar progresso' local se propaga (3 vias)", Object.keys(apagou.solved).length === 0 && apagou.days.length === 0 && Object.keys(apagou.tries).length === 0);
  const apagouMasRemotoResolveu = mergeHub(base, hub(), hub({ a: D1, b: D1, z: D2 }, { a: 1 }, ["2026-01-01"]));
  ok("hub: o que o outro aparelho resolveu depois de zerar é mantido", JSON.stringify(Object.keys(apagouMasRemotoResolveu.solved)) === '["z"]');
  const semBase = mergeHub(null, hub(), base);
  ok("sem base (primeiro login), nada é apagado: vira união", Object.keys(semBase.solved).length === 2);

  const A = [fav("/a"), fav("/b")], B = [fav("/b"), fav("/c")];
  ok("favoritos: união por href, sem duplicar (o que é só local vai na frente)", mergeList("favs", null, A as Json[], B as Json[]).map((x) => (x as { href: string }).href).join() === "/a,/b,/c");
  ok("listas: a união é a mesma como conjunto, em qualquer ordem dos lados", [mergeList("ids", null, ["a", "b"], ["b", "c"]), mergeList("ids", null, ["b", "c"], ["a", "b"])].every((x) => x.slice().sort().join() === "a,b,c"));
  ok("listas: com a ordem canônica do servidor, repetir a mescla não muda nada (sem ping-pong)", (() => { const srv = ["a", "b", "c"], loc = ["c", "a", "b"]; const m1 = mergeList("ids", null, loc, srv); return canon(m1) === canon(srv) && canon(mergeList("ids", null, m1, srv)) === canon(srv); })());
  const baseL = [fav("/a"), fav("/b")] as Json[];
  const semB = mergeList("favs", baseL, [fav("/a")] as Json[], baseL); // local desfavoritou /b
  ok("favoritos: desfavoritar num aparelho se propaga (não ressuscita)", semB.length === 1 && (semB[0] as { href: string }).href === "/a");
  const concorrente = mergeList("ids", ["x", "y"], ["x"], ["x", "y", "z"]); // local tirou y, remoto adicionou z
  ok("Essencial: remover y e adicionar z em aparelhos diferentes dá [x, z]", concorrente.join() === "x,z");

  ok("lww: só o local mudou → local", pickLww("b", "n", "b", 5, 1) === "local");
  ok("lww: só o remoto mudou → remoto", pickLww("b", "b", "n", 5, 1) === "remote");
  ok("lww: os dois mudaram → o mais recente", pickLww("b", "l", "r", 10, 5) === "local" && pickLww("b", "l", "r", 5, 10) === "remote");
  ok("lww: empate de relógio → remoto (todos convergem)", pickLww(null, "l", "r", 7, 7) === "remote");
  ok("lww: iguais → nada a fazer", pickLww("b", "x", "x", 1, 2) === "same");
}

/* ---- dado remoto ruim, versão, tamanho ---- */
{
  const rem = (value: unknown, version = 1) => ({ value, version });
  const base = { key: HUB, base: null, localAt: 0, remoteAt: 0 };
  const loc = JSON.stringify(hub({ a: D1 }));
  for (const [nome, lixo] of [["texto", "oops"], ["número", 42], ["array no lugar de objeto", [1, 2]], ["null", null]] as [string, unknown][]) {
    const r = reconcile({ ...base, local: loc, remote: rem(lixo) });
    ok(`remoto corrompido (${nome}): mantém o local e conserta o servidor`, r.note === "repaired-remote" && r.writeLocal === undefined && !!r.push);
  }
  const sujo = reconcile({ ...base, local: loc, remote: rem({ solved: { b: D2, "BAD KEY": D2, c: 123, d: "não é data" }, tries: { b: -1, e: 1.5, f: 2 }, days: ["2026-01-05", "ontem", 7] }) });
  const m = JSON.parse(sujo.writeLocal!) as Hub;
  ok("remoto parcialmente sujo: só as entradas válidas entram", Object.keys(m.solved).sort().join() === "a,b" && m.tries.f === 2 && !("b" in m.tries) && !("e" in m.tries) && m.days.join() === "2026-01-05");
  const poluido = JSON.parse('{"solved":{"__proto__":"2026-01-01T00:00:00Z","constructor":"2026-01-01T00:00:00Z","ok":"2026-01-01T00:00:00Z"},"tries":{},"days":[]}');
  const s = sanitizeHub(poluido)!;
  ok("chaves perigosas (__proto__, constructor) são descartadas", Object.keys(s.solved).join() === "ok" && ({} as Record<string, unknown>).polluted === undefined && Object.getPrototypeOf(s.solved) === Object.prototype);
  const localLixo = reconcile({ ...base, local: "{quebrado", remote: rem(hub({ z: D1 })) });
  ok("local corrompido: traz o remoto", localLixo.note === "local-corrupt" && JSON.parse(localLixo.writeLocal!).solved.z === D1);
  const novo = reconcile({ ...base, local: loc, remote: rem(hub({ z: D1 }), SYNC_FORMAT + 1) });
  ok("versão mais nova no servidor: não mexe em nada (nem local nem remoto)", novo.note === "newer-format" && novo.writeLocal === undefined && novo.push === undefined);
  ok("o limite do código é o mesmo da coluna no banco (256 KB)", MAX_VALUE_BYTES === 262144);
  const gigante = { solved: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`id-${i}`, D1])), pad: "x".repeat(262144) }; // literal de propósito: não depende da constante testada
  const g = reconcile({ ...base, local: loc, remote: rem(gigante) });
  ok("payload remoto gigante (> 256 KB) é ignorado como corrompido", g.note === "repaired-remote" && g.writeLocal === undefined);
  const grandeLocal = reconcile({ key: LAB, base: null, localAt: 1, remoteAt: 0, local: JSON.stringify({ project: { html: "x".repeat(262144 + 10), css: "", js: "" } }), remote: null });
  ok("valor local gigante não é enviado (o banco recusaria)", grandeLocal.note === "too-large" && grandeLocal.push === undefined);
  const desconhecida = reconcile({ key: "cheatdev:theme", local: "dark", remote: null, base: null, localAt: 0, remoteAt: 0 });
  ok("chave fora da lista não é tocada", desconhecida.note === "unknown-key");
  const get = (o: Record<string, string>, k: string) => o[k]; // índice por variável: evita o tipo do método herdado
  const herdado = mergeHub(null, hub({ toString: D1, hasOwnProperty: D2 }), hub({ valueOf: D3 }));
  ok("nomes herdados do protótipo (toString, valueOf...) são tratados como chaves comuns", Object.keys(herdado.solved).sort().join() === "hasOwnProperty,toString,valueOf" && get(herdado.solved, "toString") === D1 && get(herdado.solved, "valueOf") === D3);
  const b1 = reconcile({ key: HUB, base: null, localAt: 0, remoteAt: 0, local: '{"solved":{"a":"' + D1 + '"},"tries":{},"days":[]}', remote: rem({ days: [], tries: {}, solved: { a: D1 } }) });
  ok("mesmo conteúdo com chaves em outra ordem (como o jsonb devolve) é 'igual'", b1.note === "same" && b1.push === undefined && b1.writeLocal === undefined);
}

/* ---- propriedades: comutativa e idempotente (aleatório, semente fixa) ---- */
{
  let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const ids = ["a", "b", "c", "d", "e"], dates = [D1, D2, D3], days = ["2026-01-01", "2026-02-02", "2026-03-03"];
  const rh = (): Hub => hub(Object.fromEntries(ids.filter(() => rnd() < 0.5).map((i) => [i, pick(dates)])), Object.fromEntries(ids.filter(() => rnd() < 0.5).map((i) => [i, Math.floor(rnd() * 9)])), days.filter(() => rnd() < 0.5));
  let bad = 0;
  for (let i = 0; i < 500; i++) {
    const a = rh(), b = rh(), c = rh();
    const ab = canon(mergeHub(null, a, b)), ba = canon(mergeHub(null, b, a));
    const idem = canon(mergeHub(null, mergeHub(null, a, b), b)) === ab;
    const assoc = canon(mergeHub(null, mergeHub(null, a, b), c)) === canon(mergeHub(null, a, mergeHub(null, b, c)));
    if (ab !== ba || !idem || !assoc) bad++;
  }
  ok("hub: mesclar é comutativo, idempotente e associativo (500 casos)", bad === 0, `${bad} falhas`);
}

/* ================= 2. motor com aparelhos falsos ================= */
let T = 1_800_000_000_000; // relógio global (ms)
class Mem { m = new Map<string, string>(); failSet = false;
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { if (this.failSet) throw new Error("QuotaExceeded"); this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); } get length() { return this.m.size; } key(i: number) { return [...this.m.keys()][i] ?? null; } }
class Server implements RemoteStore {
  rows = new Map<string, RemoteRow>(); pulls = 0; pushes: string[][] = []; failPull: unknown[] = []; failPush: unknown[] = []; hold: Promise<void> | null = null; active = 0; maxActive = 0;
  async pull() { this.active++; this.maxActive = Math.max(this.maxActive, this.active); this.pulls++;
    try { if (this.hold) await this.hold; const f = this.failPull.shift(); if (f) throw f;
      return [...this.rows.values()].map((r) => ({ ...r, value: JSON.parse(canon(r.value)) })); } finally { this.active--; } } // o Postgres devolve jsonb reordenado
  async push(rows: { key: string; value: Json; version: number }[]) { const f = this.failPush.shift(); if (f) throw f;
    this.pushes.push(rows.map((r) => r.key)); for (const r of rows) this.rows.set(r.key, { key: r.key, value: JSON.parse(canon(r.value)), version: r.version, updated_at: new Date(T).toISOString() }); }
}
class Clock { timers: { at: number; fn: () => void; id: number }[] = []; n = 0; delays: number[] = [];
  set = (fn: () => void, ms: number) => { const id = ++this.n; this.delays.push(ms); this.timers.push({ at: T + ms, fn, id }); return id; };
  clear = (h: unknown) => { this.timers = this.timers.filter((t) => t.id !== h); };
  async advance(ms: number) { const end = T + ms; for (;;) { const due = this.timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]; if (!due) break; this.timers = this.timers.filter((t) => t !== due); T = Math.max(T, due.at); due.fn(); await settle(); } T = end; await settle(); } }
const settle = () => new Promise<void>((r) => setImmediate(r));

function device(server: Server, userId = "u1", opts: Partial<ConstructorParameters<typeof SyncEngine>[0]> = {}) {
  const storage = new Mem(), clock = new Clock(), changed: string[][] = [];
  const engine = new SyncEngine({ storage, remote: server, now: () => T, setTimer: clock.set, clearTimer: clock.clear, isOnline: () => true, onLocalChange: (k) => changed.push(k), ...opts });
  const info = engine.bind(userId);
  const w = (k: string, v: unknown) => { storage.setItem(k, JSON.stringify(v)); engine.notifyLocalChange(); };
  const rd = <X,>(k: string, d: X): X => { const r = storage.getItem(k); return r === null ? d : JSON.parse(r); };
  return { storage, clock, engine, changed, info,
    solve(id: string, iso = new Date(T).toISOString()) { const h = rd<Hub>(HUB, hub()); h.solved[id] = iso; const d = iso.slice(0, 10); if (!h.days.includes(d)) h.days.push(d); w(HUB, h); },
    tryOnce(id: string) { const h = rd<Hub>(HUB, hub()); h.tries[id] = (h.tries[id] ?? 0) + 1; w(HUB, h); },
    reset() { w(HUB, hub()); },
    toggle(k: string, id: string, asFav = false) { const l = rd<unknown[]>(k, []); const has = l.some((x) => (asFav ? (x as { href: string }).href : x) === id); w(k, has ? l.filter((x) => (asFav ? (x as { href: string }).href : x) !== id) : asFav ? [fav(id), ...l] : [...l, id]); },
    hub: () => rd<Hub>(HUB, hub()), ess: () => rd<string[]>(ESS, []), favs: () => rd<{ href: string }[]>(FAV, []).map((f) => f.href),
  };
}

{ // dois aparelhos, dados diferentes, offline um do outro
  const s = new Server(), A = device(s), B = device(s);
  A.solve("html-titulos", D1); A.toggle(ESS, "tag-p"); B.solve("css-azul", D2); B.toggle(ESS, "tag-a");
  await A.engine.flush(); await B.engine.flush(); await A.engine.flush();
  ok("dois aparelhos: o progresso dos dois aparece nos dois", JSON.stringify(Object.keys(A.hub().solved).sort()) === '["css-azul","html-titulos"]' && JSON.stringify(Object.keys(B.hub().solved).sort()) === '["css-azul","html-titulos"]');
  ok("dois aparelhos: Essencial unido nos dois", A.ess().sort().join() === "tag-a,tag-p" && B.ess().sort().join() === "tag-a,tag-p");
  ok("onLocalChange avisa a interface das chaves gravadas", A.changed.flat().includes(HUB));
  const pushesAntes = s.pushes.length; await A.engine.flush(); await B.engine.flush();
  ok("depois de convergir, sincronizar de novo não envia nada (sem laço de escrita)", s.pushes.length === pushesAntes);
}

{ // conta nova com progresso local (primeiro login) e segundo navegador
  const s = new Server(), A = device(s, "u9");
  ok("primeiro login é detectado", A.info.firstLogin === true && A.info.accountSwitch === false);
  A.solve("js-soma", D1); A.solve("js-media", D2); A.toggle(FAV, "/css/flex", true);
  const ins = await A.engine.inspect();
  ok("inspect() mostra o que há aqui e na conta, sem alterar nada", ins.local.solved === 2 && ins.local.favs === 1 && ins.remote.solved === 0 && s.rows.size === 0);
  const r = await A.engine.flush();
  ok("importa o progresso local para a conta nova", r.ok && s.rows.has(HUB) && s.rows.has(FAV) && r.pushed.includes(HUB));
  const B = device(s, "u9"); await B.engine.flush();
  ok("outro navegador da mesma conta recebe tudo", Object.keys(B.hub().solved).length === 2 && B.favs().join() === "/css/flex");
}

{ // remoções se propagam entre aparelhos
  const s = new Server(), A = device(s), B = device(s);
  A.toggle(ESS, "x"); A.toggle(ESS, "y"); A.toggle(FAV, "/a", true); await A.engine.flush(); await B.engine.flush();
  A.toggle(ESS, "y"); A.toggle(FAV, "/a", true); B.toggle(ESS, "z"); // A remove; B adiciona (ao mesmo tempo)
  await A.engine.flush(); await B.engine.flush(); await A.engine.flush();
  ok("remover num aparelho e adicionar em outro: os dois ficam com [x, z]", A.ess().sort().join() === "x,z" && B.ess().sort().join() === "x,z", `${A.ess()} | ${B.ess()}`);
  ok("desfavoritar se propaga e não ressuscita", A.favs().length === 0 && B.favs().length === 0);
  A.solve("a1", D1); await A.engine.flush(); await B.engine.flush();
  A.reset(); await A.engine.flush(); await B.engine.flush();
  ok("zerar o progresso num aparelho zera no outro", Object.keys(B.hub().solved).length === 0 && B.hub().days.length === 0);
}

{ // última gravação vence (Lab) e cópia de conflito
  const s = new Server(), A = device(s), B = device(s);
  A.storage.setItem(LAB, JSON.stringify({ project: { html: "A1" } })); A.engine.notifyLocalChange(); await A.engine.flush(); await B.engine.flush();
  T += 5000; A.storage.setItem(LAB, JSON.stringify({ project: { html: "A2" } })); A.engine.notifyLocalChange(); // A edita (offline)
  T += 5000; B.storage.setItem(LAB, JSON.stringify({ project: { html: "B2" } })); B.engine.notifyLocalChange(); // B edita depois
  T += 5000; const rb = await B.engine.flush(); // B envia primeiro
  T += 5000; const ra = await A.engine.flush(); await B.engine.flush();
  ok("Lab: editou nos dois, vence quem gravou por último (B); os dois ficam iguais", JSON.parse(A.storage.getItem(LAB)!).project.html === "B2" && JSON.parse(B.storage.getItem(LAB)!).project.html === "B2");
  ok("Lab: quem perdeu guarda cópia de conflito (nada se perde); quem ganhou não precisa", ra.conflicts.includes(LAB) && JSON.parse(A.storage.getItem(CONFLICT_PREFIX + LAB)!).project.html === "A2" && rb.conflicts.length === 0 && B.storage.getItem(CONFLICT_PREFIX + LAB) === null);
  T += 5000; A.storage.setItem(LAB, JSON.stringify({ project: { html: "A3" } })); A.engine.notifyLocalChange(); await A.engine.flush(); await B.engine.flush();
  ok("Lab: edição só de um lado simplesmente chega ao outro", JSON.parse(B.storage.getItem(LAB)!).project.html === "A3");
  const C = device(s, "u1"); C.storage.setItem(LAB, JSON.stringify({ project: { html: "rascunho local de C" } }));
  const rc = await C.engine.flush();
  ok("primeiro login com Lab diferente: a conta vence, mas o rascunho local fica guardado", rc.conflicts.includes(LAB) && JSON.parse(C.storage.getItem(CONFLICT_PREFIX + LAB)!).project.html === "rascunho local de C" && JSON.parse(C.storage.getItem(LAB)!).project.html === "A3");
}

{ // rede falhando: recuo exponencial, sem perder dados
  const s = new Server(), A = device(s); A.solve("a", D1);
  s.failPull = [new TypeError("Failed to fetch"), new TypeError("Failed to fetch"), new TypeError("Failed to fetch")];
  const r = await A.engine.flush();
  ok("sem rede: status offline e nova tentativa agendada em 1 s", !r.ok && A.engine.getState().status === "offline" && A.clock.delays.at(-1) === 1000);
  await A.clock.advance(1000); await A.clock.advance(2000); await A.clock.advance(4000);
  ok("recuo exponencial: 1 s, 2 s, 4 s", JSON.stringify(A.clock.delays.slice(1)) === "[1000,2000,4000]", JSON.stringify(A.clock.delays));
  ok("ao voltar a rede, sincroniza sozinho e o dado local estava intacto", A.engine.getState().status === "idle" && s.rows.has(HUB) && Object.keys(A.hub().solved).join() === "a");
  const s2 = new Server(), D = device(s2, "u1", { maxAutoRetries: 2 }); s2.failPull = Array(10).fill(new TypeError("Failed to fetch"));
  await D.engine.flush(); await D.clock.advance(1000); await D.clock.advance(2000); await D.clock.advance(60000);
  ok("para de insistir depois do limite de tentativas (bateria)", s2.pulls === 3 && D.clock.timers.length === 0, `pulls=${s2.pulls}`);
  const s3 = new Server(), F = device(s3); F.solve("a", D1); s3.failPull = [Object.assign(new Error("JWT expired"), { status: 401 })];
  await F.engine.flush();
  ok("erro de autenticação (401) não fica em laço de tentativas", F.engine.getState().status === "error" && F.clock.timers.length === 0 && s3.pulls === 1);
}

{ // falha ao enviar depois de já ter mesclado
  const s = new Server(), A = device(s), B = device(s); B.solve("remoto", D1); await B.engine.flush();
  A.solve("local", D2); s.failPush = [Object.assign(new Error("500"), { status: 500 })];
  await A.engine.flush();
  ok("falha no envio: o aparelho já guardou o que veio do servidor e não perdeu o local", Object.keys(A.hub().solved).sort().join() === "local,remoto" && A.engine.getState().status === "error");
  await A.clock.advance(1000);
  const B2 = device(s); await B2.engine.flush();
  ok("na nova tentativa o envio completa e o outro aparelho recebe", Object.keys(B2.hub().solved).sort().join() === "local,remoto");
}

{ // um flush manual cancela o debounce pendente (não sincroniza duas vezes à toa)
  const s0 = new Server(), A0 = device(s0); A0.solve("a", D1); await A0.engine.flush(); await A0.clock.advance(5000);
  ok("flush manual: o timer de debounce pendente é cancelado (1 só sincronização)", s0.pulls === 1, `pulls=${s0.pulls}`);
}

{ // debounce e execução única
  const s = new Server(), A = device(s); for (let i = 0; i < 5; i++) { A.solve("x" + i, D1); await A.clock.advance(300); }
  ok("5 mudanças em 1,5 s ainda não sincronizaram (debounce)", s.pulls === 0);
  await A.clock.advance(2000);
  ok("depois do silêncio, UMA sincronização leva tudo", s.pulls === 1 && s.pushes.length === 1 && Object.keys((s.rows.get(HUB)!.value as Hub).solved).length === 5, `pulls=${s.pulls}`);
  const s2 = new Server(), B = device(s2); let soltar!: () => void; s2.hold = new Promise<void>((r) => { soltar = r; });
  const p1 = B.engine.flush(), p2 = B.engine.flush(), p3 = B.engine.flush(); soltar(); s2.hold = null; await Promise.all([p1, p2, p3]);
  ok("chamadas simultâneas nunca rodam em paralelo (no máximo uma extra depois)", s2.maxActive === 1 && s2.pulls <= 2, `maxActive=${s2.maxActive} pulls=${s2.pulls}`);
}

{ // troca de conta no mesmo navegador
  const s1 = new Server(), A = device(s1, "ana"); A.solve("a", D1); await A.engine.flush();
  const s2 = new Server(); s2.rows.set(HUB, { key: HUB, value: hub({ r: D1 }), version: 1, updated_at: new Date(T).toISOString() });
  const eng2 = new SyncEngine({ storage: A.storage, remote: s2, now: () => T, setTimer: A.clock.set, clearTimer: A.clock.clear, isOnline: () => true });
  const info = eng2.bind("bia");
  ok("outra conta no mesmo navegador: bloqueia e avisa", info.accountSwitch === true && eng2.getState().status === "blocked");
  const r = await eng2.flush();
  ok("bloqueado: não puxa nem envia nada (os dados da Ana não vazam para a Bia)", r.skipped === "blocked" && s2.pulls === 0 && s2.pushes.length === 0);
  eng2.resolveAccountSwitch("discard-local"); await eng2.flush();
  ok("descartar o local: some o progresso da Ana e vem o da conta da Bia", JSON.stringify(Object.keys(JSON.parse(A.storage.getItem(HUB)!).solved)) === '["r"]');
  const s3 = new Server(), A2 = device(s3, "ana"); A2.solve("a", D1); await A2.engine.flush();
  const s4 = new Server(), e4 = new SyncEngine({ storage: A2.storage, remote: s4, now: () => T, setTimer: A2.clock.set, clearTimer: A2.clock.clear, isOnline: () => true });
  e4.bind("bia"); e4.resolveAccountSwitch("merge"); await e4.flush();
  ok("juntar: o progresso daqui vai para a conta nova", s4.rows.has(HUB) && Object.keys((s4.rows.get(HUB)!.value as Hub).solved).join() === "a");
  const A3 = device(new Server(), "ana"); A3.solve("k", D1); await A3.engine.flush(); A3.engine.unbind({ clearLocal: true });
  ok("sair com 'limpar este aparelho' apaga os dados sincronizados daqui", A3.storage.getItem(HUB) === null && A3.engine.getState().status === "disabled");
}

{ // hold/release, discardLocal e onReport (usados pelo diálogo do primeiro login)
  const s = new Server(); s.rows.set(HUB, { key: HUB, value: hub({ remoto: D1 }), version: 1, updated_at: new Date(T).toISOString() });
  const reports: boolean[] = []; const A = device(s, "u1", { onReport: (r: { ok: boolean }) => reports.push(r.ok) });
  A.solve("local", D2);
  A.engine.hold();
  const r = await A.engine.flush();
  ok("hold(): nada é lido nem enviado enquanto a pessoa decide", r.skipped === "blocked" && s.pulls === 0 && s.pushes.length === 0 && A.engine.getState().status === "blocked");
  A.engine.notifyLocalChange(); await A.clock.advance(5000);
  ok("hold(): mudanças locais também não disparam sincronização", s.pulls === 0);
  A.engine.discardLocal(); A.engine.release();
  ok("discardLocal(): apaga o que é sincronizável aqui, avisa a interface e libera", A.storage.getItem(HUB) === null && A.changed.flat().includes(HUB) && A.engine.getState().status === "idle");
  await A.engine.flush();
  ok("depois de descartar, o aparelho recebe só o que há na conta (e nada foi enviado)", Object.keys(A.hub().solved).join() === "remoto" && s.pushes.length === 0);
  ok("onReport é chamado ao fim de cada rodada", reports.length >= 1 && reports.every(Boolean));
  const B = device(s, "u1"); B.solve("outro", D3); B.engine.hold(); B.engine.release(); const rb = await B.engine.flush();
  ok("release() sem descartar junta tudo (importar)", rb.ok && Object.keys(B.hub().solved).sort().join() === "outro,remoto" && Object.keys((s.rows.get(HUB)!.value as Hub).solved).sort().join() === "outro,remoto");
  const s2 = new Server(), C = device(s2); s2.failPull = [new TypeError("Failed to fetch")]; const failed: boolean[] = []; 
  const eng = new SyncEngine({ storage: C.storage, remote: s2, now: () => T, setTimer: C.clock.set, clearTimer: C.clock.clear, isOnline: () => true, onReport: (x) => failed.push(x.ok) }); eng.bind("u1"); await eng.flush();
  ok("onReport também é chamado quando a rodada falha", failed.length === 1 && failed[0] === false);
}

{ // versão do formato e armazenamento cheio
  const s = new Server(); s.rows.set(HUB, { key: HUB, value: hub({ novo: D1 }), version: SYNC_FORMAT + 1, updated_at: new Date(T).toISOString() });
  const A = device(s); A.solve("a", D1); const antes = A.storage.getItem(HUB); const r = await A.engine.flush();
  ok("o motor não toca em linhas de um site mais novo", r.notes[HUB] === "newer-format" && A.storage.getItem(HUB) === antes && !s.pushes.flat().includes(HUB));
  const s2 = new Server(), B = device(s2); const C = device(s2); C.solve("c", D1); await C.engine.flush(); B.storage.failSet = true;
  const rb = await B.engine.flush();
  ok("armazenamento cheio no aparelho: erro tratado, sem exceção e sem corromper", rb.ok === false && B.engine.getState().status === "error");
}

{ // backup não leva o controle da sincronização
  const m = new Mem(); m.setItem(HUB, "{}"); m.setItem(META_KEY, "{}"); m.setItem(CONFLICT_PREFIX + LAB, "{}"); m.setItem("theme", "dark");
  const keys = Object.keys(buildBackup(m).data).sort();
  ok("o arquivo de backup inclui progresso e tema, mas não a meta nem as cópias de conflito", keys.join() === `${HUB},theme`, keys.join());
}

/* ---- simulação aleatória de dois aparelhos (semente fixa) ---- */
{
  let seed = 987654321; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32); const pick = <X,>(a: X[]) => a[Math.floor(rnd() * a.length)];
  const ids = ["a", "b", "c", "d", "e", "f"]; let diverge = 0, lost = 0, runs = 0;
  for (let run = 0; run < 150; run++) {
    const s = new Server(), dv = [device(s), device(s)]; const solved = new Set<string>(); runs++;
    for (let step = 0; step < 25; step++) {
      const d = pick(dv), r = rnd(); T += 1000;
      if (r < 0.3) { const id = pick(ids); d.solve(id, new Date(T).toISOString()); solved.add(id); }
      else if (r < 0.45) d.tryOnce(pick(ids));
      else if (r < 0.65) d.toggle(ESS, pick(ids));
      else if (r < 0.75) d.toggle(FAV, "/" + pick(ids), true);
      else { s.failPull = rnd() < 0.2 ? [new TypeError("Failed to fetch")] : []; await d.engine.flush(); }
    }
    s.failPull = []; for (let i = 0; i < 3; i++) for (const d of dv) await d.engine.flush();
    if (canon(dv[0].hub()) !== canon(dv[1].hub()) || canon(dv[0].ess().sort()) !== canon(dv[1].ess().sort()) || canon(dv[0].favs().sort()) !== canon(dv[1].favs().sort())) diverge++;
    for (const id of solved) if (!(id in dv[0].hub().solved) || !(id in dv[1].hub().solved)) lost++;
  }
  ok(`150 simulações com 2 aparelhos, 25 ações cada e rede falhando: os dois sempre convergem`, diverge === 0, `${diverge} divergiram`);
  ok("... e nenhum desafio resolvido se perde", lost === 0, `${lost} perdidos`);
}

console.log(fails ? `\n${fails} FALHA(S) de ${total}` : `\ntodos os ${total} testes passaram`);
process.exit(fails ? 1 : 0);
