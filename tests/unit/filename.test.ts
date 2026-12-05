import { describe, expect, test } from 'vitest';
import { extractPrinterFromFilename, resolvePrinter } from '../../src/main/print/filename';

describe('extractPrinterFromFilename', () => {
  test.each([
    ['9b1d_PRINTER_LABEL.html', 'PRINTER_LABEL'],
    ['abc_Brother MFC-J980DN Printer.html', 'Brother MFC-J980DN Printer'],
    ['..\\..\\evil_PRN.html', 'PRN'],
    ['../../evil_PRN.html', 'PRN'],
    ['C:\\temp\\x_PRN.html', 'PRN'],
    ['a_HP.LaserJet.html', 'HP.LaserJet'],
    ['abc_PRN', 'PRN'],
    ['noprinter.html', undefined],
    ['abc_.html', undefined],
    ['', undefined],
    [undefined, undefined],
  ])('extract %s', (name, expected) => {
    expect(extractPrinterFromFilename(name)).toBe(expected);
  });
});

describe('resolvePrinter', () => {
  test('resolvePrinter precedence', () => {
    expect(resolvePrinter({ filename: 'a_F.html', query: 'Q', header: 'H', active: 'A' })).toBe('F');
    expect(resolvePrinter({ query: 'Q', header: 'H', active: 'A' })).toBe('Q');
    expect(resolvePrinter({ header: 'H', active: 'A' })).toBe('H');
    expect(resolvePrinter({ active: 'A' })).toBe('A');
    expect(resolvePrinter({ query: '', active: '' })).toBeUndefined();
  });

  test('blank values are ignored', () => {
    expect(resolvePrinter({ filename: 'noprinter.html', query: '   ', header: '', active: 'A' })).toBe('A');
  });
});
