import { describe, expect, it } from 'vitest';

import { buildCsv } from '../csv-export';
import { formatCsvNumber } from '../currency';

// M42 (revisão de 12/12/2026): o CSV saía separado por vírgula, com números
// em vírgula decimal. No Excel em português (separador `;`) a linha inteira
// caía na coluna A e nada somava. Trocar só o separador expunha o outro
// defeito: texto começando com `=` vira fórmula ao abrir a planilha.

const COLUNAS = [
  { key: 'name', label: 'Produto' },
  { key: 'revenue', label: 'Receita', format: formatCsvNumber },
];

describe('buildCsv', () => {
  it('separa as colunas com `;` e mantém a vírgula decimal sem aspas', () => {
    const csv = buildCsv(COLUNAS, [{ name: 'Kit Festa', revenue: 1234.5 }]);
    expect(csv).toBe('Produto;Receita\nKit Festa;1234,50');
  });

  it('põe entre aspas o texto que tem `;`, aspas ou quebra de linha', () => {
    const csv = buildCsv(COLUNAS, [
      { name: 'Kit; volume 2', revenue: 1 },
      { name: 'Painel "Outono"', revenue: 1 },
      { name: 'Linha 1\nLinha 2', revenue: 1 },
    ]);
    const linhas = csv.split('\n');
    expect(linhas[1]).toBe('"Kit; volume 2";1,00');
    expect(linhas[2]).toBe('"Painel ""Outono""";1,00');
    expect(csv).toContain('"Linha 1\nLinha 2";1,00');
  });

  it.each([
    ['=HIPERLINK("http://golpe.test";"Clique")', `"'=HIPERLINK(""http://golpe.test"";""Clique"")"`],
    ['+55 11 9999', "'+55 11 9999"],
    ['-Kit pirata', "'-Kit pirata"],
    ['@SOMA(A1)', "'@SOMA(A1)"],
    ['\tKit', "'\tKit"],
  ])('neutraliza fórmula em texto: %s', (nome, esperado) => {
    const csv = buildCsv([{ key: 'name', label: 'Produto' }], [{ name: nome }]);
    expect(csv.split('\n')[1]).toBe(esperado);
  });

  it('número puro, inclusive negativo, continua número (a coluna soma)', () => {
    const csv = buildCsv(
      [{ key: 'v', label: 'Valor' }],
      [{ v: '-12,50' }, { v: -3 }, { v: '+4' }, { v: formatCsvNumber(-7.5) }],
    );
    expect(csv).toBe('Valor\n-12,50\n-3\n+4\n-7,50');
  });

  it('vazio e nulo viram célula vazia', () => {
    const csv = buildCsv(COLUNAS, [{ name: null, revenue: undefined }]);
    expect(csv).toBe('Produto;Receita\n;0,00');
  });
});
