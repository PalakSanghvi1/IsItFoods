import { describe, expect, it } from 'vitest';

import { cameraAccess, cameraBlockCopy } from './camera-access';

describe('cameraAccess', () => {
  it('is still checking until the permission has been read', () => {
    expect(cameraAccess(null)).toBe('checking');
  });

  it('shows the camera once it is allowed', () => {
    expect(cameraAccess({ granted: true, canAskAgain: true })).toBe('granted');
    expect(cameraAccess({ granted: true, canAskAgain: false })).toBe('granted');
  });

  it('asks for the camera while the phone can still ask', () => {
    expect(cameraAccess({ granted: false, canAskAgain: true })).toBe('ask');
  });

  it('points to Settings once the shopper has said no', () => {
    expect(cameraAccess({ granted: false, canAskAgain: false })).toBe('settings');
  });
});

describe('cameraBlockCopy', () => {
  it('asks for the camera the same way in both modes', () => {
    const ask = {
      message:
        'Scan a barcode or photograph the ingredients to check a product. The camera is only used while this screen is open.',
      button: 'Allow the camera',
    };
    expect(cameraBlockCopy('ask', 'barcode', 'Test App')).toEqual(ask);
    expect(cameraBlockCopy('ask', 'label', 'Test App')).toEqual(ask);
  });

  it('points to Settings and to typing the name when scanning barcodes', () => {
    expect(cameraBlockCopy('settings', 'barcode', 'Test App')).toEqual({
      message:
        'Camera access is off for Test App. Turn it on in Settings to scan barcodes, or type the product’s name below.',
      button: 'Open Settings',
    });
  });

  it('points to Settings and to typing the list when photographing labels', () => {
    expect(cameraBlockCopy('settings', 'label', 'Test App')).toEqual({
      message:
        'Camera access is off for Test App. Turn it on in Settings to photograph labels, or type the list below.',
      button: 'Open Settings',
    });
  });

  it('offers to try again or type the name when the camera fails while scanning barcodes', () => {
    expect(cameraBlockCopy('failed', 'barcode', 'Test App')).toEqual({
      message: 'The camera didn’t start. Try again, or type the product’s name below.',
      button: 'Try again',
    });
  });

  it('offers to try again or type the list when the camera fails while photographing labels', () => {
    expect(cameraBlockCopy('failed', 'label', 'Test App')).toEqual({
      message: 'The camera didn’t start. Try again, or type the list below.',
      button: 'Try again',
    });
  });
});
