// Variáveis públicas (vão para o navegador). A chave "publishable" é feita para ser pública: quem protege os dados é a RLS.
// NUNCA coloque aqui a chave de serviço (service_role/secret).
// Se faltar qualquer uma, o site funciona como sempre e nenhum botão de conta aparece.
export const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
export const SUPABASE_PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
export const authEnabled = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);
/** Chave onde o supabase-js guarda a sessão. Fica FORA do prefixo `cheatdev:` de propósito: o backup e a sincronização nunca levam tokens. */
export const AUTH_STORAGE_KEY = "sb-cheatdev-auth";
