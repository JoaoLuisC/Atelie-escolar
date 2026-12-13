import { beforeEach, describe, expect, it } from 'vitest';
import {
  forgetLastOrder,
  forgetLastOrderIf,
  forgetLastOrderOfOthers,
  readLastOrder,
  rememberLastOrder,
} from '../last-order';

// M37: no computador da escola, o pedido lembrado de uma pessoa não pode
// aparecer para a próxima.
describe('último pedido lembrado no navegador (M37)', () => {
  beforeEach(() => localStorage.clear());

  it('guarda o pedido COM o dono e só o devolve para a mesma conta', () => {
    rememberLastOrder('ORD-1', 'u-a');

    expect(readLastOrder('u-a')).toBe('ORD-1');
    expect(readLastOrder('u-b')).toBe('');
    expect(readLastOrder('')).toBe('');
    expect(readLastOrder(undefined)).toBe('');
  });

  it('sem dono não guarda nada', () => {
    rememberLastOrder('ORD-1', '');
    expect(localStorage.getItem('lastOrder')).toBeNull();
  });

  it('o formato antigo, sem dono, nunca é lido e sai ao gravar o novo', () => {
    localStorage.setItem('lastOrderId', 'ORD-VELHO');
    localStorage.setItem('lastOrderEmail', 'a@b.com');

    expect(readLastOrder('u-a')).toBe('');
    rememberLastOrder('ORD-1', 'u-a');
    expect(localStorage.getItem('lastOrderId')).toBeNull();
    expect(localStorage.getItem('lastOrderEmail')).toBeNull();
  });

  it('troca de conta apaga o pedido da outra; a mesma conta o mantém', () => {
    rememberLastOrder('ORD-1', 'u-a');
    forgetLastOrderOfOthers('u-a');
    expect(readLastOrder('u-a')).toBe('ORD-1');

    forgetLastOrderOfOthers('u-b');
    expect(localStorage.getItem('lastOrder')).toBeNull();
  });

  it('deslogada: só o formato antigo sai; o pedido com dono espera a dona voltar', () => {
    rememberLastOrder('ORD-1', 'u-a');
    localStorage.setItem('lastOrderId', 'ORD-VELHO');

    forgetLastOrderOfOthers('');

    expect(localStorage.getItem('lastOrderId')).toBeNull();
    expect(readLastOrder('u-a')).toBe('ORD-1');
  });

  it('forgetLastOrderIf só apaga quando é o mesmo pedido', () => {
    rememberLastOrder('ORD-1', 'u-a');
    forgetLastOrderIf('ORD-2');
    expect(readLastOrder('u-a')).toBe('ORD-1');

    forgetLastOrderIf('ORD-1');
    expect(readLastOrder('u-a')).toBe('');
  });

  it('forgetLastOrder apaga tudo, inclusive o formato antigo', () => {
    rememberLastOrder('ORD-1', 'u-a');
    localStorage.setItem('lastOrderId', 'ORD-VELHO');

    forgetLastOrder();

    expect(localStorage.getItem('lastOrder')).toBeNull();
    expect(localStorage.getItem('lastOrderId')).toBeNull();
  });

  it('valor corrompido no storage não derruba a leitura', () => {
    localStorage.setItem('lastOrder', '{quebrado');
    expect(readLastOrder('u-a')).toBe('');
  });
});
