// E2E da conta e da sincronização. Requer: build com NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 e servidor em :3111.
// Usa o supabase-js de verdade contra o mock (mock-supabase.mjs); a segurança dos dados (RLS) é testada em rls.mts.
import { createRequire } from "module";
import { startMock } from "./mock-supabase.mjs";
const req = createRequire("/tmp/val/package.json");
const puppeteer = req("puppeteer-core");
const chromium = req("@sparticuz/chromium").default ?? req("@sparticuz/chromium");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = "http://localhost:3111";
const mock = await startMock(54321), S = mock.state;
const browser = await puppeteer.launch({ args: chromium.args, executablePath: await chromium.executablePath(), headless: true });
let fails = 0, total = 0; const ok = (n, c, x = "") => { total++; if (!c) fails++; console.log(c ? "✓" : "✗", n, c ? "" : "→ " + x); };
const errs = [];
const HUB = "cheatdev:hub:v1", LAB = "cheatdev:lab:v1", FAV = "cheatdev:favs";

async function device(name) {
  const ctx = await browser.createBrowserContext(); const page = await ctx.newPage();
  await page.setViewport({ width: 1280, height: 900 });
  await page.setRequestInterception(true); page.on("request", (r) => (/fonts\.g/.test(r.url()) ? r.abort() : r.continue()));
  page.on("pageerror", (e) => errs.push(`${name}: ${e.message.slice(0, 160)}`));
  const d = { name, page, ctx,
    go: async (p) => { await page.goto(BASE + p, { waitUntil: "networkidle0" }); await sleep(500); },
    text: () => page.evaluate(() => document.body.innerText.replace(/\s+/g, " ")),
    ls: (k) => page.evaluate((k) => { const v = localStorage.getItem(k); try { return v === null ? null : JSON.parse(v); } catch { return v; } }, k),
    setLs: (k, v) => page.evaluate((k, v) => localStorage.setItem(k, JSON.stringify(v)), k, v),
    click: (t) => page.evaluate((t) => { const el = [...document.querySelectorAll("button,a")].find((b) => b.textContent.replace(/\s+/g, " ").includes(t)); if (!el) throw new Error("não achei: " + t); el.click(); }, t),
    waitText: async (re, ms = 9000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(await d.text())) return true; await sleep(200); } return false; },
    status: () => page.evaluate(() => document.querySelector('[data-testid="sync-status"]')?.textContent ?? ""),
    waitStatus: async (re, ms = 9000) => { const end = Date.now() + ms; while (Date.now() < end) { if (re.test(await d.status())) return true; await sleep(200); } return false; },
    login: async (email) => {
      await d.go("/conta"); await page.type("#conta-email", email); await d.click("Enviar link de acesso");
      await d.waitText(/Enviamos um link de acesso/);
      await d.go("/auth/callback?code=" + S.lastCode); await d.waitText(/Conectado como/);
    },
  };
  return d;
}
const hubSolved = async (d) => Object.keys((await d.ls(HUB))?.solved ?? {}).sort().join();
const rowFor = (email, key) => { const id = [...S.users.values()].find((u) => u.email === email)?.id; return S.rows.get(`${id}|${key}`); };

/* ---------- A. antes de entrar ---------- */
const d1 = await device("aparelho 1");
await d1.go("/");
ok("barra do topo: botão 'Entrar' aparece (contas ativas)", await d1.page.evaluate(() => [...document.querySelectorAll("header a")].some((a) => a.getAttribute("href") === "/conta" && /Entrar/.test(a.getAttribute("aria-label") || ""))));
await d1.go("/conta");
ok("/conta oferece e-mail, Google e GitHub e diz que a conta é opcional", /Entrar \(opcional\)/.test(await d1.text()) && /funciona sem conta/.test(await d1.text()) && (await d1.page.$("#conta-email")) && /Entrar com Google/.test(await d1.text()) && /Entrar com GitHub/.test(await d1.text()));
ok("a página Conta não é indexada (noindex)", await d1.page.evaluate(() => /noindex/.test(document.querySelector('meta[name="robots"]')?.content ?? "")));

