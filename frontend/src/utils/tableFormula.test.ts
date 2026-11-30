import { describe, it, expect } from 'vitest';
import {
  colLetterToIndex,
  indexToColLetter,
  parseCellRef,
  expandRange,
  evaluateArithmetic,
  evaluateCell,
  exportToCSV,
} from './tableFormula';

describe('tableFormula', () => {
  it('converts column letters and indices', () => {
    expect(colLetterToIndex('A')).toBe(0);
    expect(colLetterToIndex('B')).toBe(1);
    expect(colLetterToIndex('Z')).toBe(25);
    expect(colLetterToIndex('AA')).toBe(26);

    expect(indexToColLetter(0)).toBe('A');
    expect(indexToColLetter(1)).toBe('B');
    expect(indexToColLetter(25)).toBe('Z');
    expect(indexToColLetter(26)).toBe('AA');
  });

  it('parses cell reference strings correctly', () => {
    expect(parseCellRef('A1')).toEqual({ row: 0, col: 0 });
    expect(parseCellRef('B3')).toEqual({ row: 2, col: 1 });
    expect(parseCellRef('invalid')).toBeNull();
  });

  it('expands cell ranges correctly', () => {
    const coords = expandRange('A1:B2');
    expect(coords).toEqual([
      { row: 0, col: 0 },
      { row: 0, col: 1 },
      { row: 1, col: 0 },
      { row: 1, col: 1 },
    ]);
  });

  it('evaluates arithmetic expressions with operator precedence', () => {
    expect(evaluateArithmetic('1 + 2 * 3')).toBe(7);
    expect(evaluateArithmetic('(1 + 2) * 3')).toBe(9);
    expect(evaluateArithmetic('10 / 2 - 1')).toBe(4);
    expect(evaluateArithmetic('2.5 * 4')).toBe(10);
  });

  it('evaluates cell values with SUM, AVERAGE, COUNT, MIN, MAX', () => {
    const grid = [
      ['10', '20', '30'],
      ['40', '50', '60'],
      ['', '', ''],
    ];

    expect(evaluateCell('=SUM(A1:C1)', grid)).toBe('60');
    expect(evaluateCell('=SUM(A1,B1,C1)', grid)).toBe('60');
    expect(evaluateCell('=AVERAGE(A1:B1)', grid)).toBe('15');
    expect(evaluateCell('=COUNT(A1:C2)', grid)).toBe('6');
    expect(evaluateCell('=MIN(A1:B2)', grid)).toBe('10');
    expect(evaluateCell('=MAX(A1:B2)', grid)).toBe('50');
  });

  it('evaluates basic arithmetic formulas referencing cells', () => {
    const grid = [
      ['100', '20'],
      ['=A1+B1', '=A1/B1'],
    ];

    expect(evaluateCell(grid[1][0], grid)).toBe('120');
    expect(evaluateCell(grid[1][1], grid)).toBe('5');
  });

  it('evaluates chained and nested cell dependencies correctly', () => {
    const grid = [
      ['10', '=A1*2', '=B1+5'],
    ];

    expect(evaluateCell(grid[0][1], grid)).toBe('20');
    expect(evaluateCell(grid[0][2], grid)).toBe('25');
  });

  it('safely handles circular references without infinite recursion', () => {
    const grid = [
      ['=B1+1', '=A1+1'],
    ];

    const resultA = evaluateCell(grid[0][0], grid, new Set(['0,0']));
    expect(resultA).toBe('#CYCLE!');
  });

  it('propagates #CYCLE! and #ERR through aggregate and arithmetic formulas (#9-10)', () => {
    const selfSumGrid = [
      ['=SUM(A1:B1)', '10'],
    ];
    expect(evaluateCell(selfSumGrid[0][0], selfSumGrid, new Set(['0,0']))).toBe('#CYCLE!');

    const cycleSumGrid = [
      ['=SUM(B1:B1)', '=A1+1'],
    ];
    expect(evaluateCell(cycleSumGrid[0][0], cycleSumGrid, new Set(['0,0']))).toBe('#CYCLE!');

    const errPropGrid = [
      ['=INVALID_TOKEN', '=A1+5', '=SUM(A1:A1)'],
    ];
    expect(evaluateCell(errPropGrid[0][0], errPropGrid, new Set(['0,0']))).toBe('#ERR');
    expect(evaluateCell(errPropGrid[0][1], errPropGrid, new Set(['0,1']))).toBe('#ERR');
    expect(evaluateCell(errPropGrid[0][2], errPropGrid, new Set(['0,2']))).toBe('#ERR');
  });

  it('evaluates compound aggregate formulas non-greedily (#9-10)', () => {
    const grid = [
      ['10', '100'],
      ['20', '200'],
    ];
    expect(evaluateCell('=SUM(A1:A2)+SUM(B1:B2)', grid, new Set(['2,0']))).toBe('330');
    expect(evaluateCell('=SUM(A1:A2)*2', grid, new Set(['2,1']))).toBe('60');
    expect(evaluateCell('=AVERAGE(A1:A2)+MIN(B1:B2)', grid, new Set(['2,2']))).toBe('115');
  });

  it('exports table to CSV with UTF-8 BOM and correct quoting', () => {
    const headers = ['項目', '數量,含逗號', '公式合計'];
    const rows = [
      ['蘋果 "特級"', '10', '=A1'],
    ];
    const csv = exportToCSV(headers, rows);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"數量,含逗號"');
    expect(csv).toContain('"蘋果 ""特級"""');
  });
});
