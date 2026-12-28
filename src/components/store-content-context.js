import { createContext, useContext } from 'react';
import { DEFAULT_HOME_CONTENT } from '../constants/home-content';

/**
 * Conteúdo da loja (textos e cores da "Página da loja") que a moldura das
 * páginas (Shell) já carregou. Fora da moldura vale o padrão do código.
 */
export const StoreContentContext = createContext(DEFAULT_HOME_CONTENT);

/** Falso só enquanto a configuração salva ainda não chegou (primeira visita). */
export const StoreContentReadyContext = createContext(true);

export function useStoreContent() {
  return useContext(StoreContentContext);
}

export function useStoreContentReady() {
  return useContext(StoreContentReadyContext);
}