/* ---------- B. primeiro login com progresso local ---------- */
await d1.setLs(HUB, { solved: { "html-titulos": "2026-01-01T10:00:00.000Z", "css-azul": "2026-01-02T10:00:00.000Z" }, tries: { "css-azul": 3 }, days: ["2026-01-01"] });
await d1.setLs(FAV, [{ href: "/css/flex", title: "flex", lang: "css", langTitle: "CSS", summary: "" }]);
await d1.page.type("#conta-email", "ana@exemplo.com"); await d1.click("Enviar link de acesso");
ok("link mágico: pede o código por PKCE e avisa para abrir no mesmo navegador", await d1.waitText(/Enviamos um link de acesso para ana@exemplo\.com/) && !!S.otpRequests[0]?.code_challenge && /mesmo navegador/.test(await d1.text()), JSON.stringify(S.otpRequests[0] ?? {}).slice(0, 120));
await d1.go("/auth/callback?code=" + S.lastCode);
ok("o link do e-mail entra na conta e volta para /conta", await d1.waitText(/Conectado como ana@exemplo\.com/) && d1.page.url().endsWith("/conta"), d1.page.url());
const dlg = await d1.page.evaluate(() => { const d = document.querySelector("dialog"); return d ? { open: d.open, text: d.textContent.replace(/\s+/g, " ") } : null; });
ok("primeiro login: diálogo 'Encontramos progresso neste navegador' com as contagens", !!dlg?.open && /Encontramos progresso neste navegador/.test(dlg.text) && /2 desafios resolvidos, 1 favorito/.test(dlg.text), dlg?.text.slice(0, 160));
await sleep(2500);
ok("antes de escolher, NADA foi enviado ao servidor", S.rows.size === 0, `rows=${S.rows.size}`);
ok("o código só serve uma vez (não dá para reutilizar o link)", !S.codes.has(S.lastCode));
await d1.page.keyboard.press("Escape"); await sleep(300);
ok("Esc fecha o diálogo, mas a escolha continua na página Conta", !(await d1.page.evaluate(() => document.querySelector("dialog")?.open)) && /Importar e juntar com a conta/.test(await d1.text()));
await d1.click("Importar e juntar com a conta");
ok("importar: sincroniza e mostra 'Sincronizado'", await d1.waitStatus(/Sincronizado/), await d1.status());
const hubRow = rowFor("ana@exemplo.com", HUB);
ok("o servidor recebeu o progresso e os favoritos, com version 1 e o dono certo", Object.keys(hubRow?.value?.solved ?? {}).sort().join() === "css-azul,html-titulos" && hubRow.version === 1 && !!rowFor("ana@exemplo.com", FAV));
ok("a sessão do login NÃO é gravada em chave sincronizável", !S.rows.has(`${hubRow?.user_id}|sb-cheatdev-auth`) && [...S.rows.keys()].every((k) => k.split("|")[1].startsWith("cheatdev:")));

/* ---------- C. segundo aparelho ---------- */
const d2 = await device("aparelho 2");
await d2.login("ana@exemplo.com");
ok("aparelho 2 (vazio): sem diálogo, entra direto", !(await d2.page.evaluate(() => document.querySelector("dialog")?.open)));
ok("aparelho 2 recebe o progresso da conta", await d2.waitStatus(/Sincronizado/) && (await hubSolved(d2)) === "css-azul,html-titulos" && (await d2.ls(FAV))?.length === 1);
await d2.go("/desafios");
ok("a página Desafios do aparelho 2 já mostra o progresso (2)", /2\/\d+ resolvidos/.test(await d2.text()), (await d2.text()).match(/\d+\/\d+ resolvidos/)?.[0]);

