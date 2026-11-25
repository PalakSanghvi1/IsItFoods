/**
 * Barcodes are stored and looked up as zero-padded GTIN-14s, so the same product matches however
 * its barcode was printed or scanned: a 12-digit UPC-A, the 13-digit form iOS reports it as, an
 * EAN-13, or a GTIN-14. A UPC-E, the short code on small packages, is expanded to its UPC-A
 * first, because that's the form product databases list. All zeros, a placeholder some product
 * data uses, passes the check-digit math but is never a real barcode.
 */
export function normalizeBarcode(raw: string): string | undefined {
  const digits = raw.replace(/\D/g, '');
  if (/^0*$/.test(digits)) return undefined;
  if (digits.length === 8 && /^[01]/.test(digits)) {
    const upcA = expandUpcE(digits);
    if (isValid(upcA)) return upcA.padStart(14, '0');
  }
  if (digits.length < 6 || digits.length > 14) return undefined;
  const gtin = digits.padStart(14, '0');
  return isValid(gtin) ? gtin : undefined;
}

/**
 * A stored 14-digit barcode as it's printed under the bars, so it can be matched against the package:
 * a UPC-A as "0 44000 08377 9", an EAN-13 as "5 330503 434565", an EAN-8 as "9638 5074". A UPC-E is
 * stored as its UPC-A, so it shows in that longer form. So do the few EAN-8s whose digits also read
 * as a UPC-E, which would find the other product when typed.
 */
export function printedBarcode(barcode: string): string {
  const digits = barcode.replace(/\D/g, '');
  if (digits.length !== 14) return digits;
  // GS1 keeps the codes that start like this for EAN-8s.
  if (digits.startsWith('000000') && normalizeBarcode(digits.slice(6)) === digits) {
    return `${digits.slice(6, 10)} ${digits.slice(10)}`;
  }
  if (digits.startsWith('00')) return digits.slice(2).replace(/^(.)(.{5})(.{5})/, '$1 $2 $3 ');
  if (digits.startsWith('0')) return digits.slice(1).replace(/^(.)(.{6})/, '$1 $2 ');
  return digits;
}

/** The GS1 check digit for the digits before it. */
export function checkDigit(body: string): number {
  let sum = 0;
  for (let i = 0; i < body.length; i++) {
    sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

function isValid(code: string): boolean {
  return checkDigit(code.slice(0, -1)) === Number(code.at(-1));
}

/** "04252614" is "042100005264": the six middle digits spread back out with their zeros. */
function expandUpcE(code: string): string {
  const [n, d1, d2, d3, d4, d5, d6, check] = code as unknown as string[];
  const middle =
    d6 === '0' || d6 === '1' || d6 === '2'
      ? `${d1}${d2}${d6}0000${d3}${d4}${d5}`
      : d6 === '3'
        ? `${d1}${d2}${d3}00000${d4}${d5}`
        : d6 === '4'
          ? `${d1}${d2}${d3}${d4}00000${d5}`
          : `${d1}${d2}${d3}${d4}${d5}0000${d6}`;
  return `${n}${middle}${check}`;
}
