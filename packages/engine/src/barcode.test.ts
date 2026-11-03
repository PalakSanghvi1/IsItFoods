import { describe, expect, it } from 'vitest';
import { checkDigit, normalizeBarcode } from './barcode';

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

describe('checkDigit', () => {
  it('computes the GS1 check digit', () => {
    expect(checkDigit('03600029145')).toBe(2);
    expect(checkDigit('400638133393')).toBe(1);
  });
});