/* ---------- D. sincronização ao vivo ---------- */
await d2.setLs(HUB, { solved: { "html-titulos": "2026-01-01T10:00:00.000Z", "css-azul": "2026-01-02T10:00:00.000Z", "js-soma": "2026-02-01T10:00:00.000Z" }, tries: { "css-azul": 3 }, days: ["2026-01-01", "2026-02-01"] });
await sleep(3500);
ok("uma mudança local sobe sozinha depois de ~2 s (debounce)", Object.keys(rowFor("ana@exemplo.com", HUB)?.value?.solved ?? {}).length === 3);
await d1.go("/desafios"); await d1.page.evaluate(() => window.dispatchEvent(new Event("online"))); 
ok("aparelho 1 recebe a mudança e a interface atualiza SEM recarregar", await d1.waitText(/3\/\d+ resolvidos/), (await d1.text()).match(/\d+\/\d+ resolvidos/)?.[0]);

/* ---------- E. offline e erro do servidor ---------- */
await d1.go("/conta"); await d1.waitStatus(/Sincronizado/);
await d1.page.setOfflineMode(true);
await d1.setLs(FAV, [{ href: "/css/flex", title: "flex", lang: "css", langTitle: "CSS", summary: "" }, { href: "/js/map", title: "map", lang: "js", langTitle: "JS", summary: "" }]);
ok("offline: avisa que os dados estão salvos aqui", await d1.waitStatus(/Sem conexão/, 12000), await d1.status());
ok("offline: os dados locais continuam intactos", (await d1.ls(FAV)).length === 2);
await d1.page.setOfflineMode(false); await d1.page.evaluate(() => window.dispatchEvent(new Event("online")));
ok("ao voltar a rede, sincroniza e o servidor recebe", await d1.waitStatus(/Sincronizado/, 12000) && (rowFor("ana@exemplo.com", FAV)?.value ?? []).length === 2, await d1.status());
S.failRest = 2;
await d1.setLs(FAV, [{ href: "/css/flex", title: "flex", lang: "css", langTitle: "CSS", summary: "" }, { href: "/js/map", title: "map", lang: "js", langTitle: "JS", summary: "" }, { href: "/sql/join", title: "join", lang: "sql", langTitle: "SQL", summary: "" }]);
ok("erro 500 do servidor: mostra o aviso tranquilizador", await d1.waitStatus(/continuam salvos neste aparelho/, 12000), await d1.status());
ok("... e tenta de novo sozinho até conseguir", await d1.waitStatus(/Sincronizado/, 15000) && (rowFor("ana@exemplo.com", FAV)?.value ?? []).length === 3, await d1.status());

/* ---------- F. conflito (Lab editado nos dois aparelhos) ---------- */
await d1.setLs(LAB, { project: { html: "A1" } }); await sleep(3000); await d2.page.evaluate(() => window.dispatchEvent(new Event("online"))); await sleep(2500);
ok("projeto do Lab sincroniza entre os aparelhos", (await d2.ls(LAB))?.project?.html === "A1");
await d2.page.setOfflineMode(true); await d2.setLs(LAB, { project: { html: "B-do-aparelho-2" } }); await sleep(500);
await sleep(1200); await d1.setLs(LAB, { project: { html: "A-do-aparelho-1" } }); await sleep(3500);
await d2.page.setOfflineMode(false); await d2.page.evaluate(() => window.dispatchEvent(new Event("online"))); await sleep(2500);
ok("conflito: vence a versão que chegou ao servidor e os dois ficam iguais", (await d2.ls(LAB))?.project?.html === "A-do-aparelho-1");
ok("conflito: o aparelho que perdeu mostra o aviso na barra", await d2.waitText(/Você alterou o projeto do Lab em dois aparelhos ao mesmo tempo/));
await d2.go("/conta");
ok("/conta lista a versão guardada", /Outra versão: Projeto do Lab/.test(await d2.text()));
await d2.click("Restaurar esta versão"); await sleep(3500);
ok("restaurar traz a versão guardada de volta e ela sobe como edição mais recente", (await d2.ls(LAB))?.project?.html === "B-do-aparelho-2" && rowFor("ana@exemplo.com", LAB)?.value?.project?.html === "B-do-aparelho-2" && !/Outra versão: Projeto do Lab/.test(await d2.text()));

