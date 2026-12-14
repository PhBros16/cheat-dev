import { isSyncKey } from "./merge";
import type { StorageLike } from "./engine";

/**
 * Avisa quando o app grava uma chave sincronizada, sem precisar mexer nos 6 módulos que escrevem no localStorage.
 * (Em `Storage`, atribuir `localStorage.setItem = ...` grava um ITEM chamado "setItem"; por isso o gancho vai no protótipo.)
 * Devolve também `raw`: um acesso SEM gancho, para o motor gravar sem se auto-notificar.
 */
export function hookStorage(storage: Storage, onWrite: (key: string) => void): { raw: StorageLike; unhook: () => void } {
  const proto = Object.getPrototypeOf(storage) as Storage;
  const orig = { setItem: proto.setItem, removeItem: proto.removeItem, clear: proto.clear };
  const patched = {
    setItem(this: Storage, k: string, v: string) { orig.setItem.call(this, k, v); if (this === storage && isSyncKey(k)) onWrite(k); },
    removeItem(this: Storage, k: string) { orig.removeItem.call(this, k); if (this === storage && isSyncKey(k)) onWrite(k); },
    clear(this: Storage) { orig.clear.call(this); if (this === storage) onWrite("*"); },
  };
  proto.setItem = patched.setItem; proto.removeItem = patched.removeItem; proto.clear = patched.clear;
  return {
    raw: { getItem: (k) => storage.getItem(k), setItem: (k, v) => orig.setItem.call(storage, k, v), removeItem: (k) => orig.removeItem.call(storage, k) },
    unhook() { if (proto.setItem === patched.setItem) proto.setItem = orig.setItem; if (proto.removeItem === patched.removeItem) proto.removeItem = orig.removeItem; if (proto.clear === patched.clear) proto.clear = orig.clear; },
  };
}
