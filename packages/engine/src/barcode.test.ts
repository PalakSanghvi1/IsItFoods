import { describe, expect, it } from 'vitest';
import { checkDigit, normalizeBarcode, printedBarcode } from './barcode';

describe('normalizeBarcode', () => {
  it('stores every form of a barcode as the same zero-padded GTIN-14', () => {
    for (const form of ['036000291452', '0036000291452', '00036000291452']) {
      expect(normalizeBarcode(form), form).toBe('00036000291452');
    }
    expect(normalizeBarcode('4006381333931')).toBe('04006381333931');
  });

  it('finds a UPC whose leading zero was lost', () => {
    expect(normalizeBarcode('36000291452')).toBe('00036000291452');
  });

  it('expands a UPC-E to its UPC-A', () => {
    expect(normalizeBarcode('04252614')).toBe(normalizeBarcode('042100005264'));
    expect(normalizeBarcode('04252614')).toBe('00042100005264');
  });

  it('reads an EAN-8', () => {
    expect(normalizeBarcode('96385074')).toBe('00000096385074');
  });

  it('ignores spaces and dashes', () => {
    expect(normalizeBarcode('0 36000 29145 2')).toBe('00036000291452');
  });

  it('rejects a wrong check digit, and codes too short or long', () => {
    expect(normalizeBarcode('036000291453')).toBeUndefined();
    expect(normalizeBarcode('12345')).toBeUndefined();
    expect(normalizeBarcode('123456789012345')).toBeUndefined();
    expect(normalizeBarcode('')).toBeUndefined();
  });

  it('rejects all zeros, a placeholder that passes the check-digit math', () => {
    expect(normalizeBarcode('000000000000')).toBeUndefined();
    expect(normalizeBarcode('00000000000000')).toBeUndefined();
  });
});

describe('printedBarcode', () => {
  it('prints a stored barcode the way it appears under the bars', () => {
    expect(printedBarcode('00044000083779')).toBe('0 44000 08377 9');
    expect(printedBarcode('05330503434565')).toBe('5 330503 434565');
    expect(printedBarcode('15330503434562')).toBe('15330503434562');
  });

  it('prints an EAN-8 with its 8 digits, a store’s own included', () => {
    expect(printedBarcode('00000096385074')).toBe('9638 5074');
    expect(printedBarcode('00000000414340')).toBe('0041 4340');
  });

  it('keeps the long form when the 8 digits read as a UPC-E', () => {
    expect(normalizeBarcode('00007924')).toBe('00000200000794');
    expect(printedBarcode('00000000007924')).toBe('0 00000 00792 4');
  });

  it('can be typed back', () => {
    for (const stored of [
      '00044000083779',
      '05330503434565',
      '15330503434562',
      '00000096385074',
      '00000000414340',
      '00000000007924',
      '00000200000794',
    ]) {
      expect(normalizeBarcode(printedBarcode(stored)), stored).toBe(stored);
    }
  });

  it('leaves anything that isn’t a stored barcode as its digits', () => {
    expect(printedBarcode('0 12345')).toBe('012345');
  });
});

describe('checkDigit', () => {
  it('computes the GS1 check digit', () => {
    expect(checkDigit('03600029145')).toBe(2);
    expect(checkDigit('400638133393')).toBe(1);
  });
});