/* ---------- G. troca de conta no mesmo navegador ---------- */
await d1.go("/conta"); await d1.waitStatus(/Sincronizado/);
await d1.click("Sair da conta"); await d1.waitText(/Entrar \(opcional\)/);
ok("sair: volta ao 'Entrar' e mantém os dados deste aparelho", (await hubSolved(d1)) === "css-azul,html-titulos,js-soma" && (await d1.page.evaluate(() => localStorage.getItem("sb-cheatdev-auth"))) === null);
await d1.login("bia@exemplo.com");
const dlg2 = await d1.page.evaluate(() => { const d = document.querySelector("dialog"); return d ? { open: d.open, text: d.textContent.replace(/\s+/g, " ") } : null; });
ok("outra conta no mesmo navegador: diálogo de privacidade e NADA enviado", !!dlg2?.open && /dados de outra conta/.test(dlg2.text) && !rowFor("bia@exemplo.com", HUB), dlg2?.text.slice(0, 120));
await sleep(2500); ok("... mesmo depois de esperar, nada vazou para a conta da Bia", [...S.rows.values()].every((r) => r.user_id !== [...S.users.values()].find((u) => u.email === "bia@exemplo.com")?.id));
await d1.page.keyboard.press("Escape"); await d1.click("Descartar os dados deste navegador");
ok("descartar: o progresso da Ana sai deste navegador e a conta da Bia fica limpa", await d1.waitStatus(/Sincronizado/) && (await d1.ls(HUB)) === null && !rowFor("bia@exemplo.com", HUB));

/* ---------- H. excluir conta ---------- */
await d1.go("/conta"); await d1.waitText(/Excluir conta/);
const btnOff = await d1.page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Excluir minha conta")).disabled);
ok("excluir conta: botão só habilita depois de digitar EXCLUIR", btnOff === true);
await d1.page.type("#conta-confirma", "EXCLUIR"); await d1.click("Excluir minha conta");
ok("excluir: o servidor apagou a conta e os dados e a interface avisa", await d1.waitText(/Conta excluída/) && S.deleted.includes("bia@exemplo.com"), await d1.text());
await d1.go("/conta");
ok("depois de excluir, a pessoa volta ao estado 'sem conta'", /Entrar \(opcional\)/.test(await d1.text()));

/* ---------- I. OAuth e links inválidos ---------- */
const d3 = await device("aparelho 3");
await d3.go("/conta"); await d3.click("Entrar com GitHub");
ok("OAuth (GitHub): redireciona, volta pelo /auth/callback e entra", await d3.waitText(/Conectado como oauth@exemplo\.com/, 12000), d3.page.url());
await d3.go("/auth/callback?code=codigo-que-nao-existe");
ok("código inválido: mensagem clara e link de volta", await d3.waitText(/expirou ou já foi usado/) && /Voltar para a página Conta/.test(await d3.text()), await d3.text());
await d3.go("/auth/callback");
ok("sem código: 'Link de acesso inválido'", /Link de acesso inválido/.test(await d3.text()));
await d3.go("/auth/callback?error=access_denied&error_description=Acesso+negado");
ok("o provedor recusou: mensagem clara", /recusou o acesso/.test(await d3.text()));

ok("nenhum erro de JavaScript em nenhuma página", errs.length === 0, errs.slice(0, 3).join(" | "));
await browser.close(); await mock.close();
console.log(fails ? `\n${fails} FALHA(S) de ${total}` : `\ntodos os ${total} testes passaram`);
process.exit(fails ? 1 : 0);
